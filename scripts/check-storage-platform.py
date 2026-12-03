"""Open the verified worker locally in a desktop browser or an Android Chrome emulator."""
import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
shared = runpy.run_path(str(ROOT / "scripts/check-workspace-ui.py"))


def check_page(page, origin, expected):
    page.goto(origin + "/#writeoffs")
    page.get_by_role("button", name="Добавить списание").click()
    dialog = page.get_by_role("dialog", name="Новое списание")
    dialog.get_by_role("combobox", name="Точка").click()
    page.get_by_role("option", name="Кирова", exact=True).click()
    dialog.get_by_label("Что списано").fill("Тестовая упаковка")
    dialog.get_by_label("Вес или количество").fill("0,5")
    dialog.get_by_role("combobox", name="Единица").click()
    page.get_by_role("option", name="кг", exact=True).click()
    dialog.get_by_label("Причина (необязательно)").fill("Учебное списание")
    dialog.get_by_label("Фото списания").set_input_files({
        "name": "photo.png", "mimeType": "image/png", "buffer": (ROOT / "public/desk-favicon-32.png").read_bytes()})
    dialog.get_by_role("button", name="Сохранить списание").click()
    page.get_by_text("Списание сохранено", exact=True).wait_for()
    page.get_by_role("button", name="Посмотреть фото").first.click()
    assert page.locator(".writeoff-list img").first.evaluate("img => img.decode().then(() => img.naturalWidth===32)")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
    assert page.locator('meta[name="okta-desk-build"]').get_attribute("content") == expected
    page.goto(origin + "/#settings")
    page.get_by_role("button", name="Хранилище приложения").click()
    storage = page.get_by_role("dialog", name="Хранилище приложения")
    storage.get_by_role("progressbar").wait_for()
    assert "840 ГБ" in storage.inner_text()
    assert storage.locator("dl > div").filter(has_text="Фото списаний").locator("dd").inner_text() != "0 Б"


def android_browser(pw, origin):
    port = origin.rsplit(":", 1)[1]
    def adb(*args):
        return subprocess.check_output(["adb", *args], text=True, timeout=60).strip()
    adb("reverse", "tcp:" + port, "tcp:" + port)
    adb("shell", "am", "set-debug-app", "--persistent", "com.android.chrome")
    # Chrome reads its temporary flags only for this dedicated test device.
    adb("shell", "echo 'chrome --disable-fre --no-first-run' > /data/local/tmp/chrome-command-line")
    adb("shell", "am", "force-stop", "com.android.chrome")
    adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", origin, "-p", "com.android.chrome")
    dev_port = adb("forward", "tcp:0", "localabstract:chrome_devtools_remote")
    endpoint = "http://127.0.0.1:" + dev_port
    for _ in range(45):
        try:
            with urllib.request.urlopen(endpoint + "/json/version", timeout=2) as res:
                print("Android browser", json.load(res)["Browser"], flush=True)
            return pw.chromium.connect_over_cdp(endpoint)
        except OSError:
            time.sleep(1)
    raise RuntimeError("The Android test browser did not expose a local debugging socket")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("platform", choices=["mac", "windows", "android"])
    parser.add_argument("expected")
    args = parser.parse_args()
    with shared["staff_preview"]() as origin, sync_playwright() as pw:
        if args.platform == "android":
            browser = android_browser(pw, origin)
            page = browser.contexts[0].new_page()
        else:
            browser = pw.webkit.launch(executable_path=os.getenv("WEBKIT_PATH")) if args.platform == "mac" else pw.chromium.launch(channel="msedge")
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="ru-RU")
        try:
            check_page(page, origin, args.expected)
            print(args.platform, browser.version, "photo, reason, storage and geometry passed")
        finally:
            browser.close()


if __name__ == "__main__":
    main()
