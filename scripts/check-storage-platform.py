"""Open the verified worker locally in a desktop browser or an Android Chrome emulator."""
import argparse
import base64
import io
import re
import zipfile
import json
import os
from pathlib import Path
import runpy
import subprocess
import time
import urllib.request
import uuid

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
shared = runpy.run_path(str(ROOT / "scripts/check-workspace-ui.py"))


def check_visible_photo(image, width, height):
    image.scroll_into_view_if_needed(timeout=15000)
    expect(image).to_be_in_viewport(timeout=15000)
    expect(image).to_have_js_property("complete", True, timeout=20000)
    expect(image).to_have_js_property("naturalWidth", width, timeout=20000)
    actual = image.evaluate('''img => {
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=1;
      const ctx=canvas.getContext("2d");
      ctx.drawImage(img,0,0,1,1);
      return [img.naturalHeight,ctx.getImageData(0,0,1,1).data[3]>0];
    }''')
    assert actual == [height, True], actual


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
    expect(dialog).to_be_hidden()
    receipt = page.locator('.page-writeoffs .journal-receipt[role="status"][aria-live="polite"]')
    expect(receipt).to_have_text("Списание сохранено")
    expect(page.locator(".toast").filter(has_text="Списание сохранено")).to_have_count(0)
    page.get_by_role("button", name="Посмотреть фото").first.click()
    check_visible_photo(page.get_by_role("dialog", name="Фото списания", exact=True).locator("img"), 32, 32)
    page.get_by_role("dialog", name="Фото списания", exact=True).get_by_role("button", name="Закрыть", exact=True).click()
    expect(receipt).to_be_empty()
    print("Writeoff photo visible and decoded", flush=True)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
    assert page.locator('meta[name="okta-desk-build"]').get_attribute("content") == expected
    page.goto(origin + "/#settings")
    page.get_by_role("button", name="Хранилище приложения").click()
    storage = page.get_by_role("dialog", name="Хранилище приложения")
    storage.get_by_role("progressbar").wait_for()
    assert "840 ГБ" in storage.inner_text()
    assert storage.locator("dl > div").filter(has_text="Фото списаний").locator("dd").inner_text() != "0 Б"


    storage.get_by_role("button", name="Закрыть", exact=True).click()
    page.goto(origin + "/#writeoffs")
    folders = page.get_by_role("navigation", name="Папки точек")
    place = folders.get_by_role("button", name=re.compile("^Кирова"))
    expect(place).to_contain_text("1 списание")
    place.click()
    page.reload()
    expect(page.get_by_role("button", name="Все точки")).to_be_visible()
    remove = page.get_by_role("button", name="Убрать из списка списание «Тестовая упаковка»")
    remove.click()
    confirmation = page.get_by_role("dialog", name="Убрать из списка?")
    confirmation.get_by_role("button", name="Отмена").click()
    remove.click()
    confirmation.get_by_role("button", name="Убрать", exact=True).click()
    expect(confirmation).to_be_hidden()
    expect(receipt).to_have_text("Списание убрано из списка")
    expect(page.locator(".toast").filter(has_text="Списание убрано из списка")).to_have_count(0)
    page.get_by_text("На этой точке пока нет списаний", exact=True).wait_for()
    page.get_by_role("button", name="Все точки").click()
    expect(place).to_contain_text("0 списаний")
    expect(receipt).to_have_count(0)
    print("WRITEOFF_LOCATION_FOLDERS_OK", flush=True)
    invoice_camera(page, origin)


def invoice_camera(page, origin):
    # A two-frame MPO from Pillow represents a genuine camera JPEG with a second view.
    original = (ROOT / "public/desk-favicon-32.png").read_bytes()
    camera = (ROOT / "tests/fixtures/invoice-camera.mpo.jpg").read_bytes()
    ordinary_jpeg = base64.b64decode(page.evaluate("document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]"))
    page.goto(origin + "/#invoices")
    page.get_by_role("button", name="Загрузить накладную", exact=True).click()
    form = page.get_by_role("dialog", name="Загрузить накладную")
    form.get_by_role("combobox", name="Точка").click()
    page.get_by_role("option", name=re.compile("Кирова")).click()
    form.get_by_role("combobox", name="Оплата").click()
    page.get_by_role("option", name="Оплачено", exact=True).click()
    form.get_by_label("Поставщик и номер (необязательно)").fill("Проверка фото камеры")
    form.get_by_label("Выбрать файлы").set_input_files([
        {"name": "original.png", "mimeType": "image/jpeg", "buffer": original},
        {"name": "ordinary.jpg", "mimeType": "image/jpeg", "buffer": ordinary_jpeg},
        {"name": "camera.jpg", "mimeType": "image/jpeg", "buffer": camera},
    ])
    # Structural preparation completes before entry/begin, so accepted files
    # retain one manifest and are never uploaded a second time for conversion.
    form.get_by_text("camera (копия).jpg", exact=False).wait_for()
    expect(form.get_by_role("button", name="Подготовить JPEG-копию")).to_have_count(0)
    assert form.get_by_label("Поставщик и номер (необязательно)").input_value() == "Проверка фото камеры"
    begins, uploads, refusals = [], [], []
    def recorded(request):
        if "/api/entry/begin" in request.url: begins.append(request)
        if "/api/entry/upload?" in request.url: uploads.append(request.url)
    def refused(response):
        if "/api/entry/upload?" in response.url and response.status == 415: refusals.append(response)
    page.on("request", recorded)
    page.on("response", refused)
    form.get_by_role("button", name="Сохранить", exact=True).click()
    form.wait_for(state="hidden")
    page.remove_listener("request", recorded)
    page.remove_listener("response", refused)
    assert len(begins) == 1 and len(uploads) == 3 and len(set(uploads)) == 3 and not refusals, (len(begins), uploads, refusals)
    page.reload()
    link = page.get_by_role("link", name="Скачать подборку ZIP")
    link.wait_for()
    response = page.request.get(origin + link.get_attribute("href"))
    assert response.ok
    with zipfile.ZipFile(io.BytesIO(response.body())) as archive:
        png, = [name for name in archive.namelist() if name.endswith("original.png")]
        jpeg, = [name for name in archive.namelist() if name.endswith("camera (копия).jpg")]
        ordinary, = [name for name in archive.namelist() if name.endswith("ordinary.jpg")]
        assert archive.read(png) == original and archive.read(ordinary) == ordinary_jpeg
        copy = archive.read(jpeg)
        assert copy != camera and copy[:2] == bytes.fromhex("ffd8") and copy[-2:] == bytes.fromhex("ffd9")
    image = page.get_by_alt_text("camera (копия).jpg", exact=True)
    preview = page.get_by_role("button", name="Посмотреть фото «camera (копия).jpg»", exact=True)
    if not preview.is_visible():
        page.get_by_text("Проверка фото камеры", exact=True).click()
    expect(image).to_have_count(0)
    preview.click()
    check_visible_photo(image, 320, 180)
    page.get_by_role("dialog", name="camera (копия).jpg", exact=True).get_by_role("button", name="Закрыть").click()
    print("Invoice camera copy visible, original attachments verified in ZIP", flush=True)


def android_browser(pw, origin):
    port = origin.rsplit(":", 1)[1]
    def adb(*args):
        return subprocess.check_output(["adb", *args], text=True, timeout=60).strip()
    adb("shell", "svc", "power", "stayon", "true")
    adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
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


def android_chrome_notifications():
    keys = subprocess.check_output(["adb", "shell", "cmd", "notification", "list"], text=True, timeout=5)
    return {key.strip() for key in keys.splitlines() if "|com.android.chrome|" in key}


def check_quick_reaction(page, origin, touch):
    sent = page.request.post(origin + "/api/message?region=kmv", headers={"Origin": origin},
                             data={"topic_id":"handover", "token":str(uuid.uuid4()), "body":"Проверочное сообщение"})
    assert sent.ok, sent.text()
    seq = sent.json()["seq"]
    page.goto(origin + "/#topics/handover?region=kmv&message=" + str(seq))
    row = page.locator(f'article[data-message-seq="{seq}"]')
    text = row.locator(".reaction-enabled .bubble-copy p")
    text.scroll_into_view_if_needed()
    if touch:
        box = text.bounding_box()
        point = {"x":box["x"] + box["width"]/2, "y":box["y"] + box["height"]/2}
        session = page.context.new_cdp_session(page)
        try:
            for _ in range(2):
                session.send("Input.dispatchTouchEvent", {"type":"touchStart", "touchPoints":[point]})
                session.send("Input.dispatchTouchEvent", {"type":"touchEnd", "touchPoints":[]})
        finally:
            session.detach()
    else:
        text.dblclick()
    expect(row.get_by_role("button", name="Палец вверх · 1")).to_have_attribute("aria-pressed", "true")
    row.get_by_role("button", name="Действия с сообщением").click()
    page.get_by_role("dialog").get_by_role("button", name="Готово", exact=True).click()
    page.reload()
    selected = row.get_by_role("button", name="Готово · 1")
    expect(selected).to_have_attribute("aria-pressed", "true")
    selected.click()
    expect(selected).to_have_count(0)
    print("CHAT_QUICK_REACTION_OK", "touch" if touch else "mouse", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("platform", choices=["mac", "windows", "android"])
    parser.add_argument("expected")
    args = parser.parse_args()
    check_push = args.platform in ("android", "windows")
    followups = runpy.run_path(str(ROOT / "scripts/check-support-followups.py"))
    prepare = (lambda db: followups["prepare_badging"](db, count=2)) if check_push else None
    with shared["staff_preview"](chat_colleagues=check_push, prepare=prepare, push_preview_fixture=check_push) as origin, sync_playwright() as pw:
        if args.platform == "android":
            browser = android_browser(pw, origin)
            subprocess.run(["adb", "shell", "pm", "grant", "com.android.chrome", "android.permission.POST_NOTIFICATIONS"], check=True)
            page = browser.contexts[0].new_page()
            page.bring_to_front()
        else:
            browser = pw.webkit.launch(executable_path=os.getenv("WEBKIT_PATH")) if args.platform == "mac" else pw.chromium.launch(channel="msedge")
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="ru-RU")
        try:
            check_page(page, origin, args.expected)
            print(args.platform, browser.version, "photo, reason, storage and geometry passed")
            check_quick_reaction(page, origin, touch=args.platform == "android")
            if check_push:
                system_tray = android_chrome_notifications if args.platform == "android" else None
                followups["late_chat_push"](page, origin, system_tray)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
