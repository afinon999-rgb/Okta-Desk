"""Exercise only a fresh offline emulator; never launch the application's activity."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import time

PACKAGE = 'ru.oktabrew.desk.mobile'
PROBE = 'ru.oktabrew.desk.systemuitest'


def check(adb, work, output):
    device = [adb, '-s', 'emulator-5554']
    def run(*args):
        return subprocess.check_output([*device, *args]).decode().strip().replace('\r', '')
    def shell(*args): return run('shell', *args)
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
        assert 'versionName=2.0.' + ('4' if code == 16 else '5') in info
        uid = re.search(r'\b(?:userId|appId)=(\d+)', info).group(1)
        installed = re.search(r'\bfirstInstallTime=([^\n]+)', info).group(1)
        return uid, installed
    assert 'Success' in run('install', str(work / '16-signed.apk'))
    before = identity(16)
    assert 'Success' in run('install', str(work / 'probe-signed.apk'))
    seeded = shell('am', 'instrument', '-w', '-e', 'phase', 'seed', PROBE + '/.SystemUiProbe')
    assert 'INSTRUMENTATION_RESULT: ok=true' in seeded and 'INSTRUMENTATION_CODE: -1' in seeded, seeded
    # Separate timestamps ensure reinstall cannot accidentally pass within one second.
    time.sleep(2)
    assert 'Success' in run('install', '-r', str(work / '17-signed.apk'))
    assert identity(17) == before
    shell('pm', 'grant', PACKAGE, 'android.permission.POST_NOTIFICATIONS')
    response = shell('am', 'instrument', '-w', '-e', 'phase', 'verify', PROBE + '/.SystemUiProbe')
    assert 'INSTRUMENTATION_RESULT: ok=true' in response and 'INSTRUMENTATION_CODE: -1' in response, response
    output.mkdir(parents=True, exist_ok=True)
    def screenshot(name):
        data = subprocess.check_output([*device, 'exec-out', 'screencap', '-p'])
        assert data.startswith(b'\x89PNG\r\n\x1a\n')
        (output / name).write_bytes(data)
    # No app activity or notification PendingIntent is opened at any point.
    for mode, name in [('no', 'notification-light.png'), ('yes', 'notification-dark.png')]:
        shell('cmd', 'statusbar', 'collapse')
        shell('cmd', 'uimode', 'night', mode)
        assert ('no' if mode == 'no' else 'yes') in shell('cmd', 'uimode', 'night')
        shell('cmd', 'statusbar', 'expand-notifications')
        time.sleep(2)
        hierarchy = shell('uiautomator', 'dump', '/dev/tty')
        assert 'Проверка системного значка' in hierarchy and 'Okta-Desk' in hierarchy, 'System notification not visible'
        screenshot(name)
    shell('cmd', 'statusbar', 'collapse')
    shell('input', 'keyevent', 'KEYCODE_HOME')
    time.sleep(1)
    shell('input', 'swipe', '540', '1750', '540', '350', '500')
    time.sleep(2)
    for attempt in range(5):
        hierarchy = shell('uiautomator', 'dump', '/dev/tty')
        if 'Okta-Desk' in hierarchy: break
        shell('input', 'swipe', '540', '1500', '540', '500', '400')
        time.sleep(1)
    assert 'Okta-Desk' in hierarchy, 'Launcher label not visible after bounded drawer scroll'
    screenshot('launcher-label.png')
    assert shell('settings', 'get', 'global', 'airplane_mode_on') == '1'
    assert sorted(path.name for path in output.iterdir()) == ['launcher-label.png', 'notification-dark.png', 'notification-light.png']
    print('Offline API 35: 16→17, uid, firstInstallTime, label and real notification resource verified.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    check(str(Path(os.environ['ANDROID_HOME']) / 'platform-tools/adb'), args.work.resolve(), args.output.resolve())
