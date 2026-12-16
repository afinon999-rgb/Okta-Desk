"""Exercise only a fresh offline emulator; never launch the application's activity."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import time
import uuid

PACKAGE = 'ru.oktabrew.desk.mobile'
PROBE = 'ru.oktabrew.desk.systemuitest'


def check(adb, work, output):
    device = [adb, '-s', 'emulator-5554']
    def run(*args, timeout=30):
        return subprocess.check_output([*device, *args], timeout=timeout).decode().strip().replace('\r', '')
    def shell(*args, timeout=30): return run('shell', *args, timeout=timeout)
    assert shell('getprop', 'ro.build.version.sdk') == '35'
    assert shell('getprop', 'ro.kernel.qemu') == '1' or shell('getprop', 'ro.boot.qemu') == '1'
    assert not shell('pm', 'list', 'packages', PACKAGE)
    assert not shell('pm', 'list', 'packages', PROBE)
    shell('cmd', 'connectivity', 'airplane-mode', 'enable')
    shell('svc', 'wifi', 'disable')
    shell('svc', 'data', 'disable')
    assert shell('settings', 'get', 'global', 'airplane_mode_on') == '1'
    shell('wm', 'size', '1080x1920')
    shell('input', 'keyevent', 'KEYCODE_WAKEUP')
    shell('wm', 'dismiss-keyguard')
    def identity(code):
        info = shell('dumpsys', 'package', PACKAGE)
        assert re.search(r'\bversionCode=' + str(code) + r'\b', info)
        assert 'versionName=2.0.' + ('5' if code == 17 else '6') in info
        uid = re.search(r'\b(?:userId|appId)=(\d+)', info).group(1)
        installed = re.search(r'\bfirstInstallTime=([^\n]+)', info).group(1)
        return uid, installed
    assert 'Success' in run('install', str(work / '17-signed.apk'))
    before = identity(17)
    assert 'Success' in run('install', str(work / 'probe-signed.apk'))
    seeded = shell('am', 'instrument', '-w', '-e', 'phase', 'seed', PROBE + '/.SystemUiProbe')
    assert 'INSTRUMENTATION_RESULT: ok=true' in seeded and 'INSTRUMENTATION_CODE: -1' in seeded, seeded
    # Separate timestamps ensure reinstall cannot accidentally pass within one second.
    time.sleep(2)
    assert 'Success' in run('install', '-r', str(work / '18-signed.apk'))
    assert identity(18) == before
    shell('pm', 'grant', PACKAGE, 'android.permission.POST_NOTIFICATIONS')
    nonce = uuid.uuid4().hex
    probe = subprocess.Popen([*device, 'shell', 'am', 'instrument', '-w', '-e', 'phase', 'verify',
                              '-e', 'nonce', nonce, PROBE + '/.SystemUiProbe'],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    def capture_ui():
        output.mkdir(parents=True, exist_ok=True)
        def screenshot(name):
            data = subprocess.check_output([*device, 'exec-out', 'screencap', '-p'])
            assert data.startswith(b'\x89PNG\r\n\x1a\n')
            (output / name).write_bytes(data)
        def hierarchy():
            # adb shell has no controlling tty. Never print or retain a hierarchy.
            temporary = '/data/local/tmp/okta-system-ui-' + uuid.uuid4().hex + '.xml'
            try:
                shell('uiautomator', 'dump', temporary, timeout=6)
                return shell('cat', temporary, timeout=3)
            finally:
                shell('rm', '-f', temporary, timeout=3)
        def wait_hierarchy(predicate, description):
            stable = 0
            for attempt in range(4):
                try:
                    current = hierarchy()
                    stable = stable + 1 if predicate(current) else 0
                    if stable >= 2: return current
                except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                    stable = 0
                time.sleep(0.5)
            raise AssertionError(description)
        def notice_exists():
            for attempt in range(20):
                assert probe.poll() is None, 'Notification instrumentation exited before screenshots'
                listing = shell('cmd', 'notification', 'list')
                if any(PACKAGE in line and 'okta.android.disposable-system-ui' in line for line in listing.splitlines()): return
                time.sleep(0.25)
            raise AssertionError('Expected package notification is not active')
        failures = []
        # No app activity or notification PendingIntent is opened at any point.
        for mode, name in [('no', 'notification-light.png'), ('yes', 'notification-dark.png')]:
            try:
                shell('cmd', 'statusbar', 'collapse')
                shell('cmd', 'uimode', 'night', mode)
                for attempt in range(20):
                    requested = re.search(r'Night mode:\s*' + mode + r'\b', shell('cmd', 'uimode', 'night'), re.I)
                    configuration = shell('am', 'get-config').splitlines()[0]
                    actual_night = re.search(r'(?:^|-)night(?:-|$)', configuration)
                    if requested and (bool(actual_night) == (mode == 'yes')): break
                    time.sleep(0.25)
                else: raise AssertionError('System night mode did not settle')
                notice_exists()
                shell('cmd', 'statusbar', 'expand-notifications')
                wait_hierarchy(lambda text: 'Проверка системного значка' in text,
                               'System notification not visible in ' + mode + ' night mode')
            except (AssertionError, subprocess.SubprocessError) as error:
                failures.append(str(error))
            finally:
                # At most these three fixed PNG names, even on a failed UI assertion.
                screenshot(name)
        try:
            notice_exists()
            shell('cmd', 'statusbar', 'collapse')
            shell('input', 'keyevent', 'KEYCODE_HOME')
            time.sleep(1)
            shell('input', 'swipe', '540', '1750', '540', '350', '500')
            time.sleep(1)
            for attempt in range(5):
                current = hierarchy()
                if 'Okta-Desk' in current: break
                shell('input', 'swipe', '540', '1500', '540', '500', '400')
                time.sleep(1)
            assert 'Okta-Desk' in current, 'Launcher label not visible after bounded drawer scroll'
            notice_exists()  # Foregrounding Home/drawer must not remove the notice.
        except (AssertionError, subprocess.SubprocessError) as error:
            failures.append(str(error))
        finally:
            screenshot('launcher-label.png')
        assert not failures, '; '.join(failures)
        assert shell('settings', 'get', 'global', 'airplane_mode_on') == '1'
        assert sorted(path.name for path in output.iterdir()) == ['launcher-label.png', 'notification-dark.png', 'notification-light.png']
    try:
        capture_ui()
    finally:
        try:
            shell('am', 'broadcast', '-a', 'ru.oktabrew.desk.systemuitest.FINISH', '-p', PACKAGE, '--es', 'nonce', nonce)
            result, _ = probe.communicate(timeout=30)
        except BaseException:
            probe.kill()
            probe.communicate(timeout=10)
            raise
        assert probe.returncode == 0 and 'INSTRUMENTATION_RESULT: ok=true' in result and 'INSTRUMENTATION_CODE: -1' in result, 'Notification instrumentation did not finish successfully'
    print('Offline API 35: 17→18, uid, firstInstallTime, label and real notification resource verified.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    check(str(Path(os.environ['ANDROID_HOME']) / 'platform-tools/adb'), args.work.resolve(), args.output.resolve())
