"""Local control-flow checks; these do not substitute for the API 35 run."""
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('system_ui_device', Path(__file__).with_name('device.py'))
device = importlib.util.module_from_spec(spec)
spec.loader.exec_module(device)


class DeviceFlow(unittest.TestCase):
    def run_flow(self, visible=True, uid_field='appId'):
        calls, pending = [], set()
        state = {'version': 16, 'mode': 'no', 'shade': False}
        def output(command, **kwargs):
            args = command[3:]
            calls.append(args)
            if args[:2] == ['exec-out', 'screencap']: return b'\x89PNG\r\n\x1a\nfixture'
            if args[0] == 'install':
                if '17-signed.apk' in args[-1]: state['version'] = 17
                return b'Success'
            args = args[1:]
            if args[:2] == ['getprop', 'ro.build.version.sdk']: return b'35'
            if args[:2] == ['getprop', 'ro.kernel.qemu']: return b'1'
            if args[:3] == ['settings', 'get', 'global']: return b'1'
            if args[:2] == ['dumpsys', 'package']:
                code = state['version']
                return f'versionCode={code}\nversionName=2.0.{4 if code == 16 else 5}\n{uid_field}=10001\nfirstInstallTime=2026-01-01\n'.encode()
            if args[:3] == ['cmd', 'statusbar', 'expand-notifications']: state['shade'] = True
            if args[:3] == ['cmd', 'statusbar', 'collapse']: state['shade'] = False
            if args[:3] == ['cmd', 'notification', 'list']: return b'0|ru.oktabrew.desk.mobile|749|okta.android.disposable-system-ui|10001'
            if args[:2] == ['am', 'get-config']: return ('config: en-rUS-' + ('' if state['mode'] == 'no' else 'night') + '-v35').encode()
            if args[:2] == ['am', 'instrument']: return b'INSTRUMENTATION_RESULT: ok=true\nINSTRUMENTATION_CODE: -1'
            if args[:3] == ['cmd', 'uimode', 'night']:
                if len(args) == 4: state['mode'] = args[-1]
                return ('Night mode: ' + state['mode']).encode()
            if args[:2] == ['uiautomator', 'dump']:
                pending.add(args[-1]); return b'UI hierarchy dumped'
            if args[0] == 'cat':
                assert args[-1] in pending
                return (('Проверка системного значка' if state['shade'] else 'Okta-Desk') if visible else 'Other UI').encode()
            if args[:2] == ['rm', '-f']: pending.discard(args[-1])
            return b''
        class Probe:
            returncode = None
            def poll(self): return None
            def communicate(self, timeout):
                self.returncode = 0
                return 'INSTRUMENTATION_RESULT: ok=true\nINSTRUMENTATION_CODE: -1', None
            def kill(self): raise AssertionError('Healthy probe must finish with its sentinel')
        probe = Probe()
        def launch(command, **kwargs):
            calls.append(command[3:])
            return probe
        with tempfile.TemporaryDirectory() as root, patch.object(subprocess, 'check_output', side_effect=output), patch.object(device.time, 'sleep'), patch('builtins.print'), patch.object(subprocess, 'Popen', side_effect=launch) as popen:
            folder = Path(root) / 'images'
            if visible:
                device.check('adb', Path(root), folder)
            else:
                with self.assertRaisesRegex(AssertionError, 'System notification not visible'):
                    device.check('adb', Path(root), folder)
            self.assertEqual(len(list(folder.glob('*.png'))), 3)
            self.assertFalse(pending, 'Temporary XML must be removed even on a failed assertion')
            phases = [call[call.index('phase') + 1] for call in calls if 'phase' in call]
            self.assertEqual(phases.count('seed'), 1)
            self.assertEqual(phases.count('verify'), 1, 'Inspection must never repost the notice')
            self.assertEqual(phases.count('inspect'), 0)
            self.assertEqual(popen.call_count, 1)
            self.assertEqual(probe.returncode, 0)
            self.assertEqual(sum(call[:3] == ['shell', 'am', 'broadcast'] for call in calls), 1)
            self.assertFalse(any('/dev/tty' in call for call in calls))
            self.assertFalse(any('start' in call for call in calls), 'Never start the application')
    def test_api35_app_id_and_success(self): self.run_flow()
    def test_user_id_and_failed_text_keep_three_diagnostics(self): self.run_flow(False, 'userId')


if __name__ == '__main__': unittest.main()
