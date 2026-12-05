"""Exercise the actual support, roster and chat UI with an isolated account."""
import base64
import re
import struct
import zlib

from playwright.sync_api import expect


def screenshot():
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    # ImageMagick's virtual-page chunk is valid device metadata, unnecessary for a stored screenshot.
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 24, 16, 8, 2, 0, 0, 0))
            + chunk(b"vpAg", struct.pack(">IIB", 24, 16, 0))
            + chunk(b"IDAT", zlib.compress((b"\0" + b"\x16\x4c\x84" * 24) * 16)) + chunk(b"IEND", b""))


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
        picture = detail.get_by_alt_text(re.compile("Скриншот к обращению"))
        assert picture.evaluate("""async img => {
          await img.decode();const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
          ctx.drawImage(img,0,0);return [img.naturalWidth,img.naturalHeight,...ctx.getImageData(0,0,1,1).data]
        }""") == [24, 16, 22, 76, 132, 255]
        detail.get_by_role("button", name="Закрыть", exact=True).click()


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
        device.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        menu = page.get_by_role("dialog")
        try:
            menu.get_by_role("button", name=re.compile("уведомления")).wait_for(timeout=2500)
            # Keep the finger down past the mobile browser's system selection delay.
            page.wait_for_timeout(500)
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
        touch_device.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        try:
            actions.wait_for(timeout=2500)
        finally:
            touch_device.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        assert page.evaluate("document.getSelection().toString()") == ""
    else:
        message.get_by_role("button", name="Действия с сообщением").click()
    actions.get_by_role("button", name="Выделить текст").click()
    selection = actions.get_by_role("textbox", name="Текст для выделения и копирования")
    expect(selection).to_have_value(body)
    assert selection.evaluate("e=>e.selectionEnd-e.selectionStart") == len(body)
    actions.get_by_role("button", name="Закрыть", exact=True).click()
    composer.fill("Черновик")
    composer.focus()
    composer.press("ControlOrMeta+a")
    assert composer.evaluate("e=>e.selectionEnd-e.selectionStart") == len("Черновик")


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
    dialog.get_by_role("combobox", name=re.compile("В какую группу")).click()
    page.get_by_role("option", name="Передача смены · Домодедово", exact=True).click()
    expect(dialog.get_by_text("Участники выбранной группы увидят копию сообщения и его вложений.")).to_be_visible()
    dialog.get_by_role("button", name="Переслать", exact=True).click()
    page.wait_for_url(re.compile(r".*#topics/handover.*region=domodedovo.*message="))
    expect(message.get_by_text("Пересланное сообщение", exact=True)).to_be_visible()
    page.reload()
    expect(message).to_have_count(1)
    expect(message.get_by_text("Пересланное сообщение", exact=True)).to_be_visible()


def header_expenses_and_notifications(page, origin):
    page.goto(origin + "/#support")
    page.get_by_role("button", name="Новое обращение").click()
    form = page.get_by_role("dialog", name="Сообщить о проблеме")
    form.locator("textarea").fill("Тест перехода из уведомлений")
    form.get_by_role("button", name="Отправить обращение", exact=True).click()
    expect(form).to_have_count(0)
    header = page.get_by_role("banner")
    wallet = header.get_by_role("button", name="Открыть мои расходы")
    expect(header.get_by_role("button", name=re.compile("^Уведомления"))).to_have_count(0)
    wallet.click()
    expect(page.get_by_role("heading", name="Мои расходы", exact=True)).to_be_visible()
    expect(wallet).to_have_attribute("aria-current", "page")
    page.go_back()
    expect(page.get_by_role("heading", name="Очередь обращений")).to_be_visible()
    page.goto(origin + "/#settings")
    notices = page.get_by_role("button", name=re.compile("^Уведомления"))
    expect(notices).to_contain_text(re.compile("новых обращений [1-9]"))
    notices.click()
    inbox = page.get_by_role("dialog", name="Уведомления", exact=True)
    inbox.get_by_role("button", name=re.compile("^Новые обращения")).click()
    expect(page.get_by_role("heading", name="Очередь обращений")).to_be_visible()
    page.goto(origin + "/#settings")
    page.get_by_role("button", name=re.compile("^Звук и напоминания")).click()
    expect(page.get_by_role("dialog", name="Настройки сигнала")).to_be_visible()


def verify(browser, origin, agent):
    with browser.new_context(permissions=["clipboard-read", "clipboard-write"]) as context:
        page = context.new_page()
        attachments(page, origin)
        owner_status(page)
        roster(page, origin)
        forward_group_message(page, origin)
        header_expenses_and_notifications(page, origin)
    with browser.new_context(is_mobile=True, has_touch=True, viewport={"width": 393, "height": 852},
                             user_agent=agent) as context:
        page = context.new_page()
        hold_title(page, context, origin)
        private_group_conversation(page, origin, "Проверка состава группы", context.new_cdp_session(page))
    print("Support image file and paste, manual owner status, desktop roster group message forwarding and touch on both chat titles passed", flush=True)
