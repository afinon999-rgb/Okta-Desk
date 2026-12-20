"""Check real Android dialog controls on a fresh offline API 35 emulator."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import time
import uuid
import xml.etree.ElementTree as ET

PACKAGE = 'ru.oktabrew.desk.mobile19probe'
ACTIVITY = PACKAGE + '/ru.oktabrew.desk.mobile.DialogProbe'
IMAGES = {'consent.png', 'loading.png', 'error.png', 'narrow-large-top.png', 'narrow-large-buttons.png'}


def bounds(node):
    found = re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', node.get('bounds', ''))
    assert found, 'Missing bounds'
    return tuple(map(int, found.groups()))


def check(adb, work, output):
    device = [adb, '-s', 'emulator-5554']
    def run(*args, timeout=30):
        return subprocess.check_output([*device, *map(str, args)], timeout=timeout).decode().strip().replace('\r', '')
    def shell(*args, timeout=30): return run('shell', *args, timeout=timeout)
    assert shell('getprop', 'ro.build.version.sdk') == '35'
    assert shell('getprop', 'ro.kernel.qemu') == '1' or shell('getprop', 'ro.boot.qemu') == '1'
    assert not shell('pm', 'list', 'packages', PACKAGE)
    shell('cmd', 'connectivity', 'airplane-mode', 'enable')
    shell('svc', 'wifi', 'disable')
    shell('svc', 'data', 'disable')
    assert shell('settings', 'get', 'global', 'airplane_mode_on') == '1'
    shell('input', 'keyevent', 'KEYCODE_WAKEUP')
    shell('wm', 'dismiss-keyguard')
    assert 'Success' in run('install', work / 'probe-signed.apk')
    info = shell('dumpsys', 'package', PACKAGE)
    assert 'android.permission.INTERNET' not in info
    values = json.loads((work / 'strings.json').read_text())
    output.mkdir(parents=True, exist_ok=True)
    assert not list(output.iterdir()), 'Use a fresh screenshot directory'

    def hierarchy():
        temporary = '/data/local/tmp/dialog-ui-' + uuid.uuid4().hex + '.xml'
        try:
            shell('uiautomator', 'dump', temporary, timeout=10)
            return ET.fromstring(shell('cat', temporary, timeout=3))
        finally:
            shell('rm', '-f', temporary, timeout=3)

    def own_nodes(tree):
        return [node for node in tree.iter('node') if node.get('package') == PACKAGE]

    def wait_text(text):
        for attempt in range(8):
            tree = hierarchy()
            if any(node.get('text') == text for node in own_nodes(tree)): return tree
            time.sleep(0.25)
        raise AssertionError('Expected probe text did not appear')

    def screenshot(name):
        assert name in IMAGES
        data = subprocess.check_output([*device, 'exec-out', 'screencap', '-p'], timeout=10)
        assert data.startswith(b'\x89PNG\r\n\x1a\n')
        (output / name).write_bytes(data)

    def start(screen='consent'):
        shell('am', 'force-stop', PACKAGE)
        result = shell('am', 'start', '-W', '-n', ACTIVITY, '--es', 'screen', screen)
        assert 'Status: ok' in result, 'Probe did not launch'
        return wait_text(values['ERROR'] if screen == 'error' else values['CONSENT'])

    def click(tree, text, width, height, density):
        nodes = [node for node in own_nodes(tree) if node.get('text') == text and node.get('class') == 'android.widget.Button']
        assert len(nodes) == 1
        node = nodes[0]
        left, top, right, bottom = bounds(node)
        assert 0 <= left < right <= width and 0 <= top < bottom <= height
        assert bottom - top >= round(48 * density), 'Button is clipped or below 48 dp'
        assert node.get('clickable') == 'true' and node.get('enabled') == 'true'
        shell('input', 'tap', (left + right) // 2, (top + bottom) // 2)

    def dismissed():
        for attempt in range(8):
            if not own_nodes(hierarchy()): return
            time.sleep(0.25)
        raise AssertionError('Cancel/close did not finish the probe')

    def configure(size, density, font):
        shell('wm', 'size', size)
        shell('wm', 'density', density)
        shell('settings', 'put', 'system', 'font_scale', font)
        assert shell('settings', 'get', 'system', 'font_scale') == str(font)

    try:
        configure('1080x1920', 420, 1.0)
        tree = start()
        for text in ['TITLE', 'CONSENT', 'CONNECT', 'CANCEL']:
            assert any(n.get('text') == values[text] for n in own_nodes(tree))
        assert not any(n.get('text') == values['LOADING'] for n in own_nodes(tree))
        screenshot('consent.png')
        click(tree, values['CANCEL'], 1080, 1920, 420 / 160)
        dismissed()
        start()
        shell('input', 'keyevent', 'KEYCODE_BACK')
        dismissed()
        tree = start()
        click(tree, values['CONNECT'], 1080, 1920, 420 / 160)
        tree = wait_text(values['LOADING'])
        assert not any(n.get('text') in [values['CONSENT'], values['CONNECT']] for n in own_nodes(tree))
        screenshot('loading.png')
        click(tree, values['CLOSE'], 1080, 1920, 420 / 160)
        dismissed()
        tree = start('error')
        screenshot('error.png')
        click(tree, values['DONE'], 1080, 1920, 420 / 160)
        dismissed()
        # 320 dp wide and 2x font. Require actual scrolling before reaching controls.
        configure('720x1280', 360, 2.0)
        tree = start()
        scrolls = [n for n in own_nodes(tree) if n.get('class') == 'android.widget.ScrollView']
        assert len(scrolls) == 1 and scrolls[0].get('scrollable') == 'true'
        left, top, right, bottom = bounds(scrolls[0])
        assert 0 < left < right < 720 and 0 <= top < bottom <= 1280
        assert any(n.get('text') == values['TITLE'] for n in own_nodes(tree))
        screenshot('narrow-large-top.png')
        initial = ET.tostring(tree)
        for attempt in range(8):
            shell('input', 'swipe', (left + right) // 2, bottom - 50, (left + right) // 2, top + 50, 450)
            tree = hierarchy()
            buttons = {n.get('text'): n for n in own_nodes(tree) if n.get('class') == 'android.widget.Button'}
            if all(label in buttons and top <= bounds(buttons[label])[1] < bounds(buttons[label])[3] <= bottom
                   and bounds(buttons[label])[3] - bounds(buttons[label])[1] >= 108
                   for label in [values['CONNECT'], values['CANCEL']]): break
        else: raise AssertionError('Large font buttons cannot be reached by scrolling')
        assert ET.tostring(tree) != initial, 'No actual scroll occurred'
        screenshot('narrow-large-buttons.png')
        click(tree, values['CANCEL'], 720, 1280, 360 / 160)
        dismissed()
        assert shell('settings', 'get', 'global', 'airplane_mode_on') == '1'
        assert {file.name for file in output.iterdir()} == IMAGES
    finally:
        shell('am', 'force-stop', PACKAGE)
        shell('settings', 'put', 'system', 'font_scale', '1.0')
        shell('wm', 'density', 'reset')
        shell('wm', 'size', 'reset')
    print('Offline API 35: real strings, consent/cancel, loading after consent, error, narrow 2x font and scroll passed.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    check(str(Path(os.environ['ANDROID_HOME']) / 'platform-tools/adb'), args.work.resolve(), args.output.resolve())
