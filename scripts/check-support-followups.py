"""Exercise the actual support, roster and chat UI with an isolated account."""
import base64
import hashlib
import json
from pathlib import Path
import re
import runpy
import sqlite3
import struct
import subprocess
import time
import uuid
import zlib

from playwright.sync_api import expect


interaction_ui = runpy.run_path(str(Path(__file__).resolve().with_name("check-interaction-controls.py")))
choice_ui = runpy.run_path(str(Path(__file__).resolve().with_name("check-choice-ui.py")))
watch_native_contextmenu = choice_ui["watch_native_contextmenu"]
emit_system_contextmenu = choice_ui["emit_system_contextmenu"]
assert_native_contextmenu = choice_ui["assert_native_contextmenu"]


def screenshot(color=(22, 76, 132), width=24, height=16, device_metadata=True):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    # ImageMagick's virtual-page chunk is valid device metadata, unnecessary for a stored screenshot.
    pixel = bytes(color)
    virtual_page = chunk(b"vpAg", struct.pack(">IIB", width, height, 0)) if device_metadata else b""
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + virtual_page
            + chunk(b"IDAT", zlib.compress((b"\0" + pixel * width) * height)) + chunk(b"IEND", b""))


def attachments(page, origin, clipboard=True):
    page.goto(origin + "/#support")
    payload = screenshot()
    for method in (["file", "paste"] if clipboard else ["file"]):
        page.get_by_role("button", name="Новое обращение").click()
        dialog = page.get_by_role("dialog", name="Сообщить о проблеме")
        subject = "Проверка изображения " + method
        if method == "paste":
            # Use the system clipboard shortcut with the dialog itself focused immediately after opening.
            page.evaluate("""async payload => {
              const bytes=Uint8Array.from(atob(payload), c=>c.charCodeAt(0));
              await navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([bytes],{type:'image/png'})})]);
            }""", base64.b64encode(payload).decode("ascii"))
            page.keyboard.press("Control+v")
        else:
            dialog.get_by_label("Скриншот", exact=True).set_input_files({
                "name": "screen.png", "mimeType": "image/png", "buffer": payload})
        dialog.get_by_alt_text("Выбранный скриншот").wait_for(timeout=5000)
        dialog.get_by_role("textbox", name="Что произошло?").fill(subject)
        with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/support")) as sent:
            dialog.get_by_role("button", name="Отправить обращение").click()
        assert sent.value.status == 200, (method, sent.value.status, sent.value.text())
        record = page.locator("button.desk-record").filter(has_text=subject)
        record.click()
        detail = page.get_by_role("dialog", name=re.compile("Обращение №"))
        with page.expect_response(lambda r: "/api/support/image?" in r.url) as received:
            detail.get_by_role("button", name="Посмотреть скриншот").click()
        assert received.value.status == 200 and b"vpAg" not in received.value.body()
        enlarged = page.get_by_role("dialog", name=re.compile("^Скриншот к обращению"))
        picture = enlarged.locator("img")
        assert picture.evaluate("""async img => {
          await img.decode();const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
          ctx.drawImage(img,0,0);return [img.naturalWidth,img.naturalHeight,...ctx.getImageData(0,0,1,1).data]
        }""") == [24, 16, 22, 76, 132, 255]
        enlarged.get_by_role("button", name="Закрыть", exact=True).click()
        detail.get_by_role("button", name="Закрыть", exact=True).click()


def session_cover(page, origin):
    page.goto(origin+"/#support")
    page.get_by_role("button", name="Новое обращение").wait_for()
    page.evaluate("window.dispatchEvent(new Event('pagehide'))")
    cover=page.locator("#session-check")
    expect(cover.get_by_text("Okta-Desk",exact=True)).to_be_visible()
    expect(cover.get_by_role("status")).to_have_text("Проверяем вход…")
    # The cover uses the embedded master via CSS content, even when offline.
    icon = cover.locator("img.launch-icon")
    expect(icon).to_be_visible()
    assert icon.evaluate("""async el => {
        const content = getComputedStyle(el).content;
        if (!content.startsWith('url("data:image/svg+xml;base64,')) return false;
        const image = new Image();
        image.src = content.slice(5, -2);
        await image.decode();
        const rect = el.getBoundingClientRect();
        return image.naturalWidth === 1024 && image.naturalHeight === 1024 &&
            rect.width === 80 && rect.height === 80;
    }""")
    assert not page.locator("#root").is_visible()
    page.route("**/api/state?**",lambda route:route.abort("failed"))
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
    retry=cover.get_by_role("button",name="Проверить снова")
    expect(retry).to_be_visible()
    page.unroute("**/api/state?**")
    retry.click()
    expect(cover).to_be_hidden()
    expect(page.get_by_role("button", name="Новое обращение")).to_be_visible()


def multi_report_and_duties(page, origin):
    page.goto(origin + "/#support")
    page.get_by_role("button", name="Новое обращение").click()
    editor = page.get_by_role("dialog", name="Сообщить о проблеме")
    field = editor.get_by_role("textbox", name="Что произошло?")
    assert field.evaluate("""el => {
        const original=el.offsetHeight;el.rows=4;
        const four=el.offsetHeight;el.rows=8;
        return el.offsetHeight===original && original>=1.65*four;
    }""")
    field.fill("Тест нескольких вложений")
    clip = (Path(__file__).resolve().parents[1] / "tests/fixtures/blue-frame.mp4").read_bytes()
    editor.get_by_label("Добавить вложения", exact=True).set_input_files([
        {"name": "a.png", "mimeType": "image/png", "buffer": screenshot()},
        {"name": "b.png", "mimeType": "image/png", "buffer": screenshot((77, 14, 80))},
        {"name": "test.mp4", "mimeType": "video/mp4", "buffer": clip}])
    expect(editor.get_by_alt_text("Скриншот 2")).to_be_visible()
    expect(editor.get_by_label("Запись экрана 3", exact=True)).to_be_visible()
    with page.expect_response(lambda r: r.request.method == "POST" and "/api/support?media=1" in r.url) as saved:
        editor.get_by_role("button", name="Отправить обращение").click()
    assert saved.value.status == 200, saved.value.text()
    row = page.locator("button.desk-record").filter(has_text="Тест нескольких вложений")
    expect(row.get_by_text("3 вложения", exact=True)).to_be_visible()
    reads = []
    def record_media(request):
        if "/api/support/attachment?" in request.url:
            reads.append(request.url)
    page.on("request", record_media)
    row.click()
    detail = page.get_by_role("dialog", name=re.compile("Обращение №"))
    detail.get_by_text("Вложения (3)", exact=True).click()
    buttons = detail.locator(".report-media-list button.photo-preview.desk-screenshot")
    expect(buttons).to_have_count(2)
    expect(buttons.first).to_be_visible()
    assert not reads
    for index in (0, 1):
        buttons.nth(index).click()
        enlarged = page.get_by_role("dialog", name="Скриншот " + str(index + 1), exact=True)
        assert enlarged.locator("img").evaluate("img=>img.decode().then(()=>img.naturalWidth===24)")
        assert len(set(reads)) == index + 1
        enlarged.get_by_role("button", name="Закрыть", exact=True).click()
        expect(buttons.nth(index).locator("canvas")).to_be_visible()
        assert len(reads) == index + 1
    page.remove_listener("request", record_media)
    video = detail.get_by_label("Запись экрана 3", exact=True)
    expect(video).to_be_hidden()
    assert video.get_attribute("src") is None
    with page.expect_response(lambda r: "/api/support/attachment?" in r.url and r.headers.get("content-type") == "video/mp4"):
        detail.get_by_role("button", name="Воспроизвести · Запись экрана 3").click()
    expect(video).to_be_visible()
    page.wait_for_function("document.querySelector('.report-media-list video').currentTime > 0")
    download = page.request.get(origin + video.get_attribute("src"),headers={"Range":"bytes=0-15"})
    assert download.status == 206 and download.body() == clip[:16]
    detail.get_by_role("button", name="Закрыть", exact=True).click()

    page.goto(origin+"/#materials/duties")
    page.get_by_role("button", name="Добавить должностную").click()
    dialog = page.get_by_role("dialog", name="Новая должностная")
    dialog.get_by_label("Название должностной").fill("Тест существующей должностной")
    dialog.get_by_label("Обязанности", exact=True).fill("Исходный текст")
    dialog.get_by_role("button",name="Сохранить",exact=True).click()
    pencil = page.get_by_role("button",name="Редактировать Тест существующей должностной")
    assert not pencil.inner_text().strip()
    bounds = pencil.bounding_box()
    assert bounds["width"] >= 44 and bounds["height"] >= 44
    pencil.click()
    dialog = page.get_by_role("dialog", name="Редактировать должностную")
    expect(dialog.get_by_label("Обязанности", exact=True)).to_have_value("Исходный текст")
    dialog.get_by_label("Обязанности", exact=True).fill("Изменения после проверки")
    dialog.get_by_role("button",name="Сохранить",exact=True).click()
    expect(dialog).to_have_count(0)
    page.reload()
    page.locator("summary").filter(has_text="Тест существующей должностной").click()
    expect(page.get_by_text("Изменения после проверки",exact=True)).to_be_visible()


def support_history_and_retry(page, origin):
    headers = {"Origin": origin}
    report_id = str(uuid.uuid4())
    title = "Тест длинной переписки"
    created = page.request.post(origin + "/api/support", headers=headers, multipart={"id": report_id, "description": title})
    assert created.ok, created.text()
    messages = [f"Сообщение {i}" for i in range(1, 66)]

    def append(body):
        response = page.request.post(origin + "/api/support/messages", headers=headers,
                                     data={"id": report_id, "token": str(uuid.uuid4()), "body": body})
        assert response.ok, response.text()

    for body in messages:
        append(body)
    page.goto(origin + "/#support")
    row = page.locator("button.desk-record").filter(has_text=title)
    row.click()
    dialog = page.get_by_role("dialog")
    history = dialog.locator(".desk-conversation ol")
    bodies = history.locator("li p")
    expect(bodies).to_have_text(messages[-30:])
    history.evaluate("el => el.scrollTop = 42")
    anchor = bodies.first
    offset = "el => el.getBoundingClientRect().top - el.closest('ol').getBoundingClientRect().top"
    initial_top = anchor.evaluate(offset)
    before_url = re.compile(r"/api/support/messages\?id=[^&]+&before=\d+$")
    page.route(before_url, lambda route: route.fulfill(status=503, content_type="text/html", body="Unavailable"))
    dialog.get_by_role("button", name="Предыдущие сообщения").click()
    expect(dialog.get_by_role("alert")).to_have_text("Сервис временно недоступен. Попробуйте ещё раз.")
    expect(bodies).to_have_text(messages[-30:])
    page.unroute(before_url)
    dialog.get_by_role("button", name="Повторить").click()
    expect(bodies).to_have_text(messages[-60:])
    assert abs(history.get_by_text(messages[-30], exact=True).evaluate(offset) - initial_top) <= 2
    dialog.get_by_role("button", name="Предыдущие сообщения").click()
    expect(bodies).to_have_text(messages)
    draft = dialog.get_by_role("textbox", name="Сообщение по обращению", exact=True)
    draft.fill("Черновик ответа")
    append("Новое сообщение")
    dialog.get_by_role("button", name="Обновить переписку").click()
    expect(bodies).to_have_text(messages + ["Новое сообщение"])
    expect(draft).to_have_value("Черновик ответа")
    dialog.get_by_role("button", name="Отправить сообщение").click()
    expect(bodies).to_have_text(messages + ["Новое сообщение", "Черновик ответа"])
    expect(draft).to_have_value("")
    dialog.get_by_role("button", name="Закрыть", exact=True).click()
    url = origin + "/api/support"
    for status in (503, 403):
        page.route(url, lambda route: route.fulfill(status=status, content_type="text/html", body="Unavailable"))
        page.get_by_role("button", name="Обновить обращения").click()
        expect(page.locator(".desk-work [role=alert]")).to_be_visible()
        if status == 503:
            expect(row).to_be_visible()
        else:
            expect(page.locator("button.desk-record")).to_have_count(0)
        page.unroute(url)
        page.get_by_role("button", name="Повторить", exact=True).click()
        expect(row).to_be_visible()
    row.click()
    dialog.get_by_role("button", name="Редактировать обращение").click()
    dialog.get_by_role("textbox", name="Что произошло?").fill("Изменённая тема переписки")
    page.route(url, lambda route: route.fulfill(status=503, content_type="text/html", body="Unavailable"))
    dialog.get_by_role("button", name="Сохранить изменения").click()
    expect(page.locator(".desk-work [role=alert]")).to_be_visible()
    expect(row).to_have_count(0)
    page.unroute(url)
    page.get_by_role("button", name="Повторить", exact=True).click()
    expect(page.locator("button.desk-record").filter(has_text="Изменённая тема переписки")).to_be_visible()


def support_attachment_limit(page, origin):
    page.goto(origin + "/#support")
    page.get_by_role("button", name="Новое обращение").click()
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("Что произошло?").fill("Тест десяти вложений")
    pic = {"name": "photo.png", "mimeType": "image/png", "buffer": screenshot()}
    dialog.get_by_label("Добавить вложения").set_input_files([dict(pic, name=f"{i}.png") for i in range(10)])
    expect(dialog.locator(".report-media-item")).to_have_count(10)
    dialog.get_by_label("Скриншот", exact=True).set_input_files(pic)
    expect(dialog.get_by_role("alert")).to_have_text("Можно приложить до десяти файлов.")
    submit = dialog.get_by_role("button", name="Отправить обращение")
    expect(submit).to_be_disabled()
    expect(dialog.get_by_alt_text("Выбранный скриншот")).to_have_count(0)
    dialog.get_by_role("button", name="Оставить выбранные файлы").click()
    submit.click()
    row = page.locator("button.desk-record").filter(has_text="Тест десяти вложений")
    expect(row.get_by_text("10 вложений", exact=True)).to_be_visible()


def portrait_report(page, origin):
    page.goto(origin + "/#support")
    page.get_by_role("button", name="Новое обращение").click()
    editor = page.get_by_role("dialog", name="Сообщить о проблеме")
    pic = {"name": "portrait.png", "mimeType": "image/png", "buffer": screenshot(width=720, height=1440)}
    editor.get_by_label("Скриншот", exact=True).set_input_files(pic)
    expect(editor.get_by_alt_text("Выбранный скриншот")).to_be_visible()
    more = editor.get_by_label("Добавить фото или скриншоты", exact=True)
    more.set_input_files([dict(pic, name=f"{i}.png", buffer=screenshot()) for i in range(9)])
    expect(editor.locator(".report-media-item")).to_have_count(9)
    more.set_input_files(pic)
    expect(editor.get_by_role("alert")).to_have_text("Можно приложить до десяти файлов.")
    assert editor.get_by_alt_text("Скриншот 1", exact=True).evaluate("""async img=>{
      await img.decode();
      const bounds=img.closest('button').getBoundingClientRect(),photo=img.getBoundingClientRect();
      return photo.top>=bounds.top-1 && photo.bottom<=bounds.bottom+1 && photo.height>0 &&
        getComputedStyle(img).objectFit==='contain' && img.naturalHeight>img.naturalWidth;
    }""")
    for number in [2, 10]:
        item = editor.locator(".report-media-item").nth(number-2)
        expect(item.get_by_alt_text(f"Скриншот {number}", exact=True)).to_be_visible()
        expect(item.locator("small")).to_contain_text(f"Скриншот {number} ·")
        expect(item.get_by_role("button", name=f"Убрать фото {number}", exact=True)).to_be_enabled()
    editor.get_by_role("button", name="Убрать фото 1", exact=True).click()
    expect(editor.get_by_role("alert")).to_have_count(0)
    first = editor.locator(".report-media-item").first
    expect(first.get_by_alt_text("Скриншот 1", exact=True)).to_be_visible()
    expect(first.get_by_role("button", name="Убрать фото 1", exact=True)).to_be_enabled()
    editor.get_by_role("button", name="Закрыть", exact=True).click()


def edit_report(page, origin):
    page.goto(origin + "/#support")
    original = "Проверка изображения paste"
    updated = original + " — уточнено автором"
    row = page.locator("button.desk-record").filter(has_text=original)
    row.click()
    detail = page.get_by_role("dialog", name=re.compile("Обращение №"))
    detail.get_by_role("button", name="Редактировать обращение", exact=True).click()
    editor = page.get_by_role("dialog", name="Редактировать обращение", exact=True)
    expect(editor.get_by_role("textbox", name="Что произошло?")).to_have_value(original)
    current = editor.get_by_role("button", name="Посмотреть фото «Текущий скриншот»", exact=True)
    expect(current.locator("img")).to_have_count(0)
    current.click()
    enlarged = page.get_by_role("dialog", name="Текущий скриншот", exact=True)
    assert enlarged.locator("img").evaluate("img => img.decode().then(() => img.naturalWidth === 24)")
    enlarged.get_by_role("button", name="Закрыть", exact=True).click()
    # Type immediately after close. A native viewer that is still modal can
    # swallow this edit even though the input behind it is already visible.
    description = editor.get_by_role("textbox", name="Что произошло?")
    description.fill(updated)
    expect(description).to_have_value(updated)
    editor.get_by_label("Скриншот", exact=True).set_input_files({
        "name": "replacement.png", "mimeType": "image/png", "buffer": screenshot()})
    editor.get_by_alt_text("Выбранный скриншот", exact=True).wait_for()
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/support/edit")) as replaced:
        editor.get_by_role("button", name="Сохранить изменения", exact=True).click()
    assert replaced.value.status == 200, replaced.value.text()
    stored = page.request.get(origin + "/api/support")
    assert stored.ok and sum(item["description"] == updated for item in stored.json()["items"]) == 1
    expect(page.get_by_role("status").filter(has_text="Обращение обновлено")).to_be_visible()
    row = page.locator("button.desk-record").filter(has_text=updated)
    expect(row.get_by_text("1 вложение", exact=True)).to_be_visible()
    row.click()
    detail.get_by_role("button", name="Редактировать обращение", exact=True).click()
    editor.get_by_role("button", name="Убрать скриншот", exact=True).click()
    expect(editor.get_by_text("Скриншот будет удалён.", exact=False)).to_be_visible()
    editor.get_by_role("button", name="Оставить прежний", exact=True).click()
    expect(current).to_be_visible()
    editor.get_by_role("button", name="Убрать скриншот", exact=True).click()
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/support/edit")) as removed:
        editor.get_by_role("button", name="Сохранить изменения", exact=True).click()
    assert removed.value.status == 200, removed.value.text()
    row = page.locator("button.desk-record").filter(has_text=updated)
    expect(row.locator(".desk-file-count")).to_have_count(0)
    row.click()
    expect(detail.get_by_role("button", name="Посмотреть скриншот")).to_have_count(0)
    expect(detail.get_by_text(updated, exact=True)).to_be_visible()
    detail.get_by_role("button", name="Закрыть", exact=True).click()


def profile_avatar(page, origin):
    page.goto(origin + "/#support")
    page.get_by_role("button", name=re.compile("^Профиль ·")).click()
    dialog = page.get_by_role("dialog", name="Профиль", exact=True)
    dialog.get_by_role("button", name="Добавить фотографию", exact=True).click()
    form = dialog.locator('form[aria-label="Фотография профиля"]')
    picker = form.get_by_label("Выбрать фотографию профиля", exact=True)
    preview = form.locator(".avatar-editor-preview img")
    picker.set_input_files(str(Path(__file__).resolve().parents[1] / "tests/fixtures/avatar-test.heic"))
    expect(preview).to_have_js_property("naturalWidth", 90, timeout=18000)
    expect(preview).to_have_js_property("naturalHeight", 126)
    # Cancel exits the editor; reopening must not retain the prepared HEIC draft
    # or write a revision before the employee explicitly saves another choice.
    before_cancel = page.request.get(origin + "/api/state").json()["viewer"]
    avatar_writes = []
    def record_avatar_write(request):
        if request.method == "POST" and request.url.endswith("/api/avatar"):
            avatar_writes.append(request.url)
    page.on("request", record_avatar_write)
    expect(form.get_by_role("button", name="Отмена", exact=True)).to_have_count(1)
    expect(form.get_by_role("button", name="Отменить выбор", exact=True)).to_have_count(0)
    form.get_by_role("button", name="Отмена", exact=True).click()
    expect(form).to_have_count(0)
    expect(dialog.locator(".profile-line .avatar img")).to_have_count(0)
    dialog.get_by_role("button", name="Добавить фотографию", exact=True).click()
    expect(form).to_be_visible()
    expect(preview).to_have_count(0)
    expect(form.get_by_role("button", name="Сохранить фотографию", exact=True)).to_be_disabled()
    assert picker.evaluate("input => input.files.length") == 0
    after_cancel = page.request.get(origin + "/api/state").json()["viewer"]
    for field in ("avatar_version", "avatar_revision"):
        assert after_cancel.get(field) == before_cancel.get(field), field
    assert avatar_writes == []
    page.remove_listener("request", record_avatar_write)
    picker.set_input_files({
        "name": "profile.png", "mimeType": "image/png", "buffer": screenshot()})
    preview.wait_for()
    assert preview.evaluate("img => img.decode().then(() => img.src.startsWith('blob:') && img.naturalWidth === 24)")

    # The server commits first, but the browser loses the response. The exact retry must not add a revision.
    committed = []
    def lose_response(route):
        response = route.fetch()
        assert response.status == 200, response.text()
        committed.append(response.json())
        route.abort("failed")
    page.route("**/api/avatar", lose_response)
    form.get_by_role("button", name="Сохранить фотографию", exact=True).click()
    expect(form.get_by_role("alert")).to_contain_text("Нет связи с Okta-Desk")
    page.unroute("**/api/avatar", lose_response)
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/avatar")) as retried:
        form.get_by_role("button", name="Сохранить фотографию", exact=True).click()
    assert retried.value.status == 200 and retried.value.json() == committed[0]
    expect(form).to_have_count(0)
    image = dialog.locator(".profile-line .avatar img")
    image.wait_for()
    assert image.evaluate("img => img.decode().then(() => new URL(img.src).searchParams.get('v'))") == "1"

    # A committed replacement with a failed screen refresh remains retryable at the new revision.
    dialog.get_by_role("button", name="Изменить фотографию", exact=True).click()
    form = dialog.locator('form[aria-label="Фотография профиля"]')
    form.get_by_label("Выбрать фотографию профиля", exact=True).set_input_files({
        "name": "replacement.png", "mimeType": "image/png", "buffer": screenshot((132, 76, 22))})
    failed_reads = []
    replacement_writes = []
    def record_replacement(request):
        if request.method == "POST" and request.url.endswith("/api/avatar"):
            replacement_writes.append(request.url)
    page.on("request", record_replacement)
    def fail_refresh(route):
        assert route.request.method == "GET"
        failed_reads.append(503)
        route.fulfill(status=503, content_type="application/json", body='{"error":"Проверка обновления экрана"}')
    page.route("**/api/state?**", fail_refresh, times=2)
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/avatar")) as replaced:
        form.get_by_role("button", name="Сохранить фотографию", exact=True).click()
    assert replaced.value.status == 200 and replaced.value.json()["version"] == 2
    expect(form.get_by_role("alert")).to_contain_text("Фотография сохранена, но экран не обновился")
    assert failed_reads == [503, 503]
    assert len(replacement_writes) == 1
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/avatar")) as refreshed:
        form.get_by_role("button", name="Проверить и обновить", exact=True).click()
    assert refreshed.value.status == 200 and refreshed.value.json()["version"] == 2
    expect(form).to_have_count(0)
    assert len(replacement_writes) == 2
    page.remove_listener("request", record_replacement)
    assert page.request.get(origin + "/api/state").json()["viewer"]["avatar_revision"] == 2

    # A single failed state read recovers automatically and never repeats the avatar POST.
    dialog.get_by_role("button", name="Изменить фотографию", exact=True).click()
    form = dialog.locator('form[aria-label="Фотография профиля"]')
    form.get_by_label("Выбрать фотографию профиля", exact=True).set_input_files({
        "name": "single-failure.png", "mimeType": "image/png", "buffer": screenshot((22, 132, 76))})
    recovered_reads = []
    replacement_writes.clear()
    page.on("request", record_replacement)
    def one_failed_refresh(route):
        assert route.request.method == "GET"
        if not recovered_reads:
            recovered_reads.append(503)
            route.fulfill(status=503, content_type="application/json", body='{"error":"Временный отказ чтения"}')
        else:
            response = route.fetch()
            recovered_reads.append(response.status)
            route.fulfill(response=response)
    page.route("**/api/state?**", one_failed_refresh, times=2)
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/avatar")) as recovered:
        form.get_by_role("button", name="Сохранить фотографию", exact=True).click()
    assert recovered.value.status == 200 and recovered.value.json()["version"] == 3
    expect(form).to_have_count(0)
    assert recovered_reads == [503, 200]
    assert len(replacement_writes) == 1
    page.remove_listener("request", record_replacement)
    assert page.request.get(origin + "/api/state").json()["viewer"]["avatar_revision"] == 3

    # A broken authorized image falls back to initials without leaving a broken-image icon.
    def missing_image(route):
        route.fulfill(status=404, content_type="application/json", body='{"error":"Нет изображения"}')
    page.route("**/api/avatar/profile?**", missing_image)
    page.reload()
    page.get_by_role("button", name=re.compile("^Профиль ·")).click()
    expect(dialog.locator(".profile-line .avatar img")).to_have_count(0)
    displayed_name = dialog.locator(".profile-line strong").inner_text()
    initials = "".join(part[0] for part in displayed_name.split()[:2]).upper()
    expect(dialog.locator(".profile-line .avatar")).to_have_text(initials)
    page.unroute("**/api/avatar/profile?**", missing_image)
    dialog.get_by_role("button", name="Изменить фотографию", exact=True).click()
    form = dialog.locator('form[aria-label="Фотография профиля"]')
    form.get_by_role("button", name="Удалить фотографию", exact=True).click()
    expect(form.get_by_text("После сохранения вместо фотографии будут показаны инициалы.")).to_be_visible()
    form.get_by_role("button", name="Оставить фотографию", exact=True).click()
    expect(form.get_by_text("После сохранения вместо фотографии будут показаны инициалы.")).to_have_count(0)
    form.get_by_role("button", name="Удалить фотографию", exact=True).click()
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/avatar")) as removed:
        form.get_by_role("button", name="Сохранить фотографию", exact=True).click()
    assert removed.value.status == 200 and removed.value.json()["version"] == 4
    expect(dialog.locator(".profile-line .avatar img")).to_have_count(0)
    dialog.get_by_role("button", name="Добавить фотографию", exact=True).wait_for()
    dialog.get_by_role("button", name="Закрыть", exact=True).click()


def owner_status(page):
    row = page.locator("button.desk-record").filter(has_text="Проверка изображения file")
    detail = page.get_by_role("dialog", name=re.compile("Обращение №"))
    for status in ["В работе", "Решено", "Новое"]:
        row.click()
        detail.get_by_role("combobox", name=re.compile("^Статус")).click()
        page.get_by_role("option", name=status, exact=True).click()
        if status == "В работе":
            detail.get_by_label("Ответ сотруднику", exact=True).fill("Проверьте результат.")
            detail.get_by_label("Попросить автора проверить исправление").check()
        detail.get_by_role("button", name="Сохранить", exact=True).click()
        expect(row.get_by_text("Ждёт вашей проверки" if status == "В работе" else status, exact=True)).to_be_visible()
        if status == "В работе":
            expect(page.locator(".desk-notice")).to_have_text("Автору отправлен запрос на проверку")
            row.click()
            expect(detail.locator(".desk-status")).to_have_text("Ждёт вашей проверки")
            detail.get_by_role("button", name="Закрыть", exact=True).click()
        if status == "Решено":
            row.click()
            expect(detail.get_by_text("Автор подтвердил исправление.")).to_have_count(0)
            expect(detail.get_by_role("button", name="Вернуть обращение в работу")).to_be_visible()
            detail.get_by_role("button", name="Закрыть", exact=True).click()


def center(locator):
    box = locator.bounding_box()
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def roster(page, origin):
    page.goto(origin + "/#materials/schedule/kitchen")
    table = page.get_by_role("region", name="Кухня · Кирова", exact=True)
    names = table.locator("tbody .roster-chip")
    expect(names).to_have_text(["Альфа", "Бета"])
    table.locator("tbody").scroll_into_view_if_needed()
    start, end = center(names.first), center(names.last)
    page.mouse.move(*start)
    page.mouse.down()
    page.mouse.move(*end, steps=4)
    page.mouse.up()
    expect(names).to_have_text(["Бета", "Альфа"])
    page.reload()
    expect(names).to_have_text(["Бета", "Альфа"])
    table.get_by_role("button", name="Переместить Бета").press("ArrowDown")
    expect(names).to_have_text(["Альфа", "Бета"])
    header = table.locator('tbody th').first
    style = header.evaluate("""el=>{const s=getComputedStyle(el);return [el.offsetWidth,s.position,s.boxShadow]}""")
    assert style[0] >= 136 and style[1] == "sticky" and style[2] != "none", style


def hold_title(page, context, origin):
    page.goto(origin + "/#topics")
    row = page.locator(".room-results .chat-list-row:visible").first
    device = context.new_cdp_session(page)
    for title in [row.locator(".chat-list-title"), page.locator(".thread-head h2")]:
        title.scroll_into_view_if_needed()
        x, y = title.evaluate("""el=>{
          const text=document.createTreeWalker(el,NodeFilter.SHOW_TEXT).nextNode(), range=document.createRange();
          range.setStart(text,0);range.setEnd(text,1);
          const box=range.getBoundingClientRect();return [box.x+box.width/2,box.y+box.height/2];
        }""")
        watch_native_contextmenu(page)
        device.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        menu = page.get_by_role("dialog")
        try:
            menu.get_by_role("button", name="Без звука", exact=True).wait_for(timeout=2500)
            menu.get_by_text("Если вас отметят через @", exact=False).wait_for()
            # Keep the finger down through the app's delay, then cancel the browser event.
            emit_system_contextmenu(title)
            assert_native_contextmenu(page)
        finally:
            device.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        assert page.evaluate("document.getSelection().toString()") == ""
        menu.get_by_role("button", name="Закрыть", exact=True).tap()
        if row.is_visible():
            row.tap()
            page.locator(".thread-head h2").wait_for()


def private_group_conversation(page, origin, title, touch_device=None):
    page.goto(origin + "/#topics")
    page.get_by_role("button", name="Личные", exact=True).click()
    actions = page.get_by_role("button", name="Действия чата", exact=True)
    if actions.is_visible():
        actions.click()
    page.get_by_role("button", name="Новая группа", exact=True).click()
    form = page.get_by_role("dialog", name="Новая группа")
    form.get_by_label("Название группы").fill(title)
    form.get_by_role("checkbox", name=re.compile("Коллега Альфа")).check()
    form.get_by_role("button", name=re.compile("Создать группу")).click()
    page.locator(".thread-head").get_by_role("heading", name=title).wait_for()
    page.get_by_role("button", name="Параметры чата").click()
    details = page.get_by_role("dialog", name=title)
    expect(details.get_by_role("listitem").filter(has_text="Коллега Альфа")).to_be_visible()
    expect(details.get_by_role("listitem").filter(has_text="Коллега Бета")).to_have_count(0)
    details.get_by_role("button", name="Добавить участников").click()
    invites = page.get_by_role("dialog", name="Добавить участников")
    invites.get_by_role("checkbox", name=re.compile("Коллега Бета")).check()
    invites.get_by_role("button", name=re.compile("Добавить участников")).click()
    expect(invites).to_have_count(0)
    page.reload()
    page.get_by_role("button", name="Параметры чата").click()
    expect(details.get_by_role("listitem").filter(has_text="Коллега Бета")).to_be_visible()
    details.get_by_role("button", name="Закрыть", exact=True).click()
    composer = page.locator(".composer textarea")
    body = "Передаём смену вместе"
    composer.fill(body)
    page.locator(".composer button[type=submit]").click()
    message = page.locator(".message").filter(has_text=body)
    actions = page.get_by_role("dialog", name="Действия с сообщением")
    if touch_device:
        text = message.locator(".bubble-copy p")
        text.scroll_into_view_if_needed()
        x, y = center(text)
        watch_native_contextmenu(page)
        touch_device.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        try:
            actions.wait_for(timeout=2500)
            emit_system_contextmenu(text)
            assert_native_contextmenu(page)
        finally:
            touch_device.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        assert page.evaluate("document.getSelection().toString()") == ""
    else:
        message.get_by_role("button", name="Действия с сообщением").click()
    actions.get_by_role("button", name="Выделить текст").click()
    selection = actions.get_by_role("textbox", name="Текст для выделения и копирования")
    expect(selection).to_have_value(body)
    assert selection.evaluate("e=>e.selectionEnd-e.selectionStart") == len(body)
    assert selection.evaluate("""field => ['contextmenu','selectstart'].every(type => {
      let reached=0;
      const listener=()=>{reached++};
      field.addEventListener(type,listener);
      const event=new Event(type,{bubbles:true,cancelable:true});
      field.dispatchEvent(event);
      field.removeEventListener(type,listener);
      return !event.defaultPrevented && reached===1;
    })""")
    actions.get_by_role("button", name="Закрыть", exact=True).click()
    composer.fill("Черновик")
    composer.focus()
    composer.press("ControlOrMeta+a")
    assert composer.evaluate("e=>e.selectionEnd-e.selectionStart") == len("Черновик")

    # The group creator gets the same prepared-photo flow on the narrow Android layout.
    page.get_by_role("button", name="Параметры чата").click()
    expect(details.locator(".group-detail-members")).to_be_visible()
    details.get_by_role("button", name=re.compile("^(Добавить|Изменить) фото группы$"), exact=False).click()
    form = details.locator('form[aria-label="Фотография группы"]')
    form.get_by_label("Выбрать фотографию группы", exact=True).set_input_files({
        "name": "group.png", "mimeType": "image/png", "buffer": screenshot((76, 132, 22))})
    preview = form.locator(".avatar-editor-preview img")
    preview.wait_for()
    assert preview.evaluate("img => img.decode().then(() => img.naturalWidth === 24)")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/avatar")) as saved:
        form.get_by_role("button", name="Сохранить фотографию", exact=True).click()
    assert saved.value.status == 200 and saved.value.json()["version"] == 1, saved.value.text()
    expect(details).to_have_count(0)
    header_image = page.locator(".thread-head > .avatar img")
    header_image.wait_for()
    assert header_image.evaluate("img => img.decode().then(() => new URL(img.src).searchParams.get('v'))") == "1"

    def missing_group_image(route):
        route.fulfill(status=404, content_type="application/json", body='{"error":"Нет изображения"}')
    page.route("**/api/avatar/group?**", missing_group_image)
    page.reload()
    expect(page.locator(".thread-head > .avatar img")).to_have_count(0)
    expect(page.locator(".thread-head > .avatar")).to_have_text("ПС")
    page.unroute("**/api/avatar/group?**", missing_group_image)
    page.reload()
    header_image.wait_for()
    page.get_by_role("button", name="Параметры чата").click()
    details.get_by_role("button", name=re.compile("^(Добавить|Изменить) фото группы$"), exact=False).click()
    form = details.locator('form[aria-label="Фотография группы"]')
    form.get_by_role("button", name="Удалить фотографию", exact=True).click()
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/avatar")) as removed:
        form.get_by_role("button", name="Сохранить фотографию", exact=True).click()
    assert removed.value.status == 200 and removed.value.json()["version"] == 2
    expect(page.locator(".thread-head > .avatar img")).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")


def group_topic_form_geometry(page, form, widths=()):
    original = page.viewport_size
    try:
        for width in (*widths, original["width"]):
            if width != page.viewport_size["width"]:
                page.set_viewport_size({"width": width, "height": original["height"]})
            expect(form).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), width
            labels = form.locator(".topic-identity label")
            fields = form.locator(".topic-identity input")
            expect(labels).to_have_count(2)
            expect(fields).to_have_count(2)
            boxes = []
            for index in range(2):
                label, field = labels.nth(index), fields.nth(index)
                outer, inner = label.bounding_box(), field.bounding_box()
                assert outer and inner and inner["width"] > 0 and inner["height"] >= 38, (width, index, outer, inner)
                assert inner["x"] >= outer["x"] - 1 and inner["x"] + inner["width"] <= outer["x"] + outer["width"] + 1, (width, index, outer, inner)
                assert inner["y"] >= outer["y"] - 1 and inner["y"] + inner["height"] <= outer["y"] + outer["height"] + 1, (width, index, outer, inner)
                caption = label.evaluate("""el => {
                  const range=document.createRange();range.selectNodeContents(el.firstChild);
                  const r=range.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom};
                }""")
                assert caption["bottom"] <= inner["y"] + 1, (width, index, caption, inner)
                boxes.append(inner)
            assert boxes[0]["x"] + boxes[0]["width"] <= boxes[1]["x"] + 1, (width, boxes)
    finally:
        if page.viewport_size != original:
            page.set_viewport_size(original)


def group_topic_rows_geometry(page, panel, minimum_height):
    box = panel.bounding_box()
    assert box and box["height"] >= minimum_height, box
    results = panel.locator(".room-results")
    available = results.bounding_box()
    assert available and available["height"] >= minimum_height - 70, available
    rows = panel.locator(".chat-list-row")
    for index in range(rows.count()):
        row = rows.nth(index)
        row.scroll_into_view_if_needed()
        expect(row).to_be_visible()
        rect = row.bounding_box()
        assert rect and rect["width"] >= 280 and rect["height"] >= 60, (index, rect)
        assert rect["x"] >= -1 and rect["x"] + rect["width"] <= page.viewport_size["width"] + 1, (index, rect)
        visible = row.evaluate("""row => {
          const outer=row.parentElement.getBoundingClientRect(),r=row.getBoundingClientRect();
          const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          return {inside:r.y>=outer.y-1&&r.bottom<=outer.bottom+1,hit:hit===row||row.contains(hit)};
        }""")
        assert visible == {"inside": True, "hit": True}, (index, rect, available, visible)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")


def group_topics_touch(page, origin):
    state = page.request.get(origin + "/api/state")
    assert state.status == 200, state.text()
    parent = next(room["id"] for room in state.json()["rooms"]
                  if room["kind"] == "private_group" and room["title"] == "Проверка состава группы")
    for title, emoji in (("Первая тема на телефоне", "📋"), ("Вторая тема на телефоне", "❓")):
        response = page.request.post(origin + "/api/group-topic", data={
            "id": str(uuid.uuid4()), "parent_id": parent, "title": title, "emoji": emoji},
            headers={"Origin": origin, "Content-Type": "application/json"})
        assert response.status == 200, response.text()
    page.reload()
    expect(page.locator(".thread-head h2")).to_have_text("Проверка состава группы")
    page.get_by_role("button", name="Темы группы", exact=True).tap()
    panel = page.locator(".group-topic-list")
    expect(panel).to_be_visible()
    # Mobile keeps the thread mounted for state preservation, but the panel must hide it visually.
    expect(page.locator(".thread")).to_be_hidden()
    assert set(panel.locator(".chat-list-title").all_text_contents()) == {
        "Проверка состава группы", "Первая тема на телефоне", "Вторая тема на телефоне"}
    group_topic_rows_geometry(page, panel, 650)

    panel.get_by_role("button", name="Добавить тему в группу", exact=True).tap()
    form = page.get_by_role("dialog", name="Новая тема группы", exact=True)
    group_topic_form_geometry(page, form, widths=(320, 360, 393, 420))
    form.get_by_label("Название темы", exact=True).fill("Тема на телефоне")
    form.get_by_label("Эмодзи темы", exact=True).fill("📱")
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/group-topic")) as created:
        form.get_by_role("button", name="Добавить тему", exact=True).tap()
    assert created.value.status == 200, created.value.text()
    topic = created.value.json()["id"]
    expect(page.locator(".thread-head h2")).to_have_text("Тема на телефоне")
    page.locator(".composer textarea").fill("Сенсорное сообщение темы")
    page.locator(".composer button[type=submit]").tap()
    expect(page.locator(".message-feed").get_by_text("Сенсорное сообщение темы", exact=True)).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

    # The nested-topic Back control returns to the same usable list, not to a blank panel or the parent thread.
    page.get_by_role("button", name="Темы группы", exact=True).tap()
    expect(panel).to_be_visible()
    expect(page.locator(".thread")).to_be_hidden()
    assert set(panel.locator(".chat-list-title").all_text_contents()) == {
        "Проверка состава группы", "Первая тема на телефоне", "Вторая тема на телефоне", "Тема на телефоне"}
    group_topic_rows_geometry(page, panel, 650)
    row = panel.locator(".chat-list-row").filter(has=page.get_by_text("Тема на телефоне", exact=True))
    expect(row.locator(".chat-list-preview")).to_contain_text("Сенсорное сообщение темы")
    expect(row.locator(".unread")).to_have_count(0)  # own message never becomes unread

    panel.get_by_role("button", name="Изменить порядок тем группы", exact=True).tap()
    order = page.get_by_role("dialog", name="Порядок тем группы", exact=True)
    order.get_by_role("button", name="Опустить «Тема на телефоне»", exact=True).tap()
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/group-topic/order")) as ordered:
        order.get_by_role("button", name="Сохранить", exact=True).tap()
    assert ordered.value.status == 200, ordered.value.text()
    expect(order).to_have_count(0)
    expected = ["Проверка состава группы", "Вторая тема на телефоне", "Тема на телефоне", "Первая тема на телефоне"]
    expect(panel.locator(".chat-list-title")).to_have_text(expected)
    group_topic_rows_geometry(page, panel, 650)

    row.tap()
    expect(page.locator(".thread-head h2")).to_have_text("Тема на телефоне")
    page.reload()
    expect(page.locator(".thread-head h2")).to_have_text("Тема на телефоне")
    expect(page.locator(".message-feed").get_by_text("Сенсорное сообщение темы", exact=True)).to_be_visible()
    page.get_by_role("button", name="Темы группы", exact=True).tap()
    expect(panel).to_be_visible()
    expect(panel.locator(".chat-list-title")).to_have_text(expected)
    panel.locator(".chat-list-row").filter(has=page.get_by_text("Проверка состава группы", exact=True)).tap()
    expect(page.locator(".thread-head h2")).to_have_text("Проверка состава группы")
    expect(panel).to_be_hidden()
    page.get_by_role("button", name="Темы группы", exact=True).tap()
    expect(panel).to_be_visible()
    panel.get_by_role("button", name="Вернуться в группу", exact=True).tap()
    expect(page.locator(".thread-head h2")).to_have_text("Проверка состава группы")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    assert page.request.get(origin + "/api/thread?id=" + topic).status == 200
    print("GROUP_TOPICS_TOUCH_EXISTING_CREATE_SEND_BACK_ORDER_RELOAD_GEOMETRY_OK", flush=True)


def custom_stickers(page, origin):
    # An old token must remain readable even though the old palette entries are gone.
    topic = page.evaluate("decodeURIComponent(location.hash.slice('#topics/'.length).split('?')[0])")
    legacy = page.request.post(origin + "/api/message", data={
        "topic_id": topic, "token": str(uuid.uuid4()), "body": "[[sticker:hello]]", "mentions": []},
        headers={"Origin": origin, "Content-Type": "application/json"})
    assert legacy.status == 200, legacy.text()
    page.reload()
    messages = page.locator(".message.sticker-message")
    expect(messages).to_have_count(1)
    expect(messages.first.locator(".chat-sticker")).to_have_attribute("src", "/stickers/okta-hello.svg")

    page.get_by_role("button", name="Отправить стикер", exact=True).click()
    palette = page.locator("#message-stickers")
    popular = palette.get_by_role("group", name="Популярные стикеры")
    expect(popular.locator("button")).to_have_count(20)
    expect(popular.locator('img[src^="/stickers/okta-"]')).to_have_count(0)
    images = popular.locator("img")
    sources = images.evaluate_all("imgs => imgs.map(img => img.getAttribute('src'))")
    assert len(set(sources)) == 20 and all(re.fullmatch(r"/stickers/fluent-\d{2}-[a-z]+\.png", src) for src in sources)
    assert images.evaluate_all("""async imgs => {
      await Promise.all(imgs.map(img => img.decode()));
      return imgs.every(img => [160,256].includes(img.naturalWidth) && img.naturalWidth===img.naturalHeight);
    }""")
    columns = popular.evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length")
    assert columns == 4, columns

    original_size = page.viewport_size
    for width in sorted({original_size["width"], 280, 320, 393}):
        page.set_viewport_size({"width": width, "height": original_size["height"]})
        expect(palette).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), width
        box = popular.bounding_box()
        assert box and box["x"] >= -1 and box["x"] + box["width"] <= width + 1, (width, box)
    page.set_viewport_size(original_size)

    # Screenshot pixels prove real sticker motion, not just the presence of CSS keyframes.
    animated = images.first
    animated.scroll_into_view_if_needed()
    page.emulate_media(reduced_motion="no-preference")
    page.wait_for_function("document.querySelector('.sticker-choices img.sticker-art')?.currentSrc.endsWith('.webp')")
    frames = []
    for _ in range(5):
        page.wait_for_timeout(110)
        frames.append(animated.screenshot())
    assert len(set(frames)) > 1, "Built-in sticker did not animate"
    page.emulate_media(reduced_motion="reduce")
    page.wait_for_function("document.querySelector('.sticker-choices img.sticker-art')?.currentSrc.endsWith('.png')")
    page.wait_for_timeout(180)
    still = [animated.screenshot() for _ in range(2)]
    page.wait_for_timeout(180)
    still.append(animated.screenshot())
    assert len(set(still)) == 1, "Reduced-motion sticker kept moving"
    page.emulate_media(reduced_motion="no-preference")

    popular.get_by_role("button", name="Отправить стикер «Смеюсь»", exact=True).click()
    expect(palette).to_have_count(0)
    expect(messages).to_have_count(2)
    built_in = messages.last.locator(".chat-sticker")
    expect(built_in).to_have_attribute("src", "/stickers/fluent-01-laugh.png")
    assert built_in.evaluate("img => img.decode().then(() => img.naturalWidth===160 && img.currentSrc.endsWith('.webp'))")

    page.get_by_role("button", name="Отправить стикер", exact=True).click()
    palette.get_by_label("Изображение для своего стикера", exact=True).set_input_files({
        "name": "custom.png", "mimeType": "image/png", "buffer": screenshot((132, 22, 76), 24, 144)})
    preview = palette.get_by_alt_text("Предпросмотр нового стикера")
    preview.wait_for()
    assert preview.evaluate("img => img.decode().then(() => img.src.startsWith('blob:') && img.naturalWidth === 24)")
    palette.get_by_role("textbox", name="Название стикера").fill("Проверка палитры")
    committed = []
    def lose_upload(route):
        if route.request.method != "POST":
            route.continue_()
            return
        response = route.fetch()
        assert response.status == 200, response.text()
        committed.append(response.json())
        route.abort("failed")
    page.route("**/api/sticker", lose_upload)
    palette.get_by_role("button", name="Добавить в палитру", exact=True).click()
    expect(palette.get_by_role("alert")).to_contain_text("Нет связи с Okta-Desk")
    page.unroute("**/api/sticker", lose_upload)
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/sticker")) as retried:
        palette.get_by_role("button", name="Добавить в палитру", exact=True).click()
    assert retried.value.status == 200 and retried.value.json() == committed[0]
    send_custom = palette.get_by_role("button", name="Отправить свой стикер «Проверка палитры»", exact=True)
    expect(send_custom).to_be_visible()
    send_custom.scroll_into_view_if_needed()
    assert send_custom.evaluate("""el => {
      const box=el.getBoundingClientRect();
      return document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.closest('button')===el;
    }"""), "Custom sticker removal intercepted the send target"

    sent = []
    def lose_message(route):
        if route.request.method != "POST":
            route.continue_()
            return
        response = route.fetch()
        assert response.status == 200, response.text()
        sent.append(response.json())
        route.abort("failed")
    page.route("**/api/message?**", lose_message)
    send_custom.click()
    expect(page.locator(".composer").get_by_role("alert")).to_contain_text("Нет связи с Okta-Desk")
    page.unroute("**/api/message?**", lose_message)
    with page.expect_response(lambda r: r.request.method == "POST" and "/api/message?" in r.url) as retried_message:
        send_custom.click()
    assert retried_message.value.status == 200 and retried_message.value.json() == sent[0]
    expect(messages).to_have_count(3)
    custom_image = messages.last.locator(".chat-sticker")
    assert custom_image.evaluate("img => img.decode().then(() => img.naturalWidth === 24 && new URL(img.src).searchParams.has('message'))")

    assert custom_image.evaluate("""img => {
      const bubble=img.closest('.bubble'),picture=img.getBoundingClientRect(),box=bubble.getBoundingClientRect();
      return img.naturalHeight===144 && getComputedStyle(img).objectFit==='contain' &&
        getComputedStyle(bubble).backgroundColor==='rgba(0, 0, 0, 0)' &&
        picture.top>=box.top-1 && picture.bottom<=box.bottom+1 && picture.left>=box.left-1 && picture.right<=box.right+1;
    }""")

    # GIF bytes must survive both browser preparation and the server/storage round trip.
    animated_bytes = (Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "animated-sticker.gif").read_bytes()
    page.get_by_role("button", name="Отправить стикер", exact=True).click()
    palette.get_by_label("Изображение для своего стикера", exact=True).set_input_files({
        "name": "animated-sticker.gif", "mimeType": "image/gif", "buffer": animated_bytes})
    preview = palette.get_by_alt_text("Предпросмотр нового стикера")
    preview.wait_for()
    assert preview.evaluate("img => img.decode().then(() => img.src.startsWith('blob:') && img.naturalWidth === 28)")
    preview_bytes = preview.evaluate("""async img => {
      const response=await fetch(img.src);return Array.from(new Uint8Array(await response.arrayBuffer()));
    }""")
    assert bytes(preview_bytes) == animated_bytes
    palette.get_by_role("textbox", name="Название стикера").fill("Движущийся стикер")
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/sticker")) as uploaded_gif:
        palette.get_by_role("button", name="Добавить в палитру", exact=True).click()
    assert uploaded_gif.value.status == 200, uploaded_gif.value.text()
    palette.get_by_role("button", name="Отправить свой стикер «Движущийся стикер»", exact=True).click()
    expect(messages).to_have_count(4)
    gif = messages.last.locator(".chat-sticker")
    gif.wait_for()
    assert gif.evaluate("img => img.decode().then(() => img.naturalWidth === 28 && new URL(img.src).searchParams.has('message'))")
    downloaded = page.request.get(origin + gif.get_attribute("src"))
    assert downloaded.status == 200 and downloaded.headers.get("content-type") == "image/gif"
    assert downloaded.body() == animated_bytes
    gif_frames = []
    for _ in range(6):
        page.wait_for_timeout(100)
        gif_frames.append(gif.screenshot())
    assert len(set(gif_frames)) > 1, "Uploaded GIF was flattened to one frame"

    page.get_by_role("button", name="Отправить стикер", exact=True).click()
    for label in ["Проверка палитры", "Движущийся стикер"]:
        palette.get_by_role("button", name=f"Удалить стикер «{label}» из палитры", exact=True).click()
        expect(palette.get_by_role("button", name=f"Отправить свой стикер «{label}»", exact=True)).to_have_count(0)
    expect(palette.get_by_role("group", name="Мои стикеры").locator(".custom-sticker-item")).to_have_count(0)
    page.reload()
    expect(messages).to_have_count(4)
    expect(messages.nth(0).locator(".chat-sticker")).to_have_attribute("src", "/stickers/okta-hello.svg")
    expect(messages.nth(1).locator(".chat-sticker")).to_have_attribute("src", "/stickers/fluent-01-laugh.png")
    assert messages.nth(2).locator(".chat-sticker").evaluate("img => img.decode().then(() => img.naturalWidth === 24)")
    restored_gif = messages.nth(3).locator(".chat-sticker")
    assert restored_gif.evaluate("img => img.decode().then(() => img.naturalWidth === 28)")
    downloaded = page.request.get(origin + restored_gif.get_attribute("src"))
    assert downloaded.status == 200 and downloaded.body() == animated_bytes
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    print("CUSTOM_AND_ANIMATED_STICKERS_OK", flush=True)


def forward_group_message(page, origin):
    page.goto(origin + "/#topics/dept%3Abrew%3Akitchen")
    text = "Проверка пересылки из кухни"
    page.locator(".composer textarea").fill(text)
    page.locator(".composer button[type=submit]").click()
    message = page.locator(".message").filter(has_text=text)
    message.get_by_role("button", name="Действия с сообщением").click()
    page.get_by_role("button", name="Переслать", exact=True).click()
    dialog = page.get_by_role("dialog", name="Переслать сообщение")
    expect(dialog.get_by_role("button", name="Переслать", exact=True)).to_be_disabled()
    search = dialog.get_by_role("searchbox", name="Найти группу или тему", exact=True)
    target = dialog.get_by_role("button", name="Передача смены · Домодедово", exact=True)
    writes = []
    page.on("request", lambda request: writes.append(request.post_data_json) if "/api/chat/forward?" in request.url else None)
    search.fill("домодедово передача")
    target.click()
    expect(target).to_have_attribute("aria-pressed", "true")
    target.click()
    expect(target).to_have_attribute("aria-pressed", "false")
    expect(dialog.get_by_role("button", name="Переслать", exact=True)).to_be_disabled()
    target.click()
    search.press("Enter")
    search.fill("несуществующая тема")
    expect(target).to_have_count(0)
    expect(dialog.get_by_role("button", name="Переслать", exact=True)).to_be_disabled()
    search.fill("передача")
    target.click()
    assert not writes
    expect(dialog.get_by_text("Участники выбранной группы увидят копию сообщения и его вложений.")).to_be_visible()
    dialog.get_by_role("button", name="Переслать", exact=True).click()
    page.wait_for_url(re.compile(r".*#topics/handover.*region=domodedovo.*message="))
    expect(message.get_by_text("Пересланное сообщение", exact=True)).to_be_visible()
    page.reload()
    expect(message).to_have_count(1)
    assert len(writes) == 1 and writes[0]["topic_id"] == "handover"
    expect(message.get_by_text("Пересланное сообщение", exact=True)).to_be_visible()


def header_expenses_and_notifications(page, origin):
    page.goto(origin + "/#support")
    page.get_by_role("button", name="Новое обращение").click()
    form = page.get_by_role("dialog", name="Сообщить о проблеме")
    subject = "Тест перехода из уведомлений " + uuid.uuid4().hex[:8]
    form.locator("textarea").fill(subject)
    with page.expect_response(lambda res: res.request.method == "POST" and res.url.split("?")[0].endswith("/api/support")) as submitted:
        form.get_by_role("button", name="Отправить обращение", exact=True).click()
    assert submitted.value.ok, submitted.value.text()
    report_id = submitted.value.json()["id"]
    expect(form).to_have_count(0)
    header = page.get_by_role("banner")
    wallet = header.get_by_role("button", name="Открыть мои расходы")
    expect(header.get_by_role("button", name=re.compile("^Уведомления"))).to_have_count(1)
    wallet.click()
    expect(page.get_by_role("heading", name="Мои расходы", exact=True)).to_be_visible()
    expect(wallet).to_have_attribute("aria-current", "page")
    expense_input = page.get_by_label("Записать расход", exact=True)
    for text, category in [("Тюнинг", "Авто"), ("Ремонт двигателя", "Авто"),
                           ("Ремонт машины", "Авто"), ("Покер", "Казино"),
                           ("На покер", "Казино"), ("В покер", "Казино"),
                           ("Ремонт квартиры", "Дом"), ("Ремонт телефона", "Другое"),
                           ("Покерфейс", "Другое")]:
        expense_input.fill(text + " 250 ₽")
        expect(page.locator("#expense-preview")).to_contain_text(" · " + category)
    expense_input.fill("Тюнинг 250 ₽")
    page.get_by_role("button", name="Подробно", exact=True).click()
    editor = page.get_by_role("dialog", name="Новый расход", exact=True)
    category = editor.get_by_role("combobox", name=re.compile("^Категория,"))
    expect(category).to_have_accessible_name("Категория, Авто")
    category.click()
    page.get_by_role("option", name="Дом", exact=True).click()
    editor.get_by_label("На что потратили", exact=False).fill("На покер")
    expect(category).to_have_accessible_name("Категория, Дом")
    editor.get_by_role("button", name="Определить по описанию", exact=True).click()
    expect(editor.get_by_role("button", name="Определить по описанию", exact=True)).to_have_count(0)
    expect(category).to_have_accessible_name("Категория, Казино")
    editor.get_by_role("button", name="Закрыть", exact=True).click()
    expense_input.fill("")
    page.go_back()
    expect(page.get_by_role("heading", name="Очередь обращений")).to_be_visible()
    page.goto(origin + "/#settings")
    notices = header.get_by_role("button", name=re.compile("^Уведомления"))
    state = page.request.get(origin + "/api/state")
    assert state.ok, state.text()
    viewer = state.json()["viewer"]
    assert viewer["is_owner"] and viewer["staff_access"], viewer["role"]
    # Count the actual new queue across all pages, independently of the activity badge.
    new_reports, cursor = [], None
    while True:
        response = page.request.get(origin + "/api/support?status=new" + ("&before=" + str(cursor) if cursor else ""))
        assert response.ok, response.text()
        queue = response.json()
        assert all(item["status"] == "new" for item in queue["items"]), queue
        new_reports.extend(queue["items"])
        following = queue["before"]
        if following is None: break
        assert cursor is None or following < cursor, queue
        cursor = following
    count = len(new_reports)
    assert count > 0 and len({item["id"] for item in new_reports}) == count
    created = next(item for item in new_reports if item["id"] == report_id)
    assert created["description"] == subject and created["workspace"] == viewer["active_format"]
    activity = page.request.get(origin + "/api/activity?chat=all")
    assert activity.ok and "open_reports" not in activity.json(), activity.text()
    expect(notices).to_have_count(1)
    expect(notices).not_to_have_accessible_name(re.compile("обращени", re.I))
    notices.click()
    inbox = page.get_by_role("dialog", name="Уведомления", exact=True)
    expect(inbox).to_be_visible()
    expect(inbox.get_by_role("button", name=re.compile(r"^Обращения · "))).to_have_count(0)
    expect(inbox.locator(".push-setting")).to_have_count(0)
    inbox.get_by_role("button", name="Закрыть", exact=True).click()
    page.locator(".settings-list button.menu-choice", has_text="Уведомления").click()
    settings = page.get_by_role("dialog", name="Настройки уведомлений", exact=True)
    expect(settings.locator(".push-setting")).to_be_visible()
    expect(settings.locator(".mention-inbox")).to_have_count(0)
    settings.get_by_role("button", name="Закрыть", exact=True).click()
    # Chromium can report ERR_ABORTED to DevTools even after the UI parsed
    # the complete queue. Inspect a clone of the actual same-document fetch
    # in the renderer. No synthetic response or second request.
    page.evaluate("""id => {
        const original = window.fetch;
        window.fetch = async function(input, init) {
            const result = original.call(this, input, init);
            if ((init?.method || input.method || 'GET') === 'GET' &&
                new URL(input.url || input, location.href).href === location.origin + '/api/support') {
                window.fetch = original;
                window.queueRead = result.then(response => response.clone().json())
                    .then(body => body.items.some(item => item.id === id), () => false);
            }
            return result;
        };
    }""", report_id)
    with page.expect_response(lambda res: res.request.method == "GET" and res.url == origin + "/api/support") as opened:
        page.goto(origin + "/#support")
    assert opened.value.ok, opened.value.status
    assert page.evaluate("() => window.queueRead") is True
    page.evaluate("() => { delete window.queueRead; }")
    expect(page).to_have_url(origin + "/#support")
    expect(page.get_by_role("heading", name="Очередь обращений", exact=True)).to_be_visible()
    record = page.locator("button.desk-record").filter(has_text=subject)
    expect(record).to_have_count(1)
    expect(record.locator(".desk-status")).to_have_text("Новое")
    record.click()
    detail = page.get_by_role("dialog", name="Обращение №" + str(created["seq"]), exact=True)
    expect(detail.get_by_role("combobox", name=re.compile("^Статус,"))).to_be_visible()
    expect(detail.get_by_label("Ответ сотруднику", exact=True)).to_be_visible()
    detail.get_by_role("button", name="Закрыть", exact=True).click()
    page.goto(origin + "/#settings")
    page.get_by_role("button", name=re.compile("^Звук и напоминания")).click()
    expect(page.get_by_role("dialog", name="Настройки сигнала")).to_be_visible()


def choose_application_value(page, card, label, option):
    card.get_by_role("combobox", name=re.compile("^" + label)).click()
    page.get_by_role("option", name=option, exact=True).click()


def application_correction(page, origin):
    application = {
        "email": "browser-correction@desk.test", "password": "лимонады",
        "phone": "+79990000000", "full_name": "Петрова Анна Сергеевна", "birth_date": "1996-02-29",
        "gender": "female", "role": "barista", "format": "brew", "workplace": "kirova",
        "note": "Синтетическая заявка для проверки интерфейса"
    }
    response = page.request.post(origin + "/api/auth/apply", data=application,
                                 headers={"Origin": origin, "Content-Type": "application/json"})
    assert response.status == 200, response.text()
    page.goto(origin + "/#team/applications")
    card = page.locator(".approval-row").filter(has_text="Петрова Анна Сергеевна")
    card.wait_for()
    choose_application_value(page, card, "Рабочий доступ", "Окта-Фест")
    choose_application_value(page, card, "Назначить должность", "Повар · Штатная")
    save = card.get_by_role("button", name="Сохранить исправление", exact=True)
    committed, attempts = [], []

    def observe_edit(request):
        if request.method == "POST" and request.url.endswith("/api/staff/application-edit"):
            attempts.append(request.post_data_json)

    def lose_response(route):
        response = route.fetch()
        assert response.status == 200, response.text()
        committed.append(response.json())
        route.abort("failed")

    page.on("request", observe_edit)
    page.route("**/api/staff/application-edit", lose_response)
    save.click()
    expect(page.locator(".approval-list").get_by_role("alert")).to_have_text(
        "Связь прервалась. Сохранение не подтверждено. Проверьте результат перед повтором.")
    expect(card.get_by_role("combobox", name="Рабочий доступ, Окта-Фест", exact=True)).to_be_enabled()
    expect(card.get_by_role("combobox", name="Назначить должность, Повар · Штатная", exact=True)).to_be_enabled()
    expect(save).to_be_enabled()
    assert len(attempts) == len(committed) == 1
    assert attempts[0]["id"] == committed[0]["id"] and attempts[0]["revision"] != committed[0]["revision"]
    assert attempts[0]["format"] == "fest" and attempts[0]["role"] == "cook"
    page.unroute("**/api/staff/application-edit", lose_response)
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/staff/application-edit")) as retried:
        save.click()
    assert retried.value.status == 200 and retried.value.json() == committed[0]
    expect(page.get_by_role("status").filter(has_text="Исправление сохранено")).to_be_visible()
    expect(card.get_by_role("button", name="Сохранить исправление", exact=True)).to_have_count(0)
    expect(card.get_by_role("button", name="Отклонить", exact=True)).to_be_visible()
    expect(card.get_by_role("button", name="Одобрить", exact=True)).to_be_visible()
    current = page.evaluate("""async () => {
      const r=await fetch('/api/staff/applications');const data=await r.json();
      return data.applications.find(p=>p.full_name==='Петрова Анна Сергеевна');
    }""")
    page.remove_listener("request", observe_edit)
    assert len(attempts) == 2 and attempts[1] == attempts[0]
    assert current["id"] == committed[0]["id"] and current["revision"] == committed[0]["revision"]
    assert current["status"] == "pending" and current["home_format"] == "fest" and current["role"] == "cook", current
    changed = page.request.post(origin + "/api/staff/application-edit", data={
        "id": current["id"], "revision": current["revision"], "format": "brew", "role": "barista"},
        headers={"Origin": origin, "Content-Type": "application/json"})
    assert changed.status == 200, changed.text()
    choose_application_value(page, card, "Рабочий доступ", "Оба формата")
    card.get_by_role("button", name="Сохранить исправление", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("Заявка уже изменилась")
    stored = page.evaluate("""async () => {
      const r=await fetch('/api/staff/applications');const data=await r.json();
      return data.applications.filter(p=>p.full_name==='Петрова Анна Сергеевна');
    }""")
    assert len(stored) == 1 and stored[0]["status"] == "pending", stored
    assert stored[0]["home_format"] == "brew" and stored[0]["role"] == "barista", stored
    print("APPLICATION_CORRECTION_RETRY_STALE_OK", flush=True)


def local_staff_account(browser, owner_page, origin, email, name, fmt="brew"):
    context = browser.new_context(viewport={"width": 1000, "height": 760})
    page = context.new_page()
    application = {"email": email, "password": "лимонады", "phone": "+79990000000", "full_name": name,
                   "birth_date": "1996-02-29", "gender": "female", "role": "barista",
                   "format": fmt, "workplace": "Тестовая точка Окта-Фест" if fmt == "fest" else "kirova",
                   "note": "Синтетический аккаунт"}
    response = owner_page.request.post(origin + "/api/auth/apply", data=application,
                                       headers={"Origin": origin, "Content-Type": "application/json"})
    assert response.status == 200, response.text()
    response = page.request.post(origin + "/api/auth/login", data={"email": email, "password": "лимонады"},
                                 headers={"Origin": origin, "Content-Type": "application/json"})
    assert response.status == 200, response.text()
    state = page.request.get(origin + "/api/state")
    viewer = state.json()["viewer"]
    assert state.status == 200 and not viewer["staff_access"], viewer
    page.goto(origin)
    expect(page.get_by_role("heading", name="Заявка у владельца", exact=True)).to_be_visible()
    expect(page.get_by_label("Выбрать фотографию профиля", exact=True)).to_have_count(0)
    approved = owner_page.request.post(origin + "/api/staff/email-decision", data={
        "id": viewer["id"], "status": "approved", "role": "barista", "format": fmt},
        headers={"Origin": origin, "Content-Type": "application/json"})
    assert approved.status == 200, approved.text()
    page.reload()
    expect(page.get_by_role("heading", name="Заявка у владельца", exact=True)).to_have_count(0)
    return context, page, viewer["id"]


def shared_expenses_live_refresh(browser, origin):
    """Support 85: invitations and both ledger directions refresh without reloading either page."""
    origin = origin.replace("127.0.0.1", "localhost")
    owner_context = browser.new_context(viewport={"width": 1100, "height": 800})
    owner = owner_context.new_page()
    member_context = None
    try:
        owner.goto(origin)
        owner.locator(".page-overview .board-grid").wait_for()
        member_context, member, _ = local_staff_account(
            browser, owner, origin, "expense85-peer@desk.test", "Синтетическая Ирина", fmt="fest")
        assert member.request.get(origin + "/api/state").json()["viewer"]["active_format"] == "fest"
        assert owner.request.get(origin + "/api/state").json()["viewer"]["active_format"] == "brew"

        member.goto(origin + "/#expenses")
        member.locator(".expense-wallets").wait_for()
        member.locator("#expense-message").fill("Незавершённый синтетический черновик")
        member.route("**/api/expenses", lambda route: route.abort("failed"))
        member.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(member.locator(".expenses-page").get_by_role("alert")).to_contain_text("Нет связи с Okta-Desk")
        expect(member.locator(".expense-wallets")).to_be_visible()
        expect(member.locator("#expense-message")).to_have_value("Незавершённый синтетический черновик")
        member.unroute("**/api/expenses")
        member.locator("#expense-message").fill("")
        owner.goto(origin + "/#expenses")
        owner.locator(".expense-wallets").wait_for()
        owner.get_by_role("button", name="Мой общий счёт", exact=True).click()
        owner.get_by_role("button", name="Участники", exact=True).click()
        dialog = owner.get_by_role("dialog", name="Участники общих расходов")
        dialog.get_by_label("Найти сотрудника").fill("Ирина")
        found = dialog.locator(".expense-search-results button").filter(has_text="Ирина")
        found.wait_for()
        found.click()
        dialog.get_by_role("button", name="Отправить приглашение", exact=True).click()
        dialog.get_by_text("Приглашение отправлено", exact=True).wait_for()
        dialog.get_by_role("button", name="Закрыть", exact=True).click()

        # Neither page is reloaded or hidden: the wallet index must poll just like the ledger.
        invitation = member.locator(".expense-invite")
        expect(invitation).to_be_visible(timeout=40000)
        invitation.get_by_role("button", name="Принять", exact=True).click()
        expect(member.locator(".expense-invite")).to_have_count(0)
        expect(member.locator('.expense-wallets button[aria-pressed="true"]')).to_contain_text("Общий · владелец")

        owner.locator("#expense-message").fill("Синтетический кофе 123 ₽")
        owner.get_by_role("button", name="Отправить расход", exact=True).click()
        expect(owner.locator(".expense-entries li").filter(has_text="Синтетический кофе")).to_have_count(1)
        expect(member.locator(".expense-entries li").filter(has_text="Синтетический кофе")).to_have_count(1, timeout=40000)

        member.locator("#expense-message").fill("Синтетические продукты 45 ₽")
        member.get_by_role("button", name="Отправить расход", exact=True).click()
        expect(member.locator(".expense-entries li").filter(has_text="Синтетические продукты")).to_have_count(1)
        expect(owner.locator(".expense-entries li").filter(has_text="Синтетические продукты")).to_have_count(1, timeout=40000)
        print("Shared expenses: failed refresh preserves draft; live invitation and both ledger directions refresh across brew/fest", flush=True)
    finally:
        if member_context is not None:
            member_context.close()
        owner_context.close()


def shared_expenses_wallet_restore(browser, origin):
    """Support 85: one invited ledger survives reload and a cold sign-in."""
    origin = origin.replace("127.0.0.1", "localhost")
    owner_context = browser.new_context(viewport={"width": 1100, "height": 800})
    owner = owner_context.new_page()
    member_context = cold_context = None

    def add_expense(page, text):
        with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/expenses")) as sent:
            page.locator("#expense-message").fill(text)
            page.get_by_role("button", name="Отправить расход", exact=True).click()
        assert sent.value.status == 200, sent.value.text()
        return sent.value.request.post_data_json["wallet"]

    try:
        owner.goto(origin)
        owner.locator(".page-overview .board-grid").wait_for()
        member_context, member, member_id = local_staff_account(
            browser, owner, origin, "expense85-restore@desk.test", "Синтетическая Вероника", fmt="fest")
        owner.goto(origin + "/#expenses")
        owner.locator(".expense-wallets").wait_for()
        owner.get_by_role("button", name="Мой общий счёт", exact=True).click()
        owner.get_by_role("button", name="Участники", exact=True).click()
        dialog = owner.get_by_role("dialog", name="Участники общих расходов")
        dialog.get_by_label("Найти сотрудника").fill("Вероника")
        found = dialog.locator(".expense-search-results button").filter(has_text="Вероника")
        found.wait_for()
        found.click()
        dialog.get_by_role("button", name="Отправить приглашение", exact=True).click()
        dialog.get_by_text("Приглашение отправлено", exact=True).wait_for()
        dialog.get_by_role("button", name="Закрыть", exact=True).click()

        member.goto(origin + "/#expenses")
        invitation = member.locator(".expense-invite")
        expect(invitation).to_be_visible()
        invitation.get_by_role("button", name="Принять", exact=True).click()
        expect(invitation).to_have_count(0)
        selected = member.locator('.expense-wallets button[aria-pressed="true"]')
        expect(selected).to_contain_text("Общий · владелец")

        owner_wallets = owner.request.get(origin + "/api/expenses").json()["wallets"]
        member_wallets = member.request.get(origin + "/api/expenses").json()["wallets"]
        owner_shared = next(w["id"] for w in owner_wallets if w["scope"] == "shared" and w["can_manage"])
        member_own = next(w["id"] for w in member_wallets if w["scope"] == "shared" and w["can_manage"])
        member_invited = next(w["id"] for w in member_wallets if w["scope"] == "shared" and not w["can_manage"])
        assert member_invited == owner_shared and member_own != owner_shared

        member.reload()
        expect(member.locator('.expense-wallets button[aria-pressed="true"]')).to_contain_text("Общий · владелец")
        assert add_expense(member, "Запись после перезагрузки 51 ₽") == owner_shared
        expect(member.locator(".expense-entries li").filter(has_text="Запись после перезагрузки")).to_have_count(1)

        owner.reload()
        expect(owner.locator('.expense-wallets button[aria-pressed="true"]')).to_have_text("Мой общий счёт")
        expect(owner.locator(".expense-entries li").filter(has_text="Запись после перезагрузки")).to_have_count(1)
        assert add_expense(owner, "Запись владельца 52 ₽") == owner_shared
        member.reload()
        expect(member.locator('.expense-wallets button[aria-pressed="true"]')).to_contain_text("Общий · владелец")
        expect(member.locator(".expense-entries li").filter(has_text="Запись владельца")).to_have_count(1)

        # A manual choice wins over the background index request and survives another reload.
        expect(member.get_by_role("button", name="Мой общий счёт", exact=True)).to_have_count(0)
        member.get_by_role("button", name="Личные расходы", exact=True).click()
        member.get_by_role("button", name="Пригласить коллегу", exact=True).click()
        member.get_by_role("dialog", name="Участники общих расходов").get_by_role("button", name="Закрыть", exact=True).click()
        with member.expect_response(lambda r: r.request.method == "GET" and r.url.endswith("/api/expenses")):
            member.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(member.locator('.expense-wallets button[aria-pressed="true"]')).to_have_text("Мой общий счёт")
        member.reload()
        expect(member.locator('.expense-wallets button[aria-pressed="true"]')).to_have_text("Мой общий счёт")

        # A revoked/stale stored id never hides the only accepted invitation.
        member.evaluate("""id => localStorage.setItem('okta-expense-wallet/' + id, 'shared:removed')""", member_id)
        member.reload()
        expect(member.locator('.expense-wallets button[aria-pressed="true"]')).to_contain_text("Общий · владелец")

        # A fresh browser has no saved choice. Expense storage is also blocked here:
        # the single accepted shared wallet must still be selected without a crash.
        cold_context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        cold_context.add_init_script("""
          const read = Storage.prototype.getItem, write = Storage.prototype.setItem;
          Storage.prototype.getItem = function(key) {
            if (String(key).startsWith('okta-expense-wallet/')) throw new DOMException('Blocked', 'SecurityError');
            return read.call(this, key);
          };
          Storage.prototype.setItem = function(key, value) {
            if (String(key).startsWith('okta-expense-wallet/')) throw new DOMException('Blocked', 'SecurityError');
            return write.call(this, key, value);
          };
        """)
        cold = cold_context.new_page()
        login = cold.request.post(origin + "/api/auth/login", data={
            "email": "expense85-restore@desk.test", "password": "лимонады"},
            headers={"Origin": origin, "Content-Type": "application/json"})
        assert login.status == 200, login.text()
        cold.goto(origin + "/#expenses")
        expect(cold.locator('.expense-wallets button[aria-pressed="true"]')).to_contain_text("Общий · владелец")
        expect(cold.get_by_role("button", name="Мой общий счёт", exact=True)).to_have_count(0)
        expect(cold.get_by_text("Мои счета", exact=True)).to_be_visible()
        expect(cold.get_by_text("По приглашению", exact=True)).to_be_visible()
        assert cold.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert add_expense(cold, "Запись нового входа 53 ₽") == owner_shared
        owner.reload()
        expect(owner.locator(".expense-entries li").filter(has_text="Запись нового входа")).to_have_count(1)
        print("Shared expenses: invited wallet survives reload and cold sign-in; manual, stale and blocked storage cases passed", flush=True)
    finally:
        if cold_context is not None:
            cold_context.close()
        if member_context is not None:
            member_context.close()
        owner_context.close()


def group_removal_accounts(browser, owner, origin):
    # Chromium accepts the production Secure session cookie on this trustworthy local name.
    origin = origin.replace("127.0.0.1", "localhost")
    member_context, member, member_id = local_staff_account(
        browser, owner, origin, "group-member@desk.test", "Тестова Марина Сергеевна")
    outsider_context, outsider, outsider_id = local_staff_account(
        browser, owner, origin, "group-outsider@desk.test", "Сидорова Ольга Сергеевна")
    try:
        owner.goto(origin + "/#topics")
        owner.get_by_role("button", name="Личные", exact=True).click()
        actions = owner.get_by_role("button", name="Действия чата", exact=True)
        if actions.is_visible():
            actions.click()
        owner.get_by_role("button", name="Новая группа", exact=True).click()
        form = owner.get_by_role("dialog", name="Новая группа", exact=True)
        form.get_by_label("Название группы", exact=True).fill("Проверка удаления группы")
        form.get_by_role("checkbox", name=re.compile("Марина Тестова")).check()
        with owner.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/direct/group")) as created:
            form.get_by_role("button", name=re.compile("Создать группу")).click()
        assert created.value.status == 200, created.value.text()
        room = created.value.json()["id"]
        owner.locator(".composer textarea").fill("Первое сообщение группы")
        owner.locator(".composer button[type=submit]").click()
        expect(owner.locator(".message-feed").get_by_text("Первое сообщение группы", exact=True)).to_be_visible()

        member.goto(origin + "/#topics/" + room)
        expect(member.locator(".thread-head h2")).to_have_text("Проверка удаления группы")
        member.get_by_role("button", name="Параметры чата", exact=True).click()
        details = member.get_by_role("dialog", name="Проверка удаления группы", exact=True)
        expect(details.get_by_role("button", name="Удалить группу для всех", exact=True)).to_have_count(0)
        expect(details.get_by_role("form", name="Фотография группы", exact=True)).to_have_count(0)
        expect(details.get_by_role("button", name=re.compile("^(Добавить|Изменить) фото группы$"))).to_have_count(0)
        details.get_by_role("button", name="Закрыть", exact=True).click()
        member.locator(".composer textarea").fill("Ответ участника")
        member.locator(".composer button[type=submit]").click()
        expect(member.locator(".message-feed").get_by_text("Ответ участника", exact=True)).to_be_visible()

        # Nested topics are real rooms: another member can follow the deep link and write.
        topics = owner.locator(".group-topic-list")
        expect(topics).to_be_visible()
        topics.get_by_role("button", name="Добавить тему в группу", exact=True).click()
        nested_form = owner.get_by_role("dialog", name="Новая тема группы", exact=True)
        group_topic_form_geometry(owner, nested_form)
        nested_form.get_by_label("Название темы", exact=True).fill("Планы смены")
        nested_form.get_by_label("Эмодзи темы", exact=True).fill("📋")
        with owner.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/group-topic")) as nested_created:
            nested_form.get_by_role("button", name="Добавить тему", exact=True).click()
        assert nested_created.value.status == 200, nested_created.value.text()
        nested = nested_created.value.json()["id"]
        expect(owner.locator(".thread-head h2")).to_have_text("Планы смены")
        member.goto(origin + "/#topics/" + nested)
        expect(member.locator(".thread-head h2")).to_have_text("Планы смены")
        member.locator(".composer textarea").fill("Сообщение во вложенной теме")
        member.locator(".composer button[type=submit]").click()
        expect(member.locator(".message-feed").get_by_text("Сообщение во вложенной теме", exact=True)).to_be_visible()
        expect(owner.locator(".message-feed").get_by_text("Сообщение во вложенной теме", exact=True)).to_be_visible(timeout=10000)

        topics.get_by_role("button", name="Добавить тему в группу", exact=True).click()
        nested_form = owner.get_by_role("dialog", name="Новая тема группы", exact=True)
        nested_form.get_by_label("Название темы", exact=True).fill("Вопросы по группе")
        with owner.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/group-topic")) as second_created:
            nested_form.get_by_role("button", name="Добавить тему", exact=True).click()
        assert second_created.value.status == 200, second_created.value.text()
        expect(nested_form).to_have_count(0, timeout=15000)
        second = second_created.value.json()["id"]
        topics.get_by_role("button", name="Изменить порядок тем группы", exact=True).click()
        order = owner.get_by_role("dialog", name="Порядок тем группы", exact=True)
        # A newly created topic is first until the creator saves an explicit order.
        order.get_by_role("button", name="Поднять «Планы смены»", exact=True).click()
        with owner.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/group-topic/order")) as ordered:
            order.get_by_role("button", name="Сохранить", exact=True).click()
        assert ordered.value.status == 200, ordered.value.text()
        expect(order).to_have_count(0)
        expect(topics.locator(".chat-list-title")).to_have_text(["Проверка удаления группы", "Планы смены", "Вопросы по группе"])

        owner.goto(origin+"/#topics?view=direct")
        for topic_id in [room, nested, second]:
            history=owner.request.get(origin+"/api/thread",params={"id":topic_id}).json()["messages"]
            if history:
                seen=owner.request.post(origin+"/api/read", data={"topic_id":topic_id,"seq":history[-1]["seq"]},headers={"Origin":origin})
                assert seen.status == 200, seen.text()
        for topic_id in [nested, second]:
            response = member.request.post(origin+"/api/message", data={"topic_id":topic_id,"token":str(uuid.uuid4()),"body":"Проверка отметки темы"},headers={"Origin":origin})
            assert response.status == 200, response.text()
        owner.reload()
        group_row=owner.locator(".chat-list-row").filter(has=owner.get_by_text("Проверка удаления группы", exact=True))
        expect(group_row.locator(".group-unread-dot")).to_be_visible()
        expect(group_row.locator(".unread")).to_have_text("2")
        group_row.click()
        first_row=topics.get_by_role("button",name=re.compile("Планы смены"))
        second_row=topics.get_by_role("button",name=re.compile("Вопросы по группе"))
        expect(first_row.locator(".group-unread-dot")).to_be_visible()
        expect(second_row.locator(".group-unread-dot")).to_be_visible()
        first_row.click()
        expect(first_row.locator(".unread")).to_have_count(0,timeout=12000)
        expect(second_row.locator(".unread")).to_have_text("1")
        topics.get_by_role("button", name=re.compile("Вопросы по группе")).click()
        owner.locator(".thread-topic-title").click()
        menu = owner.get_by_role("dialog", name="Вопросы по группе", exact=True)
        with owner.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/group-topic/pin")) as pinned:
            menu.get_by_role("button", name="Закрепить в группе", exact=True).click()
        expected_pin = {"id": second, "pinned": True}
        assert pinned.value.request.post_data_json == expected_pin
        assert pinned.value.status == 200, pinned.value.text()
        assert pinned.value.json() == expected_pin
        expect(menu).to_have_count(0)
        expect(topics.locator(".chat-list-title")).to_have_text(["Проверка удаления группы", "Вопросы по группе", "Планы смены"])

        # A member who did not create this topic cannot globally pin or delete it.
        member.goto(origin + "/#topics/" + nested)
        member.locator(".thread-topic-title").click()
        member_menu = member.get_by_role("dialog", name="Планы смены", exact=True)
        expect(member_menu.get_by_role("button", name="Закрепить у меня", exact=True)).to_be_visible()
        expect(member_menu.get_by_role("button", name="Закрепить в группе", exact=True)).to_have_count(0)
        expect(member_menu.get_by_role("button", name="Удалить тему для всех", exact=True)).to_have_count(0)
        member_menu.get_by_role("button", name="Закрыть", exact=True).click()
        assert outsider.request.get(origin + "/api/thread?id=" + nested).status == 404
        assert outsider.request.get(origin + "/api/thread?id=" + second).status == 404

        # The author deletes their own nested topic through the actual confirmation UI.
        member.locator(".group-topic-list").get_by_role("button", name="Добавить тему в группу", exact=True).click()
        temporary_form = member.get_by_role("dialog", name="Новая тема группы", exact=True)
        temporary_form.get_by_label("Название темы", exact=True).fill("Временная тема")
        with member.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/group-topic")) as temporary_created:
            temporary_form.get_by_role("button", name="Добавить тему", exact=True).click()
        assert temporary_created.value.status == 200, temporary_created.value.text()
        temporary = temporary_created.value.json()["id"]
        member.locator(".thread-topic-title").click()
        member.get_by_role("dialog", name="Временная тема", exact=True).get_by_role("button", name="Удалить тему для всех", exact=True).click()
        removal = member.get_by_role("dialog", name="Удалить тему для всех?", exact=True)
        removal.get_by_role("button", name="Удалить тему и историю", exact=True).click()
        expect(removal).to_have_count(0)
        expect(member.locator(".thread-head h2")).to_have_text("Проверка удаления группы")
        assert member.request.get(origin + "/api/thread?id=" + temporary).status == 404
        owner.goto(origin + "/#topics/" + room)
        expect(owner.locator(".thread-head h2")).to_have_text("Проверка удаления группы")
        print("GROUP_TOPICS_DESKTOP_ACCESS_ORDER_PIN_DELETE_OK", flush=True)

        outsider.goto(origin + "/#topics/" + room)
        expect(outsider.locator(".thread-head h2").filter(has_text="Проверка удаления группы")).to_have_count(0)
        denied = outsider.request.get(origin + "/api/topic/removal?id=" + room)
        assert denied.status == 403, denied.text()
        assert member.request.get(origin + "/api/topic/removal?id=" + room).status == 403

        owner.get_by_role("button", name="Параметры чата", exact=True).click()
        details = owner.get_by_role("dialog", name="Проверка удаления группы", exact=True)
        details.get_by_role("button", name=re.compile("^(Добавить|Изменить) фото группы$"), exact=False).click()
        avatar = details.get_by_role("form", name="Фотография группы", exact=True)
        avatar.get_by_label("Выбрать фотографию группы", exact=True).set_input_files({
            "name": "group.png", "mimeType": "image/png", "buffer": screenshot((76, 132, 22))})
        avatar.locator(".avatar-editor-preview img").wait_for()
        with owner.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/avatar")) as saved:
            avatar.get_by_role("button", name="Сохранить фотографию", exact=True).click()
        assert saved.value.status == 200, saved.value.text()
        expect(owner.locator(".thread-head > .avatar img")).to_be_visible()

        owner.get_by_role("button", name="Параметры чата", exact=True).click()
        details.get_by_role("button", name="Удалить группу для всех", exact=True).click()
        removal = owner.get_by_role("dialog", name="Удалить личную группу?", exact=True)
        expect(removal).to_contain_text("Сообщений для удаления — 5")
        expect(removal).to_contain_text("вложенные темы: 2")
        member.locator(".composer textarea").fill("Сообщение после открытия удаления")
        member.locator(".composer button[type=submit]").click()
        removal.get_by_role("button", name="Удалить группу и историю", exact=True).click()
        expect(removal).to_contain_text("Сообщений для удаления — 6")
        expect(owner.locator(".thread-head > .avatar img")).to_be_visible()
        removal.get_by_role("button", name="Удалить группу и историю", exact=True).click()
        expect(removal).to_have_count(0)
        expect(owner.locator(".room-results").get_by_text("Проверка удаления группы", exact=True)).to_have_count(0)
        avatar_response = owner.request.get(origin + "/api/avatar/group?id=" + room)
        assert avatar_response.status == 404, avatar_response.text()

        member.reload()
        expect(member.locator(".room-results").get_by_text("Проверка удаления группы", exact=True)).to_have_count(0)
        assert member.request.get(origin + "/api/thread?id=" + room).status == 404
        assert member.request.get(origin + "/api/thread?id=" + nested).status == 404
        assert member.request.get(origin + "/api/thread?id=" + second).status == 404
        assert outsider.request.get(origin + "/api/thread?id=" + room).status == 404
        print("GROUP_CREATOR_MEMBER_OUTSIDER_REMOVAL_OK", flush=True)
    finally:
        member_context.close()
        outsider_context.close()


def badge_room_id():
    participants = json.dumps(["brew", "chat-alpha", "preview-manager"], separators=(",", ":"))
    return "dm:" + hashlib.sha256(participants.encode()).hexdigest()


_push_fixture = None

def prepare_badging(database_path, count=1):
    global _push_fixture
    room = badge_room_id()
    now = int(time.time() * 1000)
    with sqlite3.connect(database_path) as db:
        db.execute("""INSERT INTO topics(id,workspace,kind,region,peer_a,peer_b,title,description,area,created_at)
                      VALUES(?,'brew','direct','global','chat-alpha','preview-manager','Личная переписка','','all',?)""", (room, now))
        for index in range(count):
            token = "badge-browser" if index == 0 else f"badge-browser-{index}"
            cursor = db.execute("""INSERT INTO messages(token,topic_id,author,body,created_at)
                                   VALUES(?,?,'chat-alpha','Проверка значка личного сообщения',?)""", (token, room, now))
            db.execute("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(?,'preview-manager','message')", (cursor.lastrowid,))
        if count == 2:
            _push_fixture = json.loads(subprocess.check_output([
                "node", "--input-type=module", "-e",
                "import {fixtureSubscription,fixtureDevice} from './scripts/push-preview-fixture.mjs';console.log(JSON.stringify({subscription:fixtureSubscription,device:fixtureDevice}));"
            ], cwd=Path(__file__).resolve().parents[1], text=True))
            device = _push_fixture["device"]
            db.execute("INSERT INTO mention_push_devices(endpoint,p256dh,auth,member_id) VALUES(?,?,?,?)",
                       (device["endpoint"],device["p256dh"],device["auth"],device["member_id"]))
            db.execute("INSERT OR IGNORE INTO settings(id) VALUES('push-preview/'||hex('preview-manager'))")
            row = db.execute("SELECT m.name, msg.body FROM messages msg JOIN members m ON m.id=msg.author WHERE msg.token='badge-browser'").fetchone()
            assert row == ('Коллега Альфа', 'Проверка значка личного сообщения'), row
        db.commit()


def late_chat_push(page, origin, system_tray=None):
    context = page.context
    context.grant_permissions(["notifications"], origin=origin)
    page.goto(origin + "/desk-version.json")
    def feed():
        return page.request.get(origin + "/api/activity?chat=all").json()

    original_cards = system_tray() if system_tray else set()
    initial = feed()
    assert initial["launcher_unread"] == 2, initial["launcher_unread"]
    fresh, late = sorted(row["seq"] for row in initial["items"])
    room = badge_room_id()
    remote_read = page.request.post(origin + "/api/mentions/read", headers={"Origin": origin}, data={"seq": late})
    assert remote_read.ok and feed()["launcher_unread"] == 1
    cdp = context.new_cdp_session(page)
    registrations = {}
    cdp.on("ServiceWorker.workerRegistrationUpdated", lambda event: registrations.update(
        {r["scopeURL"]: r["registrationId"] for r in event["registrations"] if not r["isDeleted"]}))
    try:
        cdp.send("ServiceWorker.enable")
        page.evaluate("async () => {await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready}")
        page.wait_for_function("() => Boolean(navigator.serviceWorker.controller)")
        worker = next(w for w in context.service_workers if w.url == origin + "/sw.js")
        assert _push_fixture, "Signed push fixture must be prepared in the isolated local DB"
        worker.evaluate("""subscription => Object.defineProperty(self.registration.pushManager,'getSubscription',
            {configurable:true,value:async()=>({toJSON:()=>subscription})}) && true""", _push_fixture["subscription"])
        def deliver(seq):
            message = {"kind": "message", "category": "direct", "seq": seq,
                       "path": f"/#topics/{room}?view=direct&message={seq}",
                       "preview": {"sender": "Тест", "text": "Тестовое сообщение"}}
            # Sign exactly this event for the device/account inserted locally.
            # The captured result contains only the opaque binding, never keys.
            message["previewBinding"] = subprocess.check_output([
                "node", "--input-type=module", "-e",
                "import {bindFixtureEvent} from './scripts/push-preview-fixture.mjs';let input='';for await(const chunk of process.stdin)input+=chunk;console.log(await bindFixtureEvent(JSON.parse(input)));"
            ], input=json.dumps(message), cwd=Path(__file__).resolve().parents[1], text=True).strip()
            cdp.send("ServiceWorker.deliverPushMessage", {"origin": origin, "registrationId": registrations[origin + "/"],
                                                          "data": json.dumps(message, ensure_ascii=False)})

        def tray():
            return page.evaluate("""async () => (await (await navigator.serviceWorker.ready).getNotifications())
                .map(n => [n.tag,n.title,n.body]).sort()""")

        def wait_until(check, label):
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                if check():
                    return
                time.sleep(.05)
            raise AssertionError((label, tray()))

        deliver(fresh)
        expected = [[f"okta-chat-{fresh}", "Коллега Альфа", "Проверка значка личного сообщения"]]
        wait_until(lambda: tray() == expected, "fresh notification with preview")
        if system_tray:
            wait_until(lambda: bool(system_tray() - original_cards), "fresh notification appeared in Android")
            fresh_cards = system_tray() - original_cards
        timing = "() => performance.getEntriesByName(location.origin+'/api/activity/notices').length"
        count = worker.evaluate(timing)
        deliver(late)
        wait_until(lambda: worker.evaluate(timing) > count, "worker finished checking the delayed push")
        # A browser can acknowledge showNotification before its tray update reaches the page.
        since = time.monotonic()
        def stable():
            nonlocal since
            if tray() != expected or (system_tray and system_tray() - original_cards != fresh_cards):
                since = time.monotonic()
            return time.monotonic() - since >= .5
        wait_until(stable, "read push absent and unrelated unread notification kept")
        page.goto(origin + f"/#topics/{room}?view=direct&message={fresh}")
        page.locator(f'article[data-message-seq="{fresh}"]').wait_for()
        wait_until(lambda: not tray() and feed()["launcher_unread"] == 0, "tray and server badge cleared after opening chat")
        if system_tray:
            wait_until(lambda: not (system_tray() - original_cards), "Android notification disappeared after read")
            print("ANDROID_SYSTEM_TRAY_READ_CLEAR_OK", flush=True)
        print("DELAYED_CHAT_PUSH_READ_CLEAR_OK", flush=True)
    finally:
        cdp.detach()


def badge_probe(page):
    page.add_init_script("""
      window.__badgeCalls=[];window.__badge=null;window.__badgePushEvents=[];window.__badgeVisibility=[document.visibilityState];
      document.addEventListener('visibilitychange',()=>window.__badgeVisibility.push(document.visibilityState));
      navigator.serviceWorker?.addEventListener('message',event=>window.__badgePushEvents.push(event.data));
      Object.defineProperty(navigator,'setAppBadge',{configurable:true,value:async count=>{
        window.__badgeCalls.push(['set',count]);window.__badge=count;
      }});
      Object.defineProperty(navigator,'clearAppBadge',{configurable:true,value:async()=>{
        window.__badgeCalls.push(['clear',0]);window.__badge=0;
      }});
    """)


def launcher_badge(page, origin):
    badge_probe(page)
    page.goto(origin)
    page.wait_for_function("window.__badge === 1")
    assert ["set", 1] in page.evaluate("window.__badgeCalls")
    page.goto(origin + "/#topics/" + badge_room_id())
    expect(page.locator(".message-feed").get_by_text("Проверка значка личного сообщения", exact=True)).to_be_visible()
    page.wait_for_function("window.__badge === 0")
    assert page.evaluate("window.__badgeCalls.at(-1)") == ["clear", 0]
    feed = page.evaluate("fetch('/api/activity?chat=all').then(r=>r.json())")
    assert feed["launcher_unread"] == 0 and feed["total"] == 0, feed
    print("LAUNCHER_BADGE_SET_READ_CLEAR_OK", flush=True)


def badge_account_lifecycle(browser, owner, origin):
    origin = origin.replace("127.0.0.1", "localhost")
    context, page, member_id = local_staff_account(
        browser, owner, origin, "badge-member@desk.test", "Иванова Елена Сергеевна")
    # Headless Chromium otherwise acknowledges showNotification without retaining a
    # system record. Grant only the isolated synthetic account permission to inspect it.
    context.grant_permissions(["notifications"], origin=origin)
    try:
        room = owner.request.post(origin + "/api/direct", data={"person_id": member_id},
                                  headers={"Origin": origin, "Content-Type": "application/json"})
        assert room.status == 200, room.text()
        room = room.json()["id"]
        def send(body):
            sent = owner.request.post(origin + "/api/message", data={
                "topic_id": room, "body": body, "token": str(uuid.uuid4())},
                headers={"Origin": origin, "Content-Type": "application/json"})
            assert sent.status == 200, sent.text()
            return sent.json()["seq"]
        send("Значок другого аккаунта")
        badge_probe(page)
        cdp = context.new_cdp_session(page)
        cdp.send("ServiceWorker.enable")
        registrations = {}
        def registered(event):
            for item in event.get("registrations", []): registrations[item["scopeURL"]] = item
        cdp.on("ServiceWorker.workerRegistrationUpdated", registered)
        page.evaluate("navigator.serviceWorker.register('/sw.js')")
        page.reload()
        page.wait_for_function("window.__badge === 1")
        page.evaluate("navigator.serviceWorker.ready.then(()=>true)")
        page.wait_for_function("window.__badge !== null")
        registration = registrations.get(origin + "/")
        assert registration, registrations
        # Headless Chromium can resolve showNotification and then immediately omit the record
        # from getNotifications. Keep the real worker, registration and client reconciliation,
        # but use an explicit in-memory system-notification store for deterministic assertions.
        # The real public/sw.js showNotification path is covered by the Node.js worker tests.
        page.evaluate("""async () => {
          const container=navigator.serviceWorker,original=container.getRegistration.bind(container);
          const notices=new Map();let active=null,proxied=null;
          Object.defineProperty(container,'getRegistration',{configurable:true,value:async(...args)=>{
            const registration=await original(...args);if(!registration)return registration;
            if(active!==registration){
              active=registration;proxied=new Proxy(registration,{get(target,key){
                if(key==='getNotifications')return async()=>Array.from(notices.values());
                const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
              }});
            }
            return proxied;
          }});
          window.__badgeTestNotifications={show(data){
            const notification={data,close(){if(notices.get(data.seq)===notification)notices.delete(data.seq);}};
            notices.set(data.seq,notification);
          }};
        }""")
        def deliver(payload):
            seq = payload["seq"]
            with page.expect_request(lambda request: "/api/activity?" in request.url, timeout=5000):
                cdp.send("ServiceWorker.deliverPushMessage", {"origin":origin,
                    "registrationId":registration["registrationId"], "data":json.dumps(payload)})
            page.wait_for_function("seq=>window.__badgePushEvents.some(event=>event.kind==='okta-chat'&&event.seq===seq)", arg=seq)
            page.evaluate(r"""payload=>{
              const hash=new URL(payload.path,location.origin).hash,match=/^#topics\/([^?]+)/.exec(hash);
              if(!match)throw Error('Synthetic chat push has no room');
              window.__badgeTestNotifications.show({path:payload.path,kind:'okta-chat',
                room:decodeURIComponent(match[1]),seq:payload.seq});
            }""", payload)

        def push(seq):
            deliver({"kind":"message", "seq":seq, "category":"direct",
                     "path":"/#topics/" + room + "?view=direct&message=" + str(seq)})

        def shown(seq):
            return page.evaluate("""async seq=>{
              const registration=await navigator.serviceWorker.getRegistration();
              const notifications=await registration.getNotifications();
              return notifications.some(item=>['okta-chat','message','mention'].includes(item.data?.kind)&&item.data?.seq===seq);
            }""", seq)

        def wait_shown(seq, expected):
            # Playwright treats an async function object as a truthy handle here; poll the
            # resolved browser value instead of returning before showNotification or close.
            deadline = time.monotonic() + 15
            while shown(seq) != expected:
                if time.monotonic() >= deadline:
                    raise AssertionError(f"Notification {seq} visibility did not become {expected}")
                page.wait_for_timeout(25)

        def close_after_wake(seq):
            # The preceding successful keep check proves that this notice was shown. After a
            # remote read it may already be reconciled, so assert the outcome rather than
            # requiring an unnecessary empty-batch POST.
            page.evaluate("window.dispatchEvent(new Event('online'))")
            wait_shown(seq, False)

        def wake_reconciliation():
            # The push handler may still be refreshing activity. Online joins that read, so keep
            # listening through the next six-second poll instead of depending on process timing.
            with page.expect_response(lambda response: response.url.endswith("/api/activity/notifications"), timeout=15000) as reconciled:
                page.evaluate("window.dispatchEvent(new Event('online'))")
            assert reconciled.value.status == 200

        # Headless Chromium can keep every tab visible. Drive only the document visibility
        # getters to exercise the production handlers deterministically; this is not an OS-level
        # screen-lock test and is reported as synthetic coverage.
        page.evaluate("""
          let hidden=false;
          Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});
          Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>hidden?'hidden':'visible'});
          window.__setBadgeTestVisibility=value=>{hidden=value;document.dispatchEvent(new Event('visibilitychange'));};
          window.__setBadgeTestVisibility(true);
        """)
        send("Значок после восстановления вкладки")
        page.wait_for_timeout(200)
        assert page.evaluate("window.__badge") == 1
        page.evaluate("window.__setBadgeTestVisibility(false)")
        page.wait_for_function("window.__badgeVisibility.includes('hidden')&&document.visibilityState==='visible'")
        page.wait_for_function("window.__badge === 2")
        print("LAUNCHER_BADGE_SYNTHETIC_VISIBILITY_OK", flush=True)

        direct_seq = send("Значок через service worker")
        push(direct_seq)
        page.wait_for_function("window.__badge === 3")
        wait_shown(direct_seq, True)
        wake_reconciliation()
        page.goto(origin + "/#topics")
        regions = page.get_by_role("navigation", name="Регионы чата", exact=True)
        other = regions.locator("button[aria-pressed=false]").get_attribute("aria-label")
        assert other in ("КМВ", "Домодедово")
        target = regions.get_by_role("button", name=other, exact=True)
        target.click()
        expect(target).to_have_attribute("aria-pressed", "true")
        page.wait_for_timeout(200)
        assert page.evaluate("window.__badge") == 3

        page.goto(origin + "/#topics/" + room)
        expect(page.locator(".message-feed").get_by_text("Значок через service worker", exact=True)).to_be_visible()
        page.wait_for_function("window.__badge === 0")
        wait_shown(direct_seq, False)
        feed = page.evaluate("fetch('/api/activity?chat=all').then(r=>r.json())")
        assert feed["launcher_unread"] == 0 and feed["total"] == 0, feed
        page.goto(origin + "/#topics")

        # An unread direct notification survives a failed reconciliation and a successful
        # server check. A read committed elsewhere then closes it without a local chat event.
        remote_seq = send("Прочитано на другом устройстве")
        push(remote_seq)
        page.wait_for_function("window.__badge === 1")
        wait_shown(remote_seq, True)
        page.route("**/api/activity/notifications", lambda route: route.abort())
        with page.expect_request(lambda request: request.url.endswith("/api/activity/notifications"), timeout=15000):
            page.evaluate("window.dispatchEvent(new Event('online'))")
        page.wait_for_timeout(200)
        assert shown(remote_seq)
        page.unroute("**/api/activity/notifications")
        wake_reconciliation()
        assert shown(remote_seq)
        read = page.request.post(origin + "/api/mentions/read", data={"seq": remote_seq},
                                 headers={"Origin": origin, "Content-Type": "application/json"})
        assert read.status == 200, read.text()
        close_after_wake(remote_seq)
        page.wait_for_function("window.__badge === 0")

        # An ordinary-topic notification is audible too: reconciliation keeps it until
        # the corresponding unread record is read, including from another device.
        ordinary = owner.request.post(origin + "/api/message", data={
            "topic_id": "handover", "body": "Обычное сообщение темы", "token": str(uuid.uuid4())},
            headers={"Origin": origin, "Content-Type": "application/json"})
        assert ordinary.status == 200, ordinary.text()
        ordinary_seq = ordinary.json()["seq"]
        deliver({"kind":"message", "seq":ordinary_seq,
                 "path":"/#topics/handover?region=kmv&message=" + str(ordinary_seq)})
        wait_shown(ordinary_seq, True)
        wake_reconciliation()
        assert shown(ordinary_seq)
        page.wait_for_function("window.__badge === 1")
        read = page.request.post(origin + "/api/mentions/read", data={"seq": ordinary_seq},
                                 headers={"Origin": origin, "Content-Type": "application/json"})
        assert read.status == 200, read.text()
        close_after_wake(ordinary_seq)
        feed = page.evaluate("fetch('/api/activity?chat=all').then(r=>r.json())")
        assert feed["launcher_unread"] == 0 and feed["total"] == 0, feed
        # Closing the OS notification and updating the launcher badge finish independently.
        page.wait_for_function("window.__badge === 0", timeout=12000)

        # An @mention in the same ordinary topic remains visible until its server-side read.
        # Registration stores a display name derived from the full name; use the actual directory label.
        member_state = page.request.get(origin + "/api/state")
        assert member_state.status == 200, member_state.text()
        mention_label = member_state.json()["viewer"]["name"]
        mention_body = "@" + mention_label + " проверка приоритета"
        mention = owner.request.post(origin + "/api/message", data={
            "topic_id": "handover", "body": mention_body, "token": str(uuid.uuid4()),
            "mentions": [{"id": member_id, "label": mention_label, "start": 0}]},
            headers={"Origin": origin, "Content-Type": "application/json"})
        assert mention.status == 200, mention.text()
        mention_seq = mention.json()["seq"]
        deliver({"kind":"mention", "seq":mention_seq,
                 "path":"/#topics/handover?region=kmv&message=" + str(mention_seq)})
        wait_shown(mention_seq, True)
        wake_reconciliation()
        page.wait_for_function("window.__badge === 1")
        read = page.request.post(origin + "/api/mentions/read", data={"seq": mention_seq},
                                 headers={"Origin": origin, "Content-Type": "application/json"})
        assert read.status == 200, read.text()
        close_after_wake(mention_seq)
        page.wait_for_function("window.__badge === 0")
        print("LAUNCHER_NOTIFICATION_REMOTE_READ_PRIORITY_AND_FAIL_OPEN_OK", flush=True)

        switch_seq = send("Значок перед сменой аккаунта")
        push(switch_seq)
        page.wait_for_function("window.__badge === 1")
        wait_shown(switch_seq, True)

        page.get_by_role("banner").get_by_role("button", name=re.compile("^Профиль")).click()
        page.get_by_role("dialog", name="Профиль", exact=True).get_by_role(
            "button", name="Сменить аккаунт", exact=True).click()
        page.wait_for_function("window.__badge === 0")
        wait_shown(switch_seq, False)
        signed = page.request.post(origin + "/api/auth/login", data={
            "email": "badge-member@desk.test", "password": "лимонады"},
            headers={"Origin": origin, "Content-Type": "application/json"})
        assert signed.status == 200, signed.text()
        page.reload()
        page.wait_for_function("window.__badge === 1")
        page.get_by_role("banner").get_by_role("button", name=re.compile("^Профиль")).click()
        page.get_by_role("dialog", name="Профиль", exact=True).get_by_role(
            "button", name="Выйти из аккаунта", exact=True).click()
        page.wait_for_function("window.__badge === 0")
        print("LAUNCHER_BADGE_REGION_SERVICE_WORKER_ACCOUNT_OK", flush=True)
    finally:
        context.close()


def verify(browser, origin, agent):
    interaction_ui["verify"](browser)
    with browser.new_context(permissions=["clipboard-read", "clipboard-write"]) as context:
        page = context.new_page()
        profile_avatar(page, origin)
        attachments(page, origin)
        edit_report(page, origin)
        owner_status(page)
        multi_report_and_duties(page, origin)
        support_history_and_retry(page, origin)
        support_attachment_limit(page, origin)
        portrait_report(page, origin)
        session_cover(page, origin)
        application_correction(page, origin)
        roster(page, origin)
        forward_group_message(page, origin)
        header_expenses_and_notifications(page, origin)
        group_removal_accounts(browser, page, origin)
        badge_account_lifecycle(browser, page, origin)
    with browser.new_context(viewport={"width": 1280, "height": 900}) as context:
        page = context.new_page()
        private_group_conversation(page, origin, "Проверка стикеров на компьютере")
        custom_stickers(page, origin)
    with browser.new_context(is_mobile=True, has_touch=True, viewport={"width": 393, "height": 852},
                             user_agent=agent) as context:
        page = context.new_page()
        hold_title(page, context, origin)
        private_group_conversation(page, origin, "Проверка состава группы", context.new_cdp_session(page))
        group_topics_touch(page, origin)
        custom_stickers(page, origin)
    print("Support image file and paste, author editing, application correction, manual owner status, desktop roster group message forwarding and touch on both chat titles passed", flush=True)

def composer_actions(browser, origin):
    """A cancelled gesture, the original release and choosing a file must never send."""
    with browser.new_context(viewport={"width": 320, "height": 568}, is_mobile=True,
                             has_touch=True, reduced_motion="reduce") as context:
        page = context.new_page()
        room = page.request.post(origin + "/api/direct", data={"person_id": "chat-alpha"}, headers={"Origin": origin})
        assert room.ok, room.text()
        device = context.new_cdp_session(page)
        posts = []
        page.on("request", lambda r: posts.append(r.url.split("?")[0]) if r.method == "POST"
                and re.search(r"/api/(message|chat-file-message|direct/scheduled(/cancel)?)(\?|$)", r.url) else None)
        field = page.locator(".composer textarea")
        send = page.get_by_role("button", name="Отправить сообщение", exact=True)
        clock = page.get_by_role("button", name="Отложенные сообщения", exact=True)
        dialog = page.get_by_role("dialog", name="Отложенные сообщения", exact=True)
        tools = page.locator("#message-tools")
        for topic in [room.json()["id"], "bar"]:
            page.goto(origin + "/#topics/" + topic)
            field.fill("Открытие утром")
            for label in ["Снять фото", "Фото и видео"]:
                page.get_by_role("button", name="Вложения", exact=True).tap()
                expect(tools.get_by_role("button")).to_have_text(
                    ["Фото и видео", "Снять фото", "Прикрепить файл", "Прикрепить материал"])
                with page.expect_file_chooser() as picker:
                    tools.get_by_role("button", name=label, exact=True).tap()
                if label == "Снять фото":
                    assert not picker.value.is_multiple()
                    assert picker.value.element.get_attribute("capture") == "environment"
                    picker.value.set_files([])
                else:
                    assert picker.value.is_multiple()
                    assert picker.value.element.get_attribute("capture") is None
                    assert picker.value.element.get_attribute("accept") == "image/*,video/*"
                    picker.value.set_files({"name": "morning.png", "mimeType": "image/png", "buffer": screenshot()})
                    expect(send).to_be_enabled()
                    clock.tap()
                    expect(dialog).to_contain_text("уберите вложение")
                    expect(dialog.locator("form")).to_have_count(0)
                    page.keyboard.press("Escape")
                    page.get_by_role("button", name="Убрать файл", exact=True).tap()
            expect(field).to_have_value("Открытие утром")
            assert not posts, posts

        # A movement that ends on the send button is still a cancelled gesture.
        for action in ["cancel", "move", "hold"]:
            x, y = send.evaluate("el=>{const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}")
            device.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
            try:
                if action == "hold":
                    dialog.wait_for(timeout=5000)
                elif action == "move":
                    device.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x-12, "y": y}]})
            finally:
                device.send("Input.dispatchTouchEvent", {"type": "touchCancel" if action == "cancel" else "touchEnd", "touchPoints": []})
            if action != "hold":
                page.wait_for_timeout(450)
                expect(dialog).to_have_count(0)
        expect(dialog.locator("[name=scheduled_body]")).to_have_value("Открытие утром")
        assert not posts, posts
        page.keyboard.press("Escape")
        expect(field).to_have_value("Открытие утром")
        send.press("Shift+F10")
        dialog.get_by_role("button", name="Запланировать").tap()
        expect(dialog.locator(".dm-outbox li")).to_have_count(1)
        page.keyboard.press("Escape")
        expect(field).to_have_value("")
        page.reload()
        clock.tap()
        dialog.get_by_role("button", name=re.compile("^Отменить отправку")).tap()
        expect(dialog.locator(".dm-outbox li")).to_have_count(0)
        expect(dialog).to_contain_text("Отправка отменена")
        page.keyboard.press("Escape")
        field.fill("Отправить сейчас")
        send.tap()
        expect(field).to_have_value("")
        assert posts == [origin + "/api/" + p for p in ["direct/scheduled", "direct/scheduled/cancel", "message"]], posts


def inline_chat_media(browser, origin):
    photo = screenshot(width=180, height=480, device_metadata=False)
    clip = (Path(__file__).resolve().parents[1] / "tests/fixtures/blue-frame.mp4").read_bytes()
    with browser.new_context(viewport={"width": 344, "height": 882}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        headers = {"Origin": origin}
        room = page.request.post(origin + "/api/direct", data={"person_id": "chat-alpha"}, headers=headers)
        assert room.ok, room.text()
        topic = room.json()["id"]
        media = [("portrait.png", "image/png", photo, "Скачать фото"), ("clip.mp4", "video/mp4", clip, "Скачать видео")]
        messages = []
        for name, mime, data, label in media:
            response = page.request.post(origin + "/api/chat-file-message?topic=" + topic, headers=headers, multipart={
                "message": json.dumps({"token": str(uuid.uuid4()), "delivery": "media", "body": "Подпись к вложению"}),
                "file": {"name": name, "mimeType": mime, "buffer": data}})
            assert response.ok, (name, response.text())
            messages.append((response.json()["seq"], name, data, label))
        reads = []
        page.on("request", lambda r: reads.append(r.url) if "/api/chat-file?" in r.url else None)
        page.goto(origin + "/#topics/" + topic + "?view=direct")
        page.get_by_role("button", name="Открыть фото", exact=True).wait_for()
        start = page.get_by_role("button", name="Воспроизвести · clip.mp4", exact=True)
        start.scroll_into_view_if_needed()
        player = page.locator("video[aria-label='clip.mp4']")
        assert player.get_attribute("src") is None
        expect(page.locator(".chat-media img")).to_have_count(0)
        assert not reads, reads
        for seq, name, data, label in messages:
            row = page.locator(f"#chat-msg-{seq}")
            expect(row).to_contain_text("Подпись к вложению")
            assert row.locator(".bubble").evaluate("""el => {
                const s = getComputedStyle(el);
                return s.borderTopWidth === '0px' && s.boxShadow === 'none' && s.backgroundColor === 'rgba(0, 0, 0, 0)';
            }""")
            download = row.get_by_role("link", name=label, exact=True)
            expect(download).to_be_visible()
            assert download.bounding_box()["height"] >= 44
            with page.expect_download() as received:
                download.click()
            assert received.value.suggested_filename == name
            assert received.value.path().read_bytes() == data
        reads.clear()
        page.get_by_role("button", name="Открыть фото", exact=True).click()
        dialog = page.get_by_role("dialog", name="portrait.png", exact=True)
        picture = dialog.get_by_alt_text("portrait.png", exact=True)
        assert picture.evaluate("""async img => {
            await img.decode();
            return img.naturalHeight === 480 && Math.abs(img.width / img.height - 180 / 480) < .02;
        }""")
        expect(picture).to_be_visible()
        assert reads and all("message=" + str(messages[0][0]) in url and "view=1" in url for url in reads), reads
        dialog.get_by_role("button", name="Закрыть", exact=True).click()
        thumbnail = page.locator(f"#chat-msg-{messages[0][0]} .viewed-photo canvas")
        expect(thumbnail).to_be_visible()
        assert thumbnail.evaluate("e => getComputedStyle(e).objectFit === 'contain' && e.width === 120 && e.height === 320")
        assert len(reads) == 1, reads
        player.evaluate("video => { video.muted = true; }")
        start.click()
        expect(player).to_be_visible()
        page.wait_for_function("document.querySelector('video[aria-label=\"clip.mp4\"]').currentTime > 0")
        for name, mime, data in [("uploaded.png", "image/png", photo)]:
            page.get_by_label("Файл для чата", exact=True).set_input_files({
                "name": name, "mimeType": mime, "buffer": data})
            with page.expect_response(lambda response: "/api/chat-file-message" in response.url and response.request.method == "POST") as sent:
                page.get_by_role("button", name="Отправить сообщение", exact=True).click()
            assert sent.value.ok, sent.value.text()
            row = page.locator(f"#chat-msg-{sent.value.json()['seq']}")
            expect(row.locator("img[alt='uploaded.png']")).to_have_count(0)
            row.get_by_role("button", name="Открыть фото", exact=True).click()
            opened = page.get_by_role("dialog", name=name, exact=True)
            expect(opened.get_by_alt_text(name, exact=True)).to_be_visible()
            opened.get_by_role("button", name="Закрыть", exact=True).click()
            download = row.get_by_role("link", name="Скачать фото", exact=True)
            with page.expect_download() as received:
                download.click()
            assert received.value.suggested_filename == name
            assert received.value.path().read_bytes() == data
        page.get_by_label("Файл для чата", exact=True).set_input_files({
            "name": "notes.txt", "mimeType": "text/plain", "buffer": b"Original text attachment"})
        page.get_by_role("button", name="Отправить сообщение", exact=True).click()
        ordinary = page.locator(".message").filter(has=page.get_by_role("button", name="notes.txt Открыть", exact=False))
        expect(ordinary).to_be_visible()
        expect(ordinary.locator(".chat-media")).to_have_count(0)
        page.set_viewport_size({"width": 320, "height": 568})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

        # A failed notification target stays reachable on a narrow phone.
        page.goto(origin + "/#overview")
        page.set_viewport_size({"width": 320, "height": 668})
        # Do not let the 650 ms automatic retry restore the route between
        # the visibility assertion and the real tap. Fail every earlier read.
        def until_tap(route):
            if page.evaluate("window.qaThreadRetryTapped === true"):
                route.continue_()
            else:
                route.abort("failed")
        page.route("**/api/thread?**", until_tap)
        target = messages[0][0]
        page.goto(origin + "/#topics/" + topic + "?view=direct&message=" + str(target))
        retry = page.get_by_role("button", name="Повторить", exact=True)
        expect(retry).to_be_visible()
        assert retry.evaluate("""el => {
          const r=el.getBoundingClientRect();
          return r.width>=44 && r.height>=44 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }""")
        retry.evaluate("""el => el.addEventListener('click', () => {
          window.qaThreadRetryTapped = true;
        }, {capture:true,once:true})""")
        with page.expect_response(lambda r: "/api/thread?" in r.url and r.ok):
            retry.tap()
        assert page.evaluate("window.qaThreadRetryTapped === true")
        expect(page.locator(f"#chat-msg-{target}.message-target")).to_be_visible()
        page.unroute("**/api/thread?**", until_tap)


def video_from_gallery(browser, origin, filename="round-stream.webm", system_camera=False, viewport=None):
    """Read the real length of a local camera recording, send it and play the stored bytes."""
    options = {"is_mobile": True, "has_touch": True, "viewport": viewport or {"width": 390, "height": 844}}
    if system_camera:
        options["user_agent"] = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"
    with browser.new_context(**options) as ctx:
        page = ctx.new_page()
        room = page.request.post(origin + "/api/direct", data={"person_id": "chat-alpha"}, headers={"Origin": origin})
        assert room.ok, room.text()
        topic = room.json()["id"]
        before = page.request.post(origin + "/api/message", data={
            "topic_id": topic, "token": str(uuid.uuid4()), "body": "Сообщение перед видеокружком"},
            headers={"Origin": origin, "Content-Type": "application/json"})
        assert before.ok, before.text()
        before_seq = before.json()["seq"]
        page.goto(origin + "/#topics/" + topic + "?view=direct")
        record = page.get_by_role("button", name="Видеосообщение", exact=True)
        dialog = page.get_by_role("dialog", name="Видеокружок")
        source = Path(__file__).resolve().parents[1] / "tests/fixtures" / filename
        if system_camera:
            # One tap, while Safari still has the user's transient activation.
            with page.expect_file_chooser() as picker:
                record.click()
            assert picker.value.element.get_attribute("capture") == "user"
            assert picker.value.element.get_attribute("accept") == "video/*"
            expect(dialog).to_have_count(0)
            picker.value.set_files(str(source))
        else:
            # No camera in this browser fixture. Exercise the device fallback.
            record.click()
            with page.expect_file_chooser() as picker:
                dialog.get_by_role("button", name=re.compile("^(Камера устройства|Открыть камеру)$")).click()
            picker.value.set_files(str(source))
        expect(dialog.get_by_role("button", name="Выбрать видео")).to_have_count(0)
        preview = dialog.locator(".round-video-frame")
        expect(preview).to_be_visible()
        shape = preview.evaluate("el=>{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return {w:r.width,h:r.height,clip:s.clipPath,overflow:s.overflow}}")
        assert abs(shape["w"]-shape["h"]) <= 1 and shape["w"] > 0 and shape["clip"] == "circle(50%)" and shape["overflow"] == "hidden", shape
        with page.expect_response(lambda res: "/api/video-message?" in res.url) as reply:
            dialog.get_by_role("button", name="Отправить видеокружок").click()
        assert reply.value.ok, reply.value.text()
        message = reply.value.json()["seq"]
        after = page.request.post(origin + "/api/message", data={
            "topic_id": topic, "token": str(uuid.uuid4()), "body": "Сообщение после видеокружка"},
            headers={"Origin": origin, "Content-Type": "application/json"})
        assert after.ok, after.text()
        after_seq = after.json()["seq"]
        response = page.request.get(origin + "/api/video-note?message=" + str(message))
        assert response.ok and response.body() == source.read_bytes()
        page.reload()
        expect(page.locator(f'#chat-msg-{before_seq}')).to_contain_text("Сообщение перед видеокружком")
        expect(page.locator(f'#chat-msg-{after_seq}')).to_contain_text("Сообщение после видеокружка")
        row = page.locator(f'#chat-msg-{message}')
        bubble = row.locator(".bubble")
        style = bubble.evaluate("""el => {const s=getComputedStyle(el);return {
            border:s.borderTopWidth,shadow:s.boxShadow,background:s.backgroundColor}}""")
        assert style["border"] == "0px" and style["shadow"] == "none", style
        assert style["background"] in ("transparent", "rgba(0, 0, 0, 0)"), style
        play = row.get_by_role("button", name="Воспроизвести видеокружок")
        expect(play).to_be_visible()
        overlay = row.locator(".video-toggle span")
        expect(overlay).to_be_visible()
        selector = f'#chat-msg-{message} video'
        assert page.locator(selector).get_attribute("src") is None
        play.click()
        page.wait_for_function("""selector => {const video=document.querySelector(selector);
            return video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0}""", arg=selector)
        # Solid-colour fixtures prove decoding through opaque non-black pixels, not texture contrast.
        page.locator(selector).scroll_into_view_if_needed()
        # Metadata readiness can precede the first drawable frame, especially after earlier videos.
        frame = page.wait_for_function("""selector => {
            const video=document.querySelector(selector);
            const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;
            const ctx=canvas.getContext('2d');ctx.drawImage(video,0,0);
            const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;let decoded=0;
            for(let i=0;i<pixels.length;i+=4){if(pixels[i+3]>240&&pixels[i]+pixels[i+1]+pixels[i+2]>24)decoded++}
            const frame={decoded,total:pixels.length/4,sample:Array.from(pixels.slice(0,4))};
            return frame.total>0&&frame.decoded/frame.total>.95 ? frame : false;
        }""", arg=selector).json_value()
        assert frame["total"] > 0 and frame["decoded"] / frame["total"] > 0.95, frame
        pause = row.get_by_role("button", name="Приостановить видеокружок")
        expect(pause).to_be_visible()
        expect(overlay).to_have_count(0)
        page.wait_for_function("selector => {const v=document.querySelector(selector);return v&&!v.paused&&v.currentTime>0}", arg=selector)
        pause.click()
        page.wait_for_function("selector => document.querySelector(selector)?.paused", arg=selector)
        expect(play).to_be_visible()
        expect(overlay).to_be_visible()
        page.set_viewport_size({"width": 320, "height": 568})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        box = play.bounding_box()
        assert box and abs(box["width"]-box["height"]) <= 1, box
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= 320, box
        # Stop the preview while a play() is pending. WebKit may report
        # paused=false on a failed player. One more tap must start this clip.
        endpoint = origin + "/api/video-note?message=" + str(message)
        held = []
        writes = []
        page.on("request", lambda r: writes.append(r.url) if "/api/video-message?" in r.url else None)
        # WebKit can signal the media request before its interceptable range request.
        # Wait for the route callback itself before injecting the failure.
        requested = []
        page.on("request", lambda r: requested.append(r.method) if r.url == endpoint else None)
        page.expose_function("qaVideoIntercepted", lambda: bool(held))
        page.route(endpoint, lambda route: held.append(route), times=1)
        page.reload(wait_until="domcontentloaded")
        expect(play).to_be_visible()
        assert not requested and not held
        with page.expect_request(endpoint):
            play.click()
        expect(pause).to_be_visible()
        page.wait_for_function("() => window.qaVideoIntercepted()", timeout=5000)
        assert len(held) == 1
        held[0].fulfill(status=503, body="Unavailable")
        expect(row).to_contain_text("Не удалось воспроизвести.")
        expect(play).to_be_visible()
        with page.expect_response(lambda res: res.url == endpoint and res.status in (200, 206)):
            play.click()
        page.wait_for_function("""selector => {
            const v = document.querySelector(selector);
            return v && v.currentTime > 0 && v.videoWidth > 0 && !v.error;
        }""", arg=selector)
        expect(row).not_to_contain_text("Не удалось воспроизвести.")
        assert not writes
        path = "system camera input" if system_camera else "gallery"
        print(f"{filename}: {path}, preview, send and playback passed")


def compact_expense_history(browser, origin):
    """Support 106: revealed history survives refresh and drafts stay mounted."""
    from datetime import datetime, timezone
    today = datetime(2021,3,15,tzinfo=timezone.utc)
    months = []
    for offset in range(1, 15):
        serial = today.year * 12 + today.month - 1 - offset
        months.append(f"{serial // 12:04d}-{serial % 12 + 1:02d}")
    with browser.new_context(viewport={"width": 320, "height": 852}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        for scope in ("personal", "shared"):
            for month in months:
                response = page.request.post(origin + "/api/expenses", data={"action":"add","id":str(uuid.uuid4()),"wallet":scope+":preview-manager","day":month+"-15","description":"Синтетическая история","amount_kopecks":12000,"category":"other"},headers={"Origin":origin})
                assert response.ok, response.text()
        for wallet in ("Личные расходы", "Мой общий счёт"):
            page.goto(origin + "/#expenses")
            current=page.get_by_role("button",name="Текущий месяц",exact=True)
            if current.is_visible(): current.click()
            page.get_by_role("button",name=wallet,exact=True).click()
            receipts=page.locator("details.expense-receipt")
            expect(receipts).to_have_count(12)
            page.get_by_role("button",name="Более ранние месяцы",exact=True).click()
            expect(receipts).to_have_count(14)
            page.locator("#expense-message").fill("Несохранённая покупка 150 ₽")
            page.locator("details.expense-history > summary").click()
            assert not page.locator("details.expense-history").evaluate("el=>el.open")
            with page.expect_response(lambda response: "/api/expenses/ledger?" in response.url):
                page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
            expect(receipts).to_have_count(14)
            expect(page.locator("#expense-message")).to_have_value("Несохранённая покупка 150 ₽")
            receipts.last.locator("summary").click()
            receipts.last.get_by_role("button",name="Открыть записи месяца",exact=True).click()
            expect(page.locator(".expense-entries")).to_contain_text("Синтетическая история")
            # The selected month is represented by its current ledger, never twice below it.
            expect(page.locator("details.expense-receipt")).to_have_count(12)
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
    print("SUPPORT106_HISTORY_REFRESH_DRAFTS_BOTH_WALLETS_OK",flush=True)
