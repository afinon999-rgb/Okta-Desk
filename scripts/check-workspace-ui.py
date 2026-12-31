"""Compare core staff workflows in web and Android layouts using an isolated database."""
import base64
import contextlib
from datetime import datetime, timedelta, timezone
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import sqlite3
import time
import subprocess
import tempfile

from playwright.sync_api import expect,sync_playwright

ROOT = Path(__file__).resolve().parents[1]
choice_ui = runpy.run_path(str(ROOT / "scripts/check-choice-ui.py"))
android_query = choice_ui["android_query"]
long_press_guard = choice_ui["long_press_guard"]
watch_native_contextmenu = choice_ui["watch_native_contextmenu"]
emit_system_contextmenu = choice_ui["emit_system_contextmenu"]
assert_native_contextmenu = choice_ui["assert_native_contextmenu"]
ANDROID_AGENT = ("Mozilla/5.0 (Linux; Android 13; Pixel 5) AppleWebKit/537.36 "
                 "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36")
OFFICE_FIXTURES = {
    "passive.docx": (
        "UEsDBBQAAAAIAPtFh12T+DSMdwAAAJcAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbD2OQQ7CMAwE"
        "v1L1ikg+kPbCHTjwAStxkKXYjpxQ4Pc0QupxtTujDY9vxbaG24ZmlHC6g/UrMC6zf6slnzS+GKW7"
        "D5d5uqj0PQxomaHWQhE6qfhNktOKsq+yGkNvZ82ZIh78sFXTiK2RPLm4o2EgOQ29X4P///kBUEsD"
        "BBQAAAAIAPtFh13YjCufeAAAAK0AAAALAAAAX3JlbHMvLnJlbHNdjjEOwyAQBL9i8QCfkyJFZFyl"
        "cRvlAwgOg2Q4dFyU5PehcGG7nNVqdscnrkYi5RpiqdMBu9lpxbO7qO71K6hVECl3gGoDJlN7Kpi/"
        "afXEyUhDXoC8jxYfZN8Js8B1GG7A+4VTo5kNLyhafYgduC3um1bBNMLx3R9QSwMEFAAAAAgA+0WH"
        "XYPvTkVSAAAAawAAABEAAAB3b3JkL2RvY3VtZW50LnhtbLMpt0rJTy7NTc0rUajIzckrtiq3VSot"
        "yrMqV7IDyiXlp1SC6AIQUQQiSuwuTLmw78Kui80X9lzYemHvxSYbfZAoiAQqAJJAtUASohPIgBlv"
        "BwBQSwECFAAUAAAACAD7RYddk/g0jHcAAACXAAAAEwAAAAAAAAAAAAAAAAAAAAAAW0NvbnRlbnRf"
        "VHlwZXNdLnhtbFBLAQIUABQAAAAIAPtFh13YjCufeAAAAK0AAAALAAAAAAAAAAAAAAAAAKgAAABf"
        "cmVscy8ucmVsc1BLAQIUABQAAAAIAPtFh12D705FUgAAAGsAAAARAAAAAAAAAAAAAAAAAEkBAAB3"
        "b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAwADALkAAADKAQAAAAA="
    ),
    "passive.xlsx": (
        "UEsDBBQAAAAIAPtFh13kL9i7iQAAABcBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbK2QOw7CMBBE"
        "rxK5RdiiT2jogYILLPZaWLG91noJ4fYkRlBSUU0zn6fpL8+Cdd+fJmQODrszsBwh4aDMHM2DeLwS"
        "jXpOUXUHyoJZ1sigoJQYLEigbKbsNBXMi8sTJ5C6Je+DRUf2npaIroURXL0hSoq6qU4Q8mYtNj/3"
        "m7maJrs/g3z7Pxzm/ccLUEsDBBQAAAAIAPtFh13YiHWFeQAAAKsAAAALAAAAX3JlbHMvLnJlbHNd"
        "jkEOwiAQRa/ScIBOdeHClK7cdGu8ANKhkAJDhjHW28vSunzJz/tvvGM0EihXH0qdDtjNi1Y8LyfV"
        "PT4FtfIi5QpQrcdkak8F856iI05GGvIK5FyweCP7SpgFzsNwAf59+Fs0s+EVRas9wpt4exJtfZMq"
        "mEY4tn0BUEsDBBQAAAAIAPtFh13iZnXNNwAAAEoAAAAPAAAAeGwvd29ya2Jvb2sueG1ssynPL8pO"
        "ys/PtrMpzkhNLSmG0gp5ibmptkoXZl/YcbHxYpOSAljUM8VWyVBJ385GH6ZYH64fAFBLAwQUAAAA"
        "CAD7RYddEZJGuzIAAABJAAAAGAAAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbLMpzy/KLs5ITS2x"
        "swFTLokliXY2RfnldjbJdjZldoZGNvpldjb6QI4+WFQfSZk+QjcAUEsBAhQAFAAAAAgA+0WHXeQv"
        "2LuJAAAAFwEAABMAAAAAAAAAAAAAAAAAAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAAUAAAA"
        "CAD7RYdd2Ih1hXkAAACrAAAACwAAAAAAAAAAAAAAAAC6AAAAX3JlbHMvLnJlbHNQSwECFAAUAAAA"
        "CAD7RYdd4mZ1zTcAAABKAAAADwAAAAAAAAAAAAAAAABcAQAAeGwvd29ya2Jvb2sueG1sUEsBAhQA"
        "FAAAAAgA+0WHXRGSRrsyAAAASQAAABgAAAAAAAAAAAAAAAAAwAEAAHhsL3dvcmtzaGVldHMvc2hl"
        "ZXQxLnhtbFBLBQYAAAAABAAEAP0AAAAoAgAAAAA="
    ),
}


def unsupported_passive_pdf():
    """A readable PDF whose empty name tree intentionally requires a visual copy."""
    content = "BT /F1 18 Tf 40 40 Td (Fallback PDF) Tj ET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R /Names << >> >>",
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
    ]
    document = "%PDF-1.4\n"
    offsets = []
    for number, value in enumerate(objects, 1):
        offsets.append(len(document.encode()))
        document += f"{number} 0 obj\n{value}\nendobj\n"
    xref = len(document.encode())
    document += "xref\n0 6\n0000000000 65535 f \n"
    document += "".join(f"{offset:010d} 00000 n \n" for offset in offsets)
    document += f"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    return document.encode()


@contextlib.contextmanager
def office_fixtures():
    with tempfile.TemporaryDirectory(prefix="okta-office-fixtures-") as directory:
        root = Path(directory)
        for name, encoded in OFFICE_FIXTURES.items():
            (root / name).write_bytes(base64.b64decode(encoded, validate=True))
        (root / "fallback.pdf").write_bytes(unsupported_passive_pdf())
        yield root


@contextlib.contextmanager
def staff_preview(as_owner=True, clock_file=None, with_roster=False, roster_names=("Тестовая Смена",), chat_colleagues=False, prepare=None, clock_start=None, push_preview_fixture=False):
    with tempfile.TemporaryDirectory(prefix="okta-desk-ui-") as runtime:
        command = ["node", "scripts/preview.mjs", "--host", "127.0.0.1",
                   "--port", "0", "--runtime-dir", runtime]
        if push_preview_fixture:
            # This preload affects only this temporary local process and DB.
            # It injects a synthetic signing binding and blocks provider traffic.
            preload = Path(runtime) / "push-preview-fixture.mjs"
            preload.write_text("import worker from " + json.dumps((ROOT / "dist/server/index.js").as_uri()) + ";\n"
                               "import {installFixtureWorker} from " + json.dumps((ROOT / "scripts/push-preview-fixture.mjs").as_uri()) + ";\n"
                               "installFixtureWorker(worker);\n")
            command[1:1] = ["--import", preload.resolve().as_uri()]
        if clock_file is not None:
            clock = Path(runtime) / "poker-clock.mjs"
            clock.write_text("import {readFileSync} from 'node:fs';\n"
                             f"Date.now = () => Number(readFileSync({json.dumps(str(clock_file))}, 'utf8'));\n")
            command[1:1] = ["--import", clock.resolve().as_uri()]
        elif clock_start is not None:
            clock = Path(runtime) / "poker-running-clock.mjs"
            clock.write_text(f"const realNow=Date.now.bind(Date), started=realNow();\nDate.now=()=>{clock_start}+realNow()-started;\n")
            command[1:1] = ["--import", clock.resolve().as_uri()]
        process = subprocess.Popen(command, cwd=ROOT, env={**os.environ, "DESK_PREVIEW_OWNER": "1" if as_owner else "0"},
                                   stdout=subprocess.PIPE, text=True)
        try:
            address = process.stdout.readline().strip()
            match = re.fullmatch(r"Preview listening on 127\.0\.0\.1:(\d+)", address)
            if not match:
                raise RuntimeError("Local preview did not start: " + address)
            port = int(match[1])
            origin = f"http://127.0.0.1:{port}"
            if not as_owner:
                yield origin
                return
            form = {"format": "brew", "role": "barista", "email": "manager@coffee.test",
                    "phone": "+79990000000", "full_name": "Тестовый Профиль", "birth_date": "1996-02-29",
                    "gender": "female", "workplace": "kirova"}
            with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=15)) as connection:
                connection.request("POST", "/api/format/choose", body=json.dumps(form),
                             headers={"Content-Type": "application/json", "Origin": origin})
                reply = connection.getresponse()
                assert reply.status == 200 and json.load(reply)["format"] == "brew"
            if chat_colleagues:
                with contextlib.closing(sqlite3.connect(Path(runtime) / "preview.sqlite")) as db, db:
                    for member_id, name in (("chat-alpha", "Коллега Альфа"), ("chat-beta", "Коллега Бета")):
                        db.execute("""INSERT INTO members(id,name,role,joined_at,home_format,active_format,role_confirmed)
                                      VALUES(?,?,'barista',1,'brew','brew',1)""", (member_id, name))
                        db.execute("""INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,approval_status)
                                      VALUES(?,?,?,'2000-01-01','male','approved')""", (member_id, member_id+"@example.test", name))
            if with_roster:
                subprocess.run(["node", "--input-type=module", "-e", """
                    import {database} from './scripts/local-db.mjs';
                    import {cafeDay,dayDelta} from './src/shared.js';
                    import {publishProjection} from './src/server/schedule-projection.js';
                    const db=database(process.argv[1]);
                    const rows=JSON.parse(process.argv[2]).flatMap(name=>[-14,0,14].flatMap(offset=>['bar','kitchen'].map(area=>({
                      branch:'kirova',day:dayDelta(cafeDay(),offset),area,code:area==='bar'?'У':'1',name
                    }))));
                    try { await publishProjection(db,{expectedRevision:0,rows}); } finally { db.close(); }
                """, str(Path(runtime) / "preview.sqlite"), json.dumps(roster_names)], cwd=ROOT, check=True)
            if prepare:
                prepare(Path(runtime) / "preview.sqlite")
            yield origin
        finally:
            process.terminate()
            process.wait(timeout=10)


def action_layouts(browser, origin):
    with browser.new_context(viewport={"width": 320, "height": 668}, is_mobile=True, has_touch=True,
                             locale="ru-RU", reduced_motion="reduce", service_workers="block") as context:
        page = context.new_page()
        page.goto(origin + "/#materials/breakage")
        for command, title, action in [("Приход", "Приход посуды", "Добавить приход"),
                                       ("Записать бой", "Бой посуды", "Сохранить")]:
            page.get_by_role("button", name=command, exact=True).click()
            dialog = page.get_by_role("dialog", name=title, exact=True)
            cancel = dialog.get_by_role("button", name="Отмена")
            primary = dialog.get_by_role("button", name=action, exact=True)
            primary.wait_for()
            a, b = cancel.bounding_box(), primary.bounding_box()
            assert min(a["height"], b["height"]) >= 44
            assert max(b["x"] - a["x"] - a["width"], b["y"] - a["y"] - a["height"]) >= 10
            cancel.click()
            expect(dialog).to_have_count(0)

        page.route("**/api/account/contact-directory", lambda route: route.fulfill(json={"members": [
            {"id": "one", "name": "Иван"}, {"id": "two", "name": "Анна Петрова"}]}))
        page.goto(origin + "/#team")
        initials = page.locator(".staff-directory-row .avatar")
        expect(initials).to_have_text(["И", "АП"])
        assert initials.evaluate_all("""items => items.every(el => {
          const r = el.getBoundingClientRect(), text = document.createRange();
          text.selectNodeContents(el);
          const t = text.getBoundingClientRect();
          return Math.abs(t.top + t.bottom - r.top - r.bottom) < 5 &&
            Math.abs(t.left + t.right - r.left - r.right) < 5;
        })""")

        page.goto(origin + "/#team/applications")
        statuses = page.get_by_role("group", name="Статус заявки")
        expect(statuses.get_by_role("button")).to_have_count(2)
        for label in ["Отклонённые", "Новые", "Подготовленные письма"]:
            if label == "Подготовленные письма":
                page.route("**/api/staff/applications", lambda route: route.fulfill(json={
                    "email_requests": [{"status": "issued", "id": "example", "purpose": "reset"}]}))
                page.locator(".approval-list").get_by_role("button", name="Обновить").click()
            statuses.get_by_role("button", name=label, exact=True).tap()
            expect(statuses.locator("button[aria-pressed=true]")).to_have_text(label)
            expect(statuses.locator("svg:visible")).to_have_count(1)
            assert statuses.locator("button[aria-pressed=true]").evaluate(
                "el => getComputedStyle(el).backgroundImage.includes('linear-gradient')")
            assert statuses.evaluate("el => el.scrollWidth <= el.clientWidth + 1")

        page.goto(origin + "/#topics/lead:brew:news")
        compose = page.get_by_placeholder("Объявление…")
        compose.fill("Черновик")
        expect(page.get_by_text("Вся команда · оба региона", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="Опубликовать объявление")).to_be_enabled()
        page.goto(origin + "/#topics/announcements")
        expect(page.locator(".chat-readonly")).to_be_visible()
        expect(page.locator(".announcement-audience")).to_have_count(0)

        page.set_viewport_size({"width": 320, "height": 378})
        page.goto(origin + "/#invoices")
        page.get_by_role("button", name="Загрузить накладную", exact=True).click()
        dialog = page.get_by_role("dialog", name="Загрузить накладную")
        fields = dialog.locator(".invoice-fields")
        fields.evaluate("el => el.scrollTop = el.scrollHeight")
        assert fields.evaluate("el => el.scrollTop > 0")
        for label in ["Закрыть", "Отмена", "Сохранить"]:
            expect(dialog.get_by_role("button", name=label, exact=True)).to_be_in_viewport(ratio=1)

    with browser.new_context(viewport={"width": 1440, "height": 900}, has_touch=False,
                             locale="ru-RU", service_workers="block") as context:
        page = context.new_page()
        page.goto(origin + "/#team/applications")
        statuses = page.get_by_role("group", name="Статус заявки")
        assert page.evaluate("matchMedia('(hover:hover) and (pointer:fine)').matches")
        surface = """el => {
            const style = getComputedStyle(el);
            return [style.backgroundImage, style.backgroundColor, style.color];
        }"""
        for label in ["Отклонённые", "Новые"]:
            button = statuses.get_by_role("button", name=label, exact=True)
            button.click()
            expect(button).to_have_attribute("aria-pressed", "true")
            assert button.evaluate("el => el.matches(':hover')")
            hovered = button.evaluate(surface)
            assert "linear-gradient" in hovered[0]
            page.mouse.move(0, 0)
            assert button.evaluate(surface) == hovered


def workspace(page, origin, android_code=None):
    dimensions = {}
    query = android_query(android_code)
    page.goto(origin + "/" + query, wait_until="domcontentloaded")
    page.locator(".page-overview .board-grid").wait_for()
    offer = page.get_by_role("button", name="Не сейчас", exact=True)
    if offer.is_visible():
        offer.click()

    def capture(name, control):
        control.wait_for()
        # The existing main element changes layout between chat and the next route.
        # Measure the frame shown to the user after the new page has painted.
        page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        assert page.locator("main > .page-heading").count() == 1, name
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), name
        rect = control.bounding_box()
        assert rect and rect["width"] > 0 and rect["height"] > 0, name
        assert rect["x"] >= -1 and rect["x"] + rect["width"] <= page.evaluate("innerWidth") + 1, name
        dimensions[name] = (round(rect["width"]), round(rect["height"]))

    def tab(label):
        nav = page.locator("nav.mobile-nav:visible, nav.desktop-nav:visible")
        nav.get_by_role("button", name=label, exact=True).click()

    capture("Профиль", page.get_by_role("banner").get_by_role("button", name="Профиль · "))
    expect(page.get_by_role("banner").get_by_role("button", name="Поиск по кофейне", exact=True)).to_have_count(0)
    long_press_guard(page)
    panels = page.locator(".board-grid > section")
    for index, name in enumerate(("Новости", "Мои задачи", "Мои записи")):
        panel = panels.nth(index)
        panel.get_by_role("heading", name=name, exact=True).wait_for()
        capture(name, panel)
    panels.nth(2).get_by_role("button", name="Добавить запись").click()
    editor = page.get_by_role("dialog", name="Новая запись")
    editor.get_by_role("textbox", name="Моя запись").wait_for()
    editor.get_by_role("button", name="Закрыть").click()
    panels.nth(2).wait_for()

    tab("Чат")
    modes = page.get_by_role("navigation", name="Виды переписок")
    def check_chat_index():
        # No conversation means no empty second pane, even on a laptop.
        layout = page.locator(".chat-layout.no-chat")
        expect(layout.locator(":scope > .room-list")).to_be_visible()
        assert layout.evaluate("""box => {
            const list=box.querySelector(':scope > .room-list');
            return Math.abs(list.offsetWidth-box.clientWidth)<=1 && box.scrollWidth<=box.clientWidth+1;
        }""")

    capture("Папки чата", modes)
    check_chat_index()
    modes.get_by_role("button", name="Чат руководства").click()
    page.get_by_role("complementary", name="Темы руководства").wait_for()
    check_chat_index()
    actions = page.get_by_role("button", name="Действия чата", exact=True)
    compact = actions.is_visible()
    menu = page.get_by_role("dialog", name="Действия чата", exact=True)
    filters = page.get_by_role("button", name="Фильтры тем", exact=True)
    if not page.get_by_role("combobox", name="Раздел чата, Все разделы", exact=True).is_visible():
        if compact:
            actions.click()
        filters.click()
    if compact:
        actions.click()
    expect(filters).to_have_attribute("aria-expanded", "true")
    if compact:
        menu.get_by_role("button", name="Закрыть", exact=True).click()
    expect(page.get_by_role("combobox", name="Раздел чата, Все разделы", exact=True)).to_be_visible()
    search = page.get_by_placeholder("Поиск чатов" if compact else "Тема или сообщение", exact=True)
    search.fill("проверка")
    assert search.input_value() == "проверка"
    capture("Поиск руководства", search)
    page.get_by_role("button", name="Найти по истории", exact=True).click()
    history = page.get_by_role("dialog", name="Поиск по истории чатов", exact=True)
    expect(history.get_by_placeholder("Тема или сообщение", exact=True)).to_have_value("проверка")
    history.get_by_role("button", name="Закрыть", exact=True).click()
    modes.get_by_role("button", name="Личные").click()
    modes.get_by_role("button", name="Личные", pressed=True).wait_for()
    check_chat_index()
    direct = page.get_by_placeholder("Поиск чатов" if compact else "Имя или сообщение", exact=True)
    expect(page.get_by_role("button", name="Фильтры тем", exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="Найти по истории", exact=True)).to_be_visible()
    direct.fill("проверка")
    expect(direct).to_have_value("проверка")
    capture("Личные сообщения", direct)
    if compact:
        actions.click()
        expect(menu.get_by_role("button", name="Фильтры тем", exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="Написать коллеге").get_by_text("Написать")).to_be_visible()
    expect(page.get_by_role("button", name="Новая группа", exact=True)).to_be_visible()
    if compact:
        menu.get_by_role("button", name="Закрыть", exact=True).click()
    page.get_by_role("button", name="Найти по истории", exact=True).click()
    expect(history.get_by_placeholder("Имя или сообщение", exact=True)).to_have_value("проверка")
    history.get_by_role("button", name="Закрыть", exact=True).click()

    tab("Материалы")
    sections = page.get_by_role("navigation", name="Разделы материалов")
    expect(sections.get_by_role("button", name="График смен", exact=True)).to_have_attribute("aria-current", "page")
    expect(page.get_by_role("group", name="Направление графика")).to_be_visible()
    assert "#materials/schedule" in page.url
    sections.get_by_role("button", name="ТК и Обучение", exact=True).click()
    directory = page.get_by_role("navigation", name="Каталог техкарт")
    capture("Техкарты", directory)
    long_press_guard(page)
    for section in ("Кухня", "Бар · Москва", "Бар · КМВ"):
        assert directory.get_by_role("button", name=section, exact=True).is_visible()
    directory.get_by_role("button", name="Кухня", exact=True).click()
    page.get_by_role("heading", name="Техкарты · Кухня", exact=True).wait_for()
    assert page.url.endswith("#materials/recipes/kitchen")
    tab("Материалы")
    sections = page.get_by_role("navigation", name="Разделы материалов")
    expect(sections.get_by_role("button", name="График смен", exact=True)).to_have_attribute("aria-current", "page")
    expect(page.get_by_role("group", name="Направление графика")).to_be_visible()
    assert "#materials/schedule" in page.url
    assert sections.get_by_role("button").all_text_contents() == [
        "ТК и Обучение", "Инструкции и чек-листы", "График смен", "Должностные", "Бой посуды"]
    sections.get_by_role("button", name="ТК и Обучение", exact=True).click()
    library = page.get_by_role("group", name="ТК и Обучение")
    library.get_by_role("button", name="Обучение", exact=True).click()
    page.get_by_role("group", name="Направление обучения").get_by_role("button", name="Кухня").click()
    assert page.url.endswith("#materials/training/kitchen")
    page.get_by_role("button", name="Добавить урок", exact=True).click()
    lesson = page.get_by_role("dialog", name="Добавить урок")
    lesson_title = f"Проверка документов {page.viewport_size['width']} {android_code or 'web'}"
    lesson.get_by_label("Название урока").fill(lesson_title)
    lesson.get_by_role("button", name="Добавить таблицу", exact=True).click()
    for row, column, value in ((1, 1, "Товар"), (1, 2, "Количество"), (2, 1, "Чашка"), (2, 2, "2")):
        lesson.get_by_label(f"Строка {row}, столбец {column}", exact=True).fill(value)
    picker = lesson.get_by_label("Выбрать файлы")
    assert ".docx" in picker.get_attribute("accept") and ".xlsx" in picker.get_attribute("accept")
    with office_fixtures() as fixtures:
        picker.set_input_files([
            str(fixtures / "passive.docx"),
            str(fixtures / "passive.xlsx"),
            str(fixtures / "fallback.pdf"),
        ])
        lesson.get_by_text("Фото, PDF, DOCX и XLSX", exact=False).wait_for()
        lesson.get_by_role("button", name="Опубликовать урок", exact=True).click()
        created_lesson = page.locator("article.collection-entry").filter(
            has=page.get_by_role("heading", name=lesson_title, exact=True))
        created_lesson.wait_for()
        created_lesson.get_by_role("link", name="Скачать Word DOCX", exact=True).wait_for()
        created_lesson.get_by_text("fallback — копия.pdf", exact=False).wait_for()
        created_lesson.get_by_role("link", name="Открыть PDF", exact=True).wait_for()
        assert created_lesson.get_by_role("table", name="Таблица материала").get_by_role("columnheader").all_text_contents() == ["Товар", "Количество"]
        with page.expect_download() as downloaded:
            created_lesson.get_by_role("link", name="Скачать Excel XLSX", exact=True).click()
        assert downloaded.value.suggested_filename == "passive.xlsx"
        capture("Документы в обучении", created_lesson)
    sections.get_by_role("button", name="Инструкции и чек-листы").click()
    direction = page.get_by_role("group", name="Направление документов")
    for department in ["Бар", "Кухня"]:
        direction.get_by_role("button", name=department).click()
        direction.get_by_role("button", name=department, pressed=True).wait_for()
    page.get_by_role("group", name="Вид документа").get_by_role("button", name="Чек-листы").click()
    direction.get_by_role("button", name="Кухня", pressed=True).wait_for()
    sections.get_by_role("button", name="График смен").click()
    teams = page.get_by_role("group", name="Направление графика")
    teams.get_by_role("button", name="Бар", exact=True).click()
    assert teams.get_by_role("button", name="Бар", exact=True).get_attribute("aria-pressed") == "true"
    selector = page.get_by_role("combobox", name=re.compile("^Точка для графика"))
    selector.click()
    locations = page.get_by_role("dialog", name="Точка для графика")
    capture("Выбор точки графика", locations)
    locations.get_by_role("button", name="Закрыть список").click()

    tab("Дневник")
    page.get_by_role("navigation", name="Разделы дневника").locator('button[aria-current="page"]').filter(has_text="Мои записи").wait_for()
    page.get_by_role("navigation", name="Разделы дневника").get_by_role("button", name="Задачи смены").click()
    venues = page.get_by_role("group", name="Точка для задач")
    capture("Выбор точки задач", venues)
    venues.get_by_role("button", name=re.compile("Кирова")).click()
    shifts = page.locator(".task-shift")
    shifts.nth(1).wait_for()
    assert shifts.count() == 2
    capture("Смена", shifts.first)

    tab("Разделы")
    links = page.get_by_role("navigation", name="Рабочие разделы")
    capture("Разделы", links)
    links.get_by_role("button", name=re.compile("Настройки")).click()
    capture("Настройки", page.locator(".page-settings h1"))

    page.get_by_role("button", name=re.compile("^Боты и токены")).click()
    summary = page.locator(".grant-feedback.section-intro")
    height = summary.evaluate("el => el.getBoundingClientRect().height")
    page.get_by_role("button", name="Выдать доступ", exact=True).click()
    grant = page.get_by_role("dialog", name="Выдать доступ")
    assert not grant.get_by_role("checkbox", name=re.compile("Читать обращения")).count()
    purpose = grant.get_by_role("combobox", name=re.compile("^Назначение доступа"))
    purpose.click()
    page.get_by_role("option", name="Технический помощник по обращениям", exact=True).click()
    read = grant.get_by_role("checkbox", name=re.compile("^Читать обращения"))
    reply = grant.get_by_role("checkbox", name=re.compile("^Обрабатывать обращения"))
    assert read.is_checked() and read.is_disabled() and not reply.is_checked()
    assert not grant.get_by_role("checkbox", name="Читать общие темы и сообщения").count()
    reply.check()
    with page.expect_response(lambda response: response.url == origin + "/api/grants/request") as sent:
        grant.get_by_role("button", name="Выдать доступ", exact=True).click()
    assert sent.value.ok, sent.value.status
    assert sorted(sent.value.request.post_data_json["scopes"]) == ["support.manage", "support.read"]
    grant.wait_for(state="hidden")
    status = summary.locator('[role=status][aria-atomic=true]')
    expect(status).to_have_text("Разрешение сохранено")
    expect(status).to_be_visible()
    assert abs(summary.evaluate("el => el.getBoundingClientRect().height") - height) < 1
    assert not page.locator(".toast").filter(has_text="Разрешение сохранено").count()
    return dimensions


def verify_poker_table_chat(browser, android_code):
    options = {"viewport": {"width": 320 if android_code else 1024, "height": 568 if android_code else 768},
               "is_mobile": bool(android_code), "has_touch": bool(android_code), "locale": "ru-RU",
               "color_scheme": "dark" if android_code else "light"}
    if android_code:
        options["user_agent"] = ANDROID_AGENT
    probe = """
        window.__tableChimes = 0;
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
            if (String(key).includes('/last-poker-table-')) window.__tableChimes++;
            return originalSetItem.call(this, key, value);
        };
    """
    with staff_preview(clock_start=int(datetime.fromisoformat("2028-02-14T12:00:00+03:00").timestamp()*1000)) as origin, browser.new_context(**options) as owner, routed_device(browser, **options) as employee:
        approved_employee(owner, employee, origin)
        owner.add_init_script(probe)
        employee.add_init_script(probe)
        manager, staff = owner.new_page(), employee.new_page()
        errors = []
        for page in (manager, staff):
            page.set_default_timeout(15000)
            page.on("pageerror", lambda error: errors.append(str(error)))

        def open_table(page):
            page.goto(origin + "/" + android_query(android_code) + "#poker?table=2")
            page.get_by_role("region", name="Стол 2", exact=True).wait_for()
            offer = page.get_by_role("button", name="Не сейчас", exact=True)
            if offer.is_visible():
                offer.click()
            page.locator(".pk-join").click()
            page.get_by_role("button", name="Чат стола", exact=True).wait_for()
            page.get_by_role("button", name="Чат стола", exact=True).click()
            return page.get_by_role("dialog", name="Чат стола 2", exact=True)

        def chimes(page):
            return page.evaluate("window.__tableChimes")

        def api_chat(page, text, request_id=None):
            result = page.evaluate("""async ({text, requestId}) => {
                const response = await fetch('/api/poker', {
                    method: 'POST', credentials: 'same-origin',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({command: 'chat', table: 2, text,
                                          requestId: requestId || crypto.randomUUID()})
                });
                await response.json();
                return {ok: response.ok, status: response.status};
            }""", {"text": text, "requestId": request_id})
            assert result["ok"], result

        staff_commands = []
        def capture_staff_command(request):
            if request.method == "POST" and request.url == origin + "/api/poker":
                body = request.post_data_json
                if body.get("command") == "chat":
                    staff_commands.append(body)
        staff.on("request", capture_staff_command)

        manager_dialog = open_table(manager)
        composer = manager_dialog.get_by_role("textbox", name="Сообщение", exact=True)
        assert composer.evaluate("el => el.tagName") == "TEXTAREA"
        assert composer.get_attribute("maxlength") == "400"
        composer.fill("Первая строка")
        composer.press("Shift+Enter")
        composer.press_sequentially("Вторая строка")
        expect(composer).to_have_value("Первая строка\nВторая строка")
        composer.dispatch_event("keydown", {"key": "Enter", "code": "Enter", "isComposing": True,
                                             "bubbles": True, "cancelable": True})
        assert manager_dialog.locator(".pk-chat-log li").count() == 0
        composer.press("Enter")
        manager_dialog.locator(".pk-chat-log p").filter(has_text="Первая строка").wait_for()
        expect(composer).to_have_value("")
        assert chimes(manager) == 0  # Own messages never chime.

        staff_dialog = open_table(staff)
        staff_dialog.locator(".pk-chat-log p").filter(has_text="Первая строка").wait_for()
        staff.wait_for_timeout(1400)
        assert chimes(staff) == 0  # Existing backlog is silent.
        staff_composer = staff_dialog.get_by_role("textbox", name="Сообщение", exact=True)
        staff_composer.fill("Сообщение коллеги")
        staff_composer.press("Enter")
        staff_dialog.locator(".pk-chat-log p").filter(has_text="Сообщение коллеги").wait_for()
        assert chimes(staff) == 0
        assert staff_commands and staff_commands[-1]["text"] == "Сообщение коллеги"
        manager.bring_to_front()
        manager_dialog.locator(".pk-chat-log p").filter(has_text="Сообщение коллеги").wait_for()
        manager.wait_for_function("window.__tableChimes === 1")

        # The server accepts an idempotent retry without creating a second message or sound.
        api_chat(staff, staff_commands[-1]["text"], staff_commands[-1]["requestId"])
        manager.wait_for_timeout(2800)
        assert manager_dialog.locator(".pk-chat-log p").filter(has_text="Сообщение коллеги").count() == 1
        assert chimes(manager) == 1

        # Twelve messages arriving in one poll produce one sound even while the dialog is closed.
        manager_dialog.get_by_role("button", name="Закрыть", exact=True).click()
        manager_dialog.wait_for(state="hidden")
        owner.set_offline(True)
        for index in range(12):
            api_chat(staff, f"Пакетное сообщение {index + 1}")
        owner.set_offline(False)
        manager.bring_to_front()
        manager.wait_for_function("window.__tableChimes === 2")
        manager.wait_for_timeout(1400)
        assert chimes(manager) == 2
        manager.get_by_role("button", name="Чат стола", exact=True).click()
        manager_dialog = manager.get_by_role("dialog", name="Чат стола 2", exact=True)
        log = manager_dialog.locator(".pk-chat-log")
        log.locator("p").filter(has_text="Пакетное сообщение 12").wait_for()
        assert log.evaluate("el => el.scrollHeight - el.scrollTop - el.clientHeight") < 5

        # Reading older messages disables auto-follow; a new incoming message does not jump the log.
        log.evaluate("el => { el.scrollTop = 0; }")
        manager.wait_for_timeout(100)
        api_chat(staff, "После прокрутки")
        log.locator("p").filter(has_text="После прокрутки").wait_for()
        manager.wait_for_function("window.__tableChimes === 3")
        assert log.evaluate("el => el.scrollTop") < 5

        # A delayed own send must not erase a newer draft; success restores auto-follow.
        held = []
        def hold_own_send(route):
            if route.request.method == "POST":
                body = route.request.post_data_json
                if body.get("command") == "chat":
                    held.append(route)
                    return
            route.continue_()
        owner.route(origin + "/api/poker", hold_own_send)
        composer = manager_dialog.get_by_role("textbox", name="Сообщение", exact=True)
        composer.fill("Собственное после прокрутки")
        with manager.expect_request(lambda request: request.method == "POST" and request.url == origin + "/api/poker"):
            composer.press("Enter")
        send_button = manager_dialog.get_by_role("button", name="Отправить в чат стола", exact=True)
        expect(send_button).to_be_disabled()
        assert len(held) == 1
        composer.fill("Несохранённый новый черновик")
        held.pop().continue_()
        owner.unroute(origin + "/api/poker", hold_own_send)
        log.locator("p").filter(has_text="Собственное после прокрутки").wait_for()
        expect(composer).to_have_value("Несохранённый новый черновик")
        expect(send_button).to_be_enabled()
        assert chimes(manager) == 3
        assert log.evaluate("el => el.scrollHeight - el.scrollTop - el.clientHeight") < 5

        assert manager_dialog.locator(".pk-chat-log li").first.evaluate("el => getComputedStyle(el).borderBottomWidth") == "0px"
        bounds = send_button.bounding_box()
        assert bounds and bounds["width"] >= 44 and bounds["height"] >= 44
        dialog_bounds = manager_dialog.bounding_box()
        assert dialog_bounds and dialog_bounds["x"] >= -1
        assert dialog_bounds["x"] + dialog_bounds["width"] <= manager.evaluate("innerWidth") + 1
        assert manager.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert not errors, errors
    print(f"{'Android' if android_code else 'Web'}: two-player table chat, multiline composer, deduplicated sound and scroll/follow pass", flush=True)


def verify_poker_invite_route(browser, android_code):
    def seed_rating(database):
        day = "2028-02-14"
        with contextlib.closing(sqlite3.connect(database)) as db, db:
            for member_id in ("preview-manager", "chat-alpha", "chat-beta"):
                db.execute("""INSERT OR IGNORE INTO poker_wallets(member_id,balance,daily_day)
                              VALUES(?,1500,?)""", (member_id, day))
            db.executemany("INSERT INTO poker_achievement_days(member_id,day,wins,net_chips) VALUES(?,?,?,?)", [
                ("preview-manager", day, 2, -40),
                ("chat-alpha", day, 4, 160),
                ("chat-beta", day, 4, 320),
            ])

    with staff_preview(chat_colleagues=True, prepare=seed_rating, clock_start=int(datetime.fromisoformat("2028-02-14T12:00:00+03:00").timestamp()*1000)) as origin, browser.new_context(
            user_agent=ANDROID_AGENT if android_code else None,
            viewport={"width": 390 if android_code else 1024, "height": 844},
            is_mobile=bool(android_code), has_touch=bool(android_code), locale="ru-RU") as context:
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        query = android_query(android_code)
        page.goto(origin + "/" + query + "#poker?table=2")
        page.get_by_role("region", name="Стол 2", exact=True).wait_for()
        offer = page.get_by_role("button", name="Не сейчас", exact=True)
        if offer.is_visible():
            offer.click()
        assert page.locator(".pk-invite").count() == 0
        page.get_by_role("button", name="Правила покера", exact=True).click()
        rules = page.get_by_role("dialog", name="Как играть", exact=True)
        rules.get_by_text(re.compile("блайнды начинаются с 40 и 80")).wait_for()
        rules.get_by_text(re.compile("В тренировке блайнды остаются 10 и 20")).wait_for()
        rules.get_by_role("button", name="Закрыть", exact=True).click()
        page.locator(".pk-join").click()
        page.get_by_text("Блайнды 40 / 80", exact=True).wait_for()
        invite = page.get_by_role("button", name="Пригласить", exact=True)
        invite.wait_for()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        # The isolated preview intentionally has no Web Push keys. A provider
        # failure must remain visible instead of looking like a successful invite.
        invite.click()
        page.get_by_text("Системные уведомления недоступны.", exact=True).wait_for()
        page.get_by_role("region", name="Стол 2", exact=True).wait_for()
        page.get_by_role("button", name="Все столы", exact=True).click()
        page.get_by_role("region", name="Игровые столы", exact=True).wait_for()
        rating = page.locator(".pk-rating li")
        assert rating.count() == 3
        assert "Коллега Бета" in rating.nth(0).inner_text() and "+320" in rating.nth(0).inner_text()
        assert "Коллега Альфа" in rating.nth(1).inner_text() and "+160" in rating.nth(1).inner_text()
        mine = page.locator(".pk-rating li.mine")
        assert mine.count() == 1 and "Вы" in mine.inner_text() and "-40" in mine.inner_text()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert not errors, errors
    print(f"{'Android' if android_code else 'Web'}: poker route, 40/80 blinds, rules, rating and seated-only invitation controls pass", flush=True)


def verify_poker_midnight(browser, android_code):
    midnight = int(datetime.fromisoformat("2028-02-29T00:00:00+03:00").timestamp() * 1000)
    pause = midnight - 900_000
    with tempfile.TemporaryDirectory() as work:
        clock = Path(work) / "server-time"
        clock.write_text(str(pause - 90_000))
        with staff_preview(clock_file=clock) as origin, browser.new_context(
                user_agent=ANDROID_AGENT if android_code else None,
                viewport={"width": 390 if android_code else 1024, "height": 844},
                is_mobile=bool(android_code), has_touch=bool(android_code), locale="ru-RU") as context:
            page = context.new_page()
            page.clock.install(time=datetime.fromtimestamp((pause - 90_000)/1000, tz=timezone.utc))
            page.goto(origin + "/" + android_query(android_code))
            page.locator(".board-grid").wait_for()
            page.evaluate("location.hash = 'poker'")
            page.get_by_role("region", name="Игровые столы", exact=True).wait_for()
            if android_code:
                page.get_by_role("button", name=re.compile("Стол 1")).click()
                page.get_by_role("region", name="Стол 1", exact=True).wait_for()
            # The already-open screen must stop even if it cannot complete its next poll.
            context.set_offline(True)
            clock.write_text(str(pause))
            page.clock.fast_forward(90_200)
            page.get_by_role("heading", name="Дилер отошел в туалет", exact=True).wait_for()
            assert not page.locator(".pk-room, .pk-tables, .pk-training").count()
            # Reconnect during the break and check that the server schedules the reopening.
            # Chromium emits online on reconnect. A second event can cancel the first response.
            with page.expect_response(lambda r: "/api/poker" in r.url) as reply:
                context.set_offline(False)
            game = json.loads(reply.value.body())
            assert game["paused"]
            clock.write_text(str(midnight))
            page.clock.fast_forward(901_000)
            page.locator(".pk-room, .pk-tables").wait_for()
            assert page.evaluate("fetch('/api/poker').then(r => r.json()).then(game => game.wallet)") == 0
            if page.locator(".pk-wallet-number").is_visible():
                assert page.locator(".pk-wallet-number").inner_text() == "0"
            else:
                assert page.locator(".pk-join").is_disabled()
            print(f"{'Android' if android_code else 'Web'}: open game pauses at 23:45 and reopens with zero chips at Moscow midnight", flush=True)


@contextlib.contextmanager
def routed_device(browser, **options):
    with browser.new_context(**options) as context:
        try:
            yield context
        finally:
            # Once assertions finish, ignore only errors from polling handlers being torn down.
            context.unroute_all(behavior="ignoreErrors")


def approved_employee(owner, employee, origin):
    import uuid
    headers = {"origin": origin}
    email = uuid.uuid4().hex + "@example.test"
    form = {"email": email, "password": "test-letter-session", "role": "barista", "format": "brew",
            "workplace": "kirova", "phone": "+79990000000", "full_name": "Проверочный Сотрудник", "gender": "female", "birth_date": "1996-02-29"}
    assert employee.request.post(origin + "/api/auth/apply", headers=headers, data=form).ok
    login = employee.request.post(origin + "/api/auth/login", headers=headers, data={"email": email, "password": form["password"]})
    assert login.ok
    # Forward the HTTPS-only session cookie inside this loopback HTTP fixture.
    session = login.headers["set-cookie"].split(";", 1)[0]
    def local_device(context):
        def authenticated(route):
            forwarded = {**route.request.headers, "cookie": session}
            response = route.fetch(headers=forwarded, max_redirects=0)
            # Playwright cannot fulfill a 304. Only this loopback GET proxy reads
            # the full real representation without validators for its transport.
            # A changed authorization still passes through as the server returned it.
            validators = {"if-none-match", "if-modified-since"}
            if (origin.startswith("http://127.0.0.1:") and route.request.method == "GET"
                    and response.status == 304 and any(name.lower() in validators for name in forwarded)):
                response.dispose()
                forwarded = {name: value for name, value in forwarded.items() if name.lower() not in validators}
                response = route.fetch(headers=forwarded, max_redirects=0)
                assert response.status != 304, "Unconditional local GET returned 304"
            route.fulfill(response=response)
        context.route(origin + "/api/**", authenticated)
    local_device(employee)
    identity = employee.request.get(origin + "/api/state", headers={"cookie": session}).json()["viewer"]
    assert not identity["staff_access"] and not identity["is_owner"]
    assert owner.request.post(origin + "/api/staff/email-decision", headers=headers,
                              data={"id": identity["id"], "status": "approved", "role": "barista", "format": "brew"}).ok
    return local_device, form


def conditional_thread_reads(browser, origin):
    """Exercise real browser 304 responses without the employee route proxy."""
    import uuid
    assert origin.startswith("http://127.0.0.1:")
    with browser.new_context(service_workers="block") as context:
        def send(body):
            response = context.request.post(origin + "/api/message?region=kmv", headers={"origin": origin},
                                            data={"token": str(uuid.uuid4()), "topic_id": "handover", "body": body})
            assert response.ok, response.text()
            return response.json()["seq"]
        first = send("Проверка условного чтения")
        page = context.new_page()
        # This static page starts no application polls or receipt writes.
        page.goto(origin + "/privacy.html", wait_until="domcontentloaded")
        initial = page.evaluate("""async () => {
            const path='/api/thread?region=kmv&id=handover';
            const response=await fetch(path,{cache:'no-store'}), value=await response.json();
            const etag=response.headers.get('etag');
            const same=await fetch(path,{cache:'no-store',headers:{'If-None-Match':etag}});
            return {status:response.status,etag,seqs:value.messages.map(row=>row.seq),
                same:same.status,body:await same.text(),sameEtag:same.headers.get('etag')};
        }""")
        assert initial["status"] == 200 and initial["etag"] and first in initial["seqs"], initial
        assert initial["same"] == 304 and initial["body"] == "" and initial["sameEtag"] == initial["etag"], initial
        second = send("Изменение после условного чтения")
        changed = page.evaluate("""async etag => {
            const response=await fetch('/api/thread?region=kmv&id=handover',
                {cache:'no-store',headers:{'If-None-Match':etag}});
            const value=await response.json();
            return {status:response.status,etag:response.headers.get('etag'),seqs:value.messages.map(row=>row.seq)};
        }""", initial["etag"])
        assert changed["status"] == 200 and changed["etag"] != initial["etag"], changed
        assert first in changed["seqs"] and second in changed["seqs"], changed
    print("Unrouted browser read returned 200, empty 304 and fresh 200 after a real change", flush=True)


def reactions_and_shared_schedule(browser, origin):
    import uuid
    conditional_thread_reads(browser, origin)
    options = {"is_mobile": True, "has_touch": True, "viewport": {"width": 390, "height": 844},
               "service_workers": "block", "locale": "ru-RU"}
    with browser.new_context(**options) as owner, routed_device(browser, **options) as employee:
        approved_employee(owner, employee, origin)
        manager, staff = owner.new_page(), employee.new_page()
        for page in [manager, staff]:
            page.set_default_timeout(15000)
        neighbor = owner.request.post(origin + "/api/message?region=kmv", headers={"origin": origin},
                                      data={"token":str(uuid.uuid4()), "topic_id":"handover", "body":"Соседнее сообщение"})
        assert neighbor.ok, neighbor.text()
        body = {"token": str(uuid.uuid4()), "topic_id": "handover", "body": "Проверка реакции"}
        sent = owner.request.post(origin + "/api/message?region=kmv", headers={"origin": origin}, data=body)
        assert sent.ok, sent.text()
        seq = sent.json()["seq"]
        selector = f'article[data-message-seq="{seq}"]'
        for page in [manager, staff]:
            page.goto(origin + "/#topics/handover?region=kmv&message=" + str(seq))
            page.locator(selector).wait_for()
        def choose(page, name, category=None):
            page.locator(selector).get_by_role("button", name="Действия с сообщением").click()
            dialog = page.get_by_role("dialog", name="Действия с сообщением")
            strip = dialog.locator(".quick-reactions")
            assert strip.evaluate("""el=>{
                const buttons=[...el.querySelectorAll('button')],y=buttons[0].offsetTop;
                return buttons.length>=15 && buttons.every(button=>{
                    const r=button.getBoundingClientRect(),s=getComputedStyle(button);
                    return r.width>=44&&r.height>=44&&button.offsetTop===y&&parseFloat(s.fontSize)>=29&&s.fontFamily.includes("Apple Color Emoji");
                });
            }""")
            if category:
                dialog.get_by_role("button", name="Другие реакции").click()
                dialog = dialog.get_by_role("group", name="Все реакции", exact=True)
                dialog.get_by_role("button", name=category, exact=True).click()
            dialog.get_by_role("button", name=name, exact=True).click()
        # A single real tap, or two taps on different bubbles, must not submit a reaction.
        text = staff.locator(selector + " .reaction-enabled .bubble-copy p")
        neighbor_text = staff.locator(f'article[data-message-seq="{neighbor.json()["seq"]}"] .reaction-enabled .bubble-copy p')
        quick_writes = []
        staff.on("request", lambda request: quick_writes.append(request.post_data_json) if "/api/message/reaction?" in request.url else None)
        text.tap()
        neighbor_text.tap()
        text.tap()
        expect(staff.locator(selector).get_by_role("group", name="Реакции на сообщение")).to_have_count(0)
        assert not quick_writes
        # A second tap on the same bubble adds one reaction. A repeated pair keeps it.
        text.tap()
        staff_chip = staff.locator(selector).get_by_role("button", name="Палец вверх · 1")
        expect(staff_chip).to_have_attribute("aria-pressed", "true")
        assert staff_chip.evaluate("""button => {
            const box = button.getBoundingClientRect();
            const size = parseFloat(getComputedStyle(button.querySelector('[aria-hidden]')).fontSize);
            return box.width >= 44 && box.height >= 44 && size >= 20 && size < 25;
        }""")
        text.tap()
        text.tap()
        assert [r["emoji"] for r in quick_writes] == ["👍"]
        manager.reload()
        owner_chip = manager.locator(selector).get_by_role("button", name="Палец вверх · 1")
        expect(owner_chip).to_have_attribute("aria-pressed", "false")
        manager.locator(selector + " .reaction-enabled .bubble-copy p").dblclick()
        expect(manager.locator(selector).get_by_role("button", name="Палец вверх · 2")).to_have_attribute("aria-pressed", "true")
        choose(staff, "Готово")
        expect(staff.locator(selector).get_by_role("button", name="Готово · 1")).to_have_attribute("aria-pressed", "true")
        choose(staff, "Сердце руками", "Жесты")
        staff.reload()
        changed = staff.locator(selector).get_by_role("button", name="Сердце руками · 1")
        expect(changed).to_have_attribute("aria-pressed", "true")
        expect(staff_chip).to_have_attribute("aria-pressed", "false")
        changed.click()
        expect(changed).to_have_count(0)
        expect(staff_chip).to_have_attribute("aria-pressed", "false")
        # A horizontal gesture replies to the selected message; vertical scrolling keeps the composer unchanged.
        row = staff.locator(selector)
        bubble = row.locator(".bubble")
        def swipe(dx, dy, target=bubble):
            start = {"pointerType":"touch", "pointerId":9, "isPrimary":True, "button":0, "clientX":230, "clientY":280}
            target.dispatch_event("pointerdown", start)
            target.dispatch_event("pointermove", {**start, "clientX":226, "clientY":289})
            end = {**start, "clientX":230 + dx, "clientY":280 + dy}
            target.dispatch_event("pointermove", end)
            target.dispatch_event("pointerup", end)
        swipe(-8, 70)
        expect(staff.get_by_role("button", name="Отменить ответ")).to_have_count(0)
        assert row.evaluate("el=>el.getBoundingClientRect().right-el.querySelector('.bubble').getBoundingClientRect().right>24")
        swipe(-52, 16, row)
        expect(staff.get_by_role("button", name="Отменить ответ")).to_be_visible()
        staff.get_by_role("button", name="Добавить эмодзи в сообщение").click()
        staff.get_by_role("button", name="Все эмодзи", exact=True).click()
        staff.get_by_role("searchbox", name="Поиск эмодзи").fill("ленивец")
        sloth = staff.get_by_role("button", name="ленивец", exact=True)
        assert sloth.evaluate("""button=>{
            const r=button.getBoundingClientRect(),s=getComputedStyle(button.querySelector("span"));
            return r.width>=44 && r.height>=44 && parseFloat(s.fontSize)>=29 && s.fontFamily.includes("Apple Color Emoji");
        }""")
        sloth.click()
        expect(staff.get_by_role("textbox", name="Сообщение", exact=True)).to_have_value("🦥")
        staff.get_by_role("button", name="Отправить сообщение", exact=True).click()
        quote = staff.locator("article").filter(has_text="🦥").get_by_role("button", name=re.compile(r"^Перейти к сообщению · .*Проверка реакции$"))
        expect(quote).to_contain_text("Проверка реакции")
        quote.click()
        expect(staff.locator("article.message-target")).to_contain_text("Проверка реакции")
        staff.goto(origin + "/#materials/schedule/bar")
        tabs = staff.get_by_role("group", name="Направление графика")
        bar = tabs.get_by_role("button", name="Бар", exact=True)
        kitchen = tabs.get_by_role("button", name="Кухня", exact=True)
        expect(bar).to_have_attribute("aria-pressed", "true")
        expect(staff.locator("table").get_by_text("Тестовая Смена", exact=True).first).to_be_visible()
        kitchen.click()
        expect(kitchen).to_have_attribute("aria-pressed", "true")
        expect(staff.locator("table").get_by_text("Тестовая Смена", exact=True).first).to_be_visible()
        expect(staff.get_by_role("region", name="Дополнительные часы")).to_have_count(0)
        expect(staff.get_by_role("link", name="Открыть в Google Таблицах")).to_have_count(0)
        staff.reload()
        expect(kitchen).to_have_attribute("aria-pressed", "true")
        bar.click()
        expect(staff.get_by_role("region", name="Дополнительные часы")).to_be_visible()
    print("Two staff sessions added, replaced and removed reactions; a barista viewed both published rosters", flush=True)


def anonymous_replies(browser, origin):
    import uuid
    subject = "Проверка ответа " + uuid.uuid4().hex[:8]
    with browser.new_context() as owner, routed_device(browser, service_workers="block") as employee:
        local_device, form = approved_employee(owner, employee, origin)
        author, manager = employee.new_page(), owner.new_page()
        author.goto(origin + "/#letters")
        form_dialog = author.get_by_role("dialog")
        form_dialog.get_by_label("Тема", exact=True).fill(subject)
        form_dialog.get_by_label("Сообщение", exact=True).fill("Проверка доставки")
        form_dialog.get_by_role("button", name="Отправить владельцу").click()
        form_dialog.get_by_text("Проверка доставки", exact=True).wait_for()
        form_dialog.get_by_role("button", name="Закрыть", exact=True).click()
        manager.goto(origin + "/#letters")
        inbox = manager.get_by_role("dialog")
        inbox.get_by_role("button", name=re.compile(re.escape(subject))).click()
        inbox.get_by_text("Проверка доставки", exact=True).wait_for()
        assert form["full_name"] not in inbox.inner_text() and form["email"] not in inbox.inner_text()
        inbox.get_by_label("Ответ сотруднику", exact=True).fill("Ответ для отправителя")
        inbox.get_by_role("button", name="Отправить ответ").click()
        inbox.get_by_text("Ответ для отправителя", exact=True).wait_for()
        author.bring_to_front()
        author.evaluate("window.dispatchEvent(new Event('focus'))")
        envelope = author.get_by_role("banner").get_by_role("button", name="Мои письма и ответы · непрочитанных 1", exact=True)
        envelope.wait_for()
        envelope.click()
        form_dialog.get_by_text("Новое", exact=True).wait_for()
        form_dialog.get_by_role("button", name=re.compile(re.escape(subject))).click()
        form_dialog.get_by_text("Ответ для отправителя", exact=True).wait_for()
        form_dialog.get_by_role("button", name="Мои письма", exact=True).click()
        form_dialog.get_by_role("button", name=re.compile(re.escape(subject))).wait_for()
        assert not form_dialog.get_by_text("Новое", exact=True).count()
        form_dialog.get_by_role("button", name="Закрыть", exact=True).click()
        author.reload()
        author.get_by_role("banner").get_by_role("button", name="Мои письма и ответы", exact=True).wait_for()
        # The same authenticated account on a fresh device still needs the anonymous receipt.
        with routed_device(browser, service_workers="block") as fresh:
            local_device(fresh)
            page = fresh.new_page()
            page.goto(origin + "/#letters")
            page.get_by_role("button", name="Отправить владельцу").wait_for()
            assert not page.get_by_text(subject).count()
    print("Anonymous owner reply received, read and remembered in the employee session", flush=True)


def material_writer_controls(browser):
    def seed(database):
        with contextlib.closing(sqlite3.connect(database)) as db, db:
            db.execute("""INSERT INTO materials(id,title,area,kind,summary,ingredients,steps,yield_text,version,updated_at,sample)
                          VALUES('ui-material-rights','Проверочная инструкция','bar','guide','','','Проверка','',1,1,0)""")
            db.execute("""INSERT INTO materials(id,title,area,kind,summary,ingredients,steps,yield_text,version,updated_at,sample)
                          VALUES('ui-bar-checklist-rights','Барный чек-лист','bar','checklist','','','Проверка','',1,1,0)""")
            db.executemany("""INSERT INTO materials(id,title,area,kind,summary,ingredients,steps,yield_text,version,updated_at,sample)
                              VALUES(?,?,'kitchen',?,'','','Проверка','',1,1,0)""", [
                ("ui-kitchen-guide-rights", "Кухонная инструкция", "guide"),
                ("ui-kitchen-checklist-rights", "Кухонный чек-лист", "checklist"),
                ("ui-kitchen-note-rights", "Кухонная заметка", "note"),
            ])

    scenarios = [
        ("owner", "barista", True, None, True, True, True),
        ("manager", "manager", False, None, True, True, True),
        ("bar chef", "barChef", False, None, False, True, True),
        ("kitchen chef", "kitchenChef", False, None, True, False, True),
        ("sous chef", "sousChef", False, None, True, False, False),
        ("custom leadership", "qa-custom-lead", False, {
            "id": "qa-custom-lead", "title": "Проверочное руководство", "area": "all", "lead": 1,
            "participates": True, "permissions": ["materials.manage", "training.publish", "files.download"],
        }, False, False, False),
    ]
    with staff_preview(prepare=seed) as origin, browser.new_context() as fixture:
        base = fixture.request.get(origin + "/api/state").json()["viewer"]
        for label, role, owner, profile, kitchen_create, bar_edit, duties in scenarios:
            with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
                def override_state(route):
                    response = route.fetch()
                    payload = response.json()
                    payload["viewer"] = {**base, "role": role, "profile": profile, "is_owner": owner}
                    route.fulfill(response=response, json=payload)
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.route("**/api/state*", override_state)
                page.goto(origin + "/#materials?kind=guide")
                page.locator(".staff-documents").wait_for()
                create = page.get_by_role("button", name="Создать инструкцию", exact=True)
                assert create.count() == (0 if label == "custom leadership" else 1), label
                page.get_by_role("group", name="Направление документов").get_by_role("button", name="Кухня", exact=True).click()
                assert create.count() == int(kitchen_create), label + " kitchen create"
                if label == "sous chef":
                    page.get_by_role("group", name="Вид документа").get_by_role("button", name="Чек-листы", exact=True).click()
                    search = page.get_by_placeholder("Инструкция или чек-лист", exact=True)
                    search.fill("Несуществующий кухонный чек-лист")
                    expect(page.locator(".sous-chef-checklist-hint")).to_contain_text("в разделе «Кухня»")
                    page.get_by_role("button", name="Создать чек-лист", exact=True).click()
                    editor = page.get_by_role("dialog", name="Новый чек-лист", exact=True)
                    area_select = editor.locator("label.field").filter(has_text="Раздел").locator("select")
                    expect(area_select).to_have_value("kitchen")
                    expect(area_select.locator("option")).to_have_count(1)
                    editor.get_by_role("button", name="Закрыть", exact=True).click()
                page.goto(origin + "/#materials/ui-material-rights")
                page.locator(".document h1").wait_for()
                assert page.get_by_role("button", name="Редактировать материал", exact=True).count() == int(bar_edit), label + " edit"
                assert page.get_by_role("button", name="Удалить материал", exact=True).count() == int(owner or role == "manager"), label + " delete"
                if label == "sous chef":
                    page.goto(origin + "/#materials/ui-bar-checklist-rights")
                    expect(page.locator(".sous-chef-checklist-hint")).to_contain_text("доступен вам для чтения")
                    assert page.get_by_role("button", name="Редактировать материал", exact=True).count() == 0
                for material_id, material_title in (("ui-kitchen-guide-rights", "Кухонная инструкция"), ("ui-kitchen-checklist-rights", "Кухонный чек-лист")):
                    page.goto(origin + "/#materials/" + material_id)
                    expect(page.locator(".document h1")).to_have_text(material_title)
                    expected_edit = owner or role in ("manager", "kitchenChef", "sousChef")
                    expected_delete = owner or role in ("manager", "sousChef")
                    assert page.get_by_role("button", name="Редактировать материал", exact=True).count() == int(expected_edit), label + " kitchen edit"
                    if label == "sous chef" and material_id == "ui-kitchen-checklist-rights":
                        page.get_by_role("button", name="Редактировать материал", exact=True).click()
                        editor = page.get_by_role("dialog", name="Редактировать материал", exact=True)
                        editor.get_by_label("Пункты чек-листа", exact=True).fill("Проверка редактирования кухни через интерфейс")
                        editor.get_by_role("button", name="Сохранить изменения", exact=True).click()
                        expect(editor).to_have_count(0)
                        expect(page.locator(".material-prose").first).to_contain_text("Проверка редактирования кухни через интерфейс")
                    assert page.get_by_role("button", name="Удалить материал", exact=True).count() == int(expected_delete), label + " kitchen delete"
                page.goto(origin + "/#materials/ui-kitchen-note-rights")
                expect(page.locator(".document h1")).to_have_text("Кухонная заметка")
                expected_note_edit = owner or role in ("manager", "kitchenChef")
                assert page.get_by_role("button", name="Редактировать материал", exact=True).count() == int(expected_note_edit), label + " kitchen note edit"
                assert page.get_by_role("button", name="Удалить материал", exact=True).count() == 0, label + " kitchen note delete"
                page.goto(origin + "/#materials/duties")
                page.locator(".ops-materials").wait_for()
                assert page.get_by_role("button", name="Добавить должностную", exact=True).count() == int(duties), label + " duties"
                if label == "sous chef":
                    page.goto(origin + "/")
                    page.locator(".page-overview .board-grid").wait_for()
                    page.get_by_role("button", name="Создать", exact=True).click()
                    create_dialog = page.get_by_role("dialog", name="Создать", exact=True)
                    material_choice = create_dialog.locator(".menu-choice").filter(has_text="Материал")
                    assert material_choice.locator("small").inner_text() == "Инструкция или чек-лист для кухни"
                    material_choice.click()
                    form_dialog = page.get_by_role("dialog", name="Новый материал", exact=True)
                    kind_select = form_dialog.locator("label.field").filter(has_text="Тип материала").locator("select")
                    expect(kind_select.locator("option")).to_have_count(2, timeout=30000)
                    assert set(kind_select.locator("option").all_text_contents()) == {"Инструкция", "Чек-лист"}
                    area_select = form_dialog.locator("label.field").filter(has_text="Раздел").locator("select")
                    expect(area_select.locator("option")).to_have_count(1, timeout=30000)
                    assert area_select.locator("option").all_text_contents() == ["Кухня"]
                    form_dialog.get_by_role("button", name="Закрыть", exact=True).click()
                assert not errors, (label, errors)
                page.unroute_all(behavior="wait")
    print("Material controls: manager and sous chef deletion follow the matrix; duties and other roles stay unchanged", flush=True)


def team_role_matrix_controls(browser):
    import uuid

    options = {"is_mobile": True, "has_touch": True, "viewport": {"width": 390, "height": 844},
               "service_workers": "block", "locale": "ru-RU"}
    with staff_preview() as origin, routed_device(browser, **options) as owner, \
            routed_device(browser, **options) as manager_device, routed_device(browser, **options) as employee_device:
        _, manager_form = approved_employee(owner, manager_device, origin)
        _, employee_form = approved_employee(owner, employee_device, origin)
        headers = {"origin": origin}

        def member_id(form):
            directory = owner.request.get(origin + "/api/account/owner-directory", headers=headers)
            assert directory.ok, directory.text()
            for member in directory.json()["members"]:
                record = owner.request.get(origin + "/api/account/staff-profile?id=" + member["id"], headers=headers)
                assert record.ok, record.text()
                if record.json()["person"]["email"] == form["email"]:
                    return member["id"]
            raise AssertionError("Synthetic employee not found")

        manager_id = member_id(manager_form)
        employee_id = member_id(employee_form)
        assigned = owner.request.post(origin + "/api/role", headers=headers,
                                      data={"id": manager_id, "role": "manager", "dual_access": True})
        assert assigned.ok, assigned.text()

        def save_profile(person_id, name, note=None):
            record = owner.request.get(origin + "/api/account/staff-profile?id=" + person_id, headers=headers)
            assert record.ok, record.text()
            person = record.json()["person"]
            payload = {key: person[key] for key in ("id", "revision", "name", "full_name", "birth_date", "gender")}
            payload["name"] = name
            if note is not None:
                payload["owner_note"] = note
            response = owner.request.post(origin + "/api/account/staff-profile", headers=headers, data=payload)
            assert response.ok, response.text()

        save_profile(manager_id, "Синтетический управляющий")
        save_profile(employee_id, "Синтетический сотрудник", "Только для владельца")
        state_response = owner.request.get(origin + "/api/state", headers=headers)
        assert state_response.ok, state_response.text()
        state = state_response.json()
        owner_name = state["viewer"]["name"]
        day = state["day"]
        task_id = str(uuid.uuid4())
        task_title = "Синтетическая проверка независимых прав"
        created = owner.request.post(origin + "/api/task", headers=headers, data={
            "id": task_id, "title": task_title, "details": "", "area": "all", "audience": "everyone",
            "branch": "kirova", "start_date": day, "time": "09:00", "repeat_mode": "once"})
        assert created.ok, created.text()

        page = manager_device.new_page()
        page.set_default_timeout(20000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))

        role_page = owner.new_page()
        role_page.set_default_timeout(20000)
        role_page.on("pageerror", lambda error: errors.append(str(error)))

        def no_overflow(label, target=page):
            assert target.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), label

        def assert_manager_roster():
            roster = page.locator(".team-roster.team-directory")
            expect(roster).to_be_visible()
            expect(roster.get_by_role("button", name="Профиль · Синтетический управляющий", exact=True)).to_be_visible()
            expect(page.get_by_role("group", name="Управление командой", exact=True)).to_have_count(1)
            expect(page.get_by_role("button", name="Сотрудники", exact=True)).to_have_count(1)
            expect(page.get_by_role("button", name="Права ролей", exact=True)).to_have_count(1)
            expect(page.get_by_role("button", name=re.compile("^Заявки"))).to_have_count(0)

        def open_manager_role():
            role_page.goto(origin + "/#team", wait_until="domcontentloaded")
            role_page.get_by_role("button", name="Управление", exact=True).click()
            role_page.get_by_role("button", name="Права ролей", exact=True).click()
            row = role_page.locator("button.role-row").filter(has_text="Руководитель кофейни")
            row.click()
            dialog = role_page.get_by_role("dialog", name="Настройки роли", exact=True)
            dialog.wait_for()
            return dialog

        def set_task_delete(enabled):
            dialog = open_manager_role()
            checkbox = dialog.get_by_label("Удалять задачи", exact=True)
            if enabled:
                checkbox.check()
            else:
                checkbox.uncheck()
            dialog.get_by_role("button", name="Сохранить функции", exact=True).click()
            dialog.wait_for(state="detached")

        def open_task():
            page.goto(origin + "/#tasks/" + task_id + "?branch=kirova&day=" + day, wait_until="domcontentloaded")
            page.reload(wait_until="domcontentloaded")
            dialog = page.get_by_role("dialog")
            dialog.get_by_text(task_title, exact=True).wait_for()
            no_overflow("task matrix")
            return dialog

        page.goto(origin + "/#team", wait_until="domcontentloaded")
        page.get_by_role("button", name="Управление", exact=True).click()
        assert_manager_roster()
        expect(page.get_by_role("button", name="Редактировать профиль · " + owner_name, exact=True)).to_have_count(0)
        self_hint = page.locator(".member-row .inline-hint").filter(has_text="Вы")
        expect(self_hint).to_have_count(1)
        assert self_hint.evaluate("element => element.getClientRects().length") == 1, "Self badge wraps"
        no_overflow("brew team")

        page.get_by_role("button", name="Редактировать профиль · Синтетический сотрудник", exact=True).click()
        profile = page.get_by_role("dialog", name="Профиль сотрудника", exact=True)
        profile.wait_for()
        expect(profile.get_by_label("Заметка владельца", exact=True)).to_have_count(0)
        expect(profile.get_by_label("Владелец кофейни", exact=True)).to_have_count(0)
        expect(profile.get_by_role("combobox", name=re.compile("^Роль сотрудника"))).to_be_visible()
        expect(profile.get_by_label(re.compile("Доступ к Окта-Брю и Окта-Фест"))).to_have_count(0)
        no_overflow("manager employee profile")
        profile.get_by_role("button", name="Закрыть", exact=True).click()

        dialog = open_manager_role()
        labels = ["Убирать новостные темы из списка команды", "Удалять задачи",
                  "Удалять инструкции и чек-листы", "Создавать и редактировать должностные",
                  "Менять склады и начальные остатки"]
        for label in labels:
            expect(dialog.get_by_label(label, exact=True)).to_have_count(1)
        no_overflow("role matrix", role_page)
        dialog.get_by_role("button", name="Закрыть", exact=True).click()

        set_task_delete(False)
        dialog = open_task()
        expect(dialog.get_by_role("button", name="Редактировать", exact=True)).to_have_count(1)
        expect(dialog.get_by_role("button", name="Удалить", exact=True)).to_have_count(0)
        set_task_delete(True)
        dialog = open_task()
        expect(dialog.get_by_role("button", name="Редактировать", exact=True)).to_have_count(1)
        expect(dialog.get_by_role("button", name="Удалить", exact=True)).to_have_count(1)

        page.goto(origin + "/#team", wait_until="domcontentloaded")
        page.get_by_role("button", name="Управление", exact=True).click()
        assert_manager_roster()
        switched = page.evaluate("""async () => {
          const response = await fetch('/api/format/switch', {method:'POST', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({format:'fest'})});
          return {status:response.status, body:await response.text()};
        }""")
        assert switched["status"] == 200, switched
        page.reload(wait_until="domcontentloaded")
        page.locator(".fest-team-page").wait_for()
        page.get_by_role("button", name="Управление", exact=True).click()
        assert_manager_roster()
        expect(page.get_by_role("button", name="Редактировать профиль · " + owner_name, exact=True)).to_have_count(0)
        no_overflow("fest team")
        assert not errors, errors
    print("Team matrix: manager sees role controls and no owner fields or applications, owner changes global role switches, task edit/delete stays independent", flush=True)


def touch_section_tabs(browser, origin):
    with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        device = context.new_cdp_session(page)
        page.goto(origin + "/#tasks")
        nav = page.get_by_role("navigation", name="Разделы дневника")
        nav.wait_for()

        def move(x, y, dx, dy):
            device.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
            for step in range(1, 7):
                device.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [
                    {"x": x + dx * step / 6, "y": y + dy * step / 6}]})
            device.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

        def swipe(dx):
            nav.scroll_into_view_if_needed()
            tabs = nav.bounding_box()
            move(tabs["x"] + tabs["width"] / 2, tabs["y"] + tabs["height"] / 2, dx, 1)

        def swipe_content(element, dx):
            element.scroll_into_view_if_needed()
            box = element.bounding_box()
            move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, dx, 1)

        def selected(label):
            nav.locator('[aria-current="page"]').filter(has_text=label).wait_for(timeout=5000)

        selected("Задачи смены")
        heading = page.locator("main h1").first.bounding_box()
        move(180, heading["y"] + heading["height"] / 2, 85, 1)
        selected("Мои записи")
        swipe(-85)
        selected("Задачи смены")
        swipe(-85)
        selected("Мои расходы")
        page.get_by_role("button", name="Подробно", exact=True).click()
        dialog = page.get_by_role("dialog", name="Новый расход")
        description = dialog.locator('input[name="description"]')
        category = dialog.locator('select[name="category"]')
        labels = category.locator("option").all_text_contents()
        assert len(set(labels)) == len(labels)
        assert labels.count("Авто") == 1 and "Автомобиль" not in labels and "Машина" not in labels
        assert labels.count("Врачи и аптека") == 1 and "Аптека" not in labels and "Врачи" not in labels
        assert labels.count("Казино") == 1
        description.fill("Такси до кафе")
        assert category.input_value() == "transport"
        dialog.get_by_role("combobox", name=re.compile("Категория")).click()
        page.get_by_role("option", name="Кафе", exact=True).click()
        description.fill("Бензин")
        assert category.input_value() == "cafe"
        dialog.get_by_role("button", name="Определить по описанию", exact=True).click()
        expect(dialog.get_by_role("button", name="Определить по описанию", exact=True)).to_have_count(0)
        assert category.input_value() == "car"
        description.fill("Газ")
        assert category.input_value() == "home"
        description.fill("Приём врача")
        assert category.input_value() == "pharmacy"
        description.fill("Аптека")
        assert category.input_value() == "pharmacy"
        description.fill("Казино")
        assert category.input_value() == "casino"
        dialog.locator('input[name="amount"]').fill("123,45")
        dialog.get_by_role("button", name="Добавить расход", exact=True).click()
        expect(dialog).to_have_count(0)
        saved = page.locator(".expense-entries li").filter(has_text="Казино")
        expect(saved).to_have_count(1)
        expect(saved.locator(".expense-casino svg")).to_be_visible()
        page.reload()
        nav = page.get_by_role("navigation", name="Разделы дневника")
        nav.locator('[aria-current="page"]').filter(has_text="Мои расходы").wait_for()
        saved = page.locator(".expense-entries li").filter(has_text="Казино")
        expect(saved).to_have_count(1)
        expect(saved).to_contain_text("123,45")
        page.get_by_role("button", name="Изменить расход · Казино", exact=True).click()
        dialog = page.get_by_role("dialog", name="Изменить расход")
        expect(dialog.locator('select[name="category"]')).to_have_value("casino")
        expect(dialog.locator('input[name="amount"]')).to_have_value("123,45")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        dialog.get_by_role("button", name="Закрыть", exact=True).click()
        swipe(-85)
        selected("Мои расходы")
        swipe(85)
        selected("Задачи смены")
        tabs = nav.bounding_box()
        move(3, tabs["y"] + tabs["height"] / 2, 85, 0)
        selected("Задачи смены")
        move(180, tabs["y"] + tabs["height"] / 2, 5, 65)
        selected("Задачи смены")
        swipe(85)
        selected("Мои записи")
        # WebKit may supply the last position without a cancelable intermediate move.
        def sparse(dx, with_move):
            nav.locator('button[aria-current="page"]').evaluate("""(target,[dx,withMove])=>{
              const rect=target.getBoundingClientRect(),y=rect.top+rect.height/2;
              const fire=(type,x,finished=false)=>{
                const touch=new Touch({identifier:7,target,clientX:x,clientY:y});
                target.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:type!=='touchmove',
                  touches:finished?[]:[touch],targetTouches:finished?[]:[touch],changedTouches:[touch]}));
              };
              fire('touchstart',180);
              if(withMove)fire('touchmove',180+dx/2);
              fire('touchend',180+dx,true);
            }""",[dx,with_move])
        sparse(-86, False)
        selected("Задачи смены")
        sparse(86, True)
        selected("Мои записи")
        page.get_by_role("navigation", name="Нижнее меню").get_by_role("button", name="Материалы", exact=True).click()
        nav = page.get_by_role("navigation", name="Разделы материалов")
        selected("График смен")
        assert "#materials/schedule" in page.url
        page.goto(origin + "/#materials")
        selected("ТК и Обучение")
        swipe_content(page.locator("main h1").first, -85)
        selected("Инструкции и чек-листы")
        swipe(-85)
        selected("График смен")
        direction = page.get_by_role("group", name="Направление графика")
        direction.get_by_role("button", name="Кухня").click()
        swipe_content(direction, -85)
        direction.get_by_role("button", name="Бар", pressed=True).wait_for()
        swipe_content(direction, 85)
        direction.get_by_role("button", name="Кухня", pressed=True).wait_for()
        selected("График смен")
        swipe(-85)
        selected("Должностные")
        duty_heading = page.locator(".ops-materials h2")
        duty_heading.wait_for()
        long_press_guard(page, duty_heading)
        swipe(-85)
        selected("Бой посуды")
        swipe(85)
        selected("Должностные")
        swipe(85)
        selected("График смен")
        swipe(85)
        selected("Инструкции и чек-листы")
        page.goto(origin + "/#topics")
        nav = page.get_by_role("navigation", name="Виды переписок")
        nav.get_by_role("button", name="Общие чаты", pressed=True).wait_for()
        regions = page.get_by_role("navigation", name="Регионы чата")
        regions.get_by_role("button").first.click()
        swipe_content(regions, -85)
        regions.locator('button:nth-child(2)[aria-pressed="true"]').wait_for()
        swipe_content(regions, 85)
        regions.locator('button:first-child[aria-pressed="true"]').wait_for()
        row = page.locator(".chat-list-row:visible").first
        row.scroll_into_view_if_needed()
        held = row.bounding_box()
        watch_native_contextmenu(page)
        device.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [
            {"x": held["x"] + held["width"] / 2, "y": held["y"] + held["height"] / 2}]})
        menu = page.get_by_role("dialog")
        try:
            menu.wait_for(timeout=3000)
            menu.get_by_role("button", name="Без звука", exact=True).wait_for(timeout=3000)
            menu.get_by_text("действует бессрочно", exact=False).wait_for()
            emit_system_contextmenu(row)
            assert_native_contextmenu(page)
            assert page.evaluate("document.getSelection().toString()") == ""
        finally:
            device.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        menu.get_by_role("button", name="Закрыть", exact=True).tap()
        menu.wait_for(state="hidden")
        held = row.bounding_box()
        move(held["x"] + held["width"] / 2, held["y"] + held["height"] / 2, -7, -55)
        nav.get_by_role("button", name="Общие чаты", pressed=True).wait_for()
        swipe_content(row, -85)
        nav.get_by_role("button", name="Чат руководства", pressed=True).wait_for(timeout=5000)
        expect(page.locator(".thread:visible")).to_have_count(0)
        expect(page.get_by_role("dialog")).to_have_count(0)
        swipe_content(row, 85)
        nav.get_by_role("button", name="Общие чаты", pressed=True).wait_for(timeout=5000)
        expect(page.locator(".thread:visible")).to_have_count(0)
        for label, direction in [("Чат руководства", -85), ("Личные", -85), ("Чат руководства", 85), ("Общие чаты", 85)]:
            if label == "Личные":
                # Use free space next to the room rows. The compact title is screen-reader only.
                box = page.locator(".room-results").bounding_box()
                move(box["x"] + box["width"] / 2, box["y"] + box["height"] - 52, direction, 1)
            else:
                swipe(direction)
            nav.get_by_role("button", name=label, pressed=True).wait_for(timeout=5000)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        # On tablets an open chat leaves the list visible in the other column.
        page.set_viewport_size({"width":1024,"height":768})
        row.tap()
        page.locator(".thread-open .thread:visible").wait_for()
        expect(row).to_be_visible()
        columns = page.locator(".chat-layout.in-chat")
        assert columns.evaluate("""box => {
            const left=box.querySelector('.room-list').getBoundingClientRect();
            const chat=box.querySelector('.thread').getBoundingClientRect();
            return left.width>=box.clientWidth*.32 && left.right<=chat.left+1 && chat.width>left.width;
        }""")
        swipe_content(row, -85)
        nav.get_by_role("button", name="Чат руководства", pressed=True).wait_for(timeout=5000)
        swipe_content(row, 85)
        nav.get_by_role("button", name="Общие чаты", pressed=True).wait_for(timeout=5000)
    print("Diary, materials and chat switch from content and tabs. Nested filters, controls and edge gestures work independently", flush=True)



def section_title_text_bounds(browser,origin):
    with browser.new_context(viewport={"width":280,"height":826},is_mobile=True,has_touch=True,reduced_motion="reduce") as context:
        page=context.new_page()
        for width,scale in ((280,175),(320,175),(393,100)):
            page.set_viewport_size({"width":width,"height":826})
            page.goto(origin+'/#overview')
            title=page.locator('.section-title').filter(has=page.get_by_role('heading',name='Материалы смены',exact=True))
            title.wait_for()
            page.evaluate("scale=>document.documentElement.style.fontSize=scale+'%'",scale)
            page.evaluate('document.fonts.ready')
            for attempt in range(2):
                title.scroll_into_view_if_needed()
                assert title.evaluate("""el=>{
                    const heading=el.querySelector('h2'),button=el.querySelector('button'),range=document.createRange();
                    range.selectNodeContents(heading);
                    const text=[...range.getClientRects()],action=button.getBoundingClientRect();
                    return text.length>0&&action.height>=44&&action.left>=0&&action.right<=innerWidth&&
                        text.every(r=>r.left>=0&&r.right<=innerWidth&&!(r.left<action.right&&r.right>action.left&&r.top<action.bottom&&r.bottom>action.top));
                }""")
                title.get_by_role('button',name='Все материалы',exact=True).tap()
                page.locator('main.page-schedule').wait_for()
                assert '#materials/schedule' in page.url
                if attempt==0:
                    page.goto(origin+'/#overview')
                    title.wait_for()
    print('Section title text does not overlap its 44px action at narrow widths and large text; materials opens',flush=True)


def narrow_month_buttons(browser,origin):
    with browser.new_context(viewport={"width":280,"height":700},is_mobile=True,has_touch=True,reduced_motion="reduce") as context:
        context.add_init_script("document.addEventListener('DOMContentLoaded',()=>document.documentElement.style.fontSize='175%')")
        page=context.new_page()
        for width in (280,320):
            page.set_viewport_size({"width":width,"height":700})
            page.goto(origin+'/#expenses')
            months=page.get_by_role('group',name='Месяц расходов',exact=True)
            months.wait_for()
            months.scroll_into_view_if_needed()
            previous=months.get_by_role('button',name='Предыдущий месяц',exact=True)
            following=months.get_by_role('button',name='Следующий месяц',exact=True)
            positions=[previous.bounding_box()["x"],following.bounding_box()["x"]]
            def check():
                months.scroll_into_view_if_needed()
                for index,control in enumerate((previous,following)):
                    assert abs(control.bounding_box()["x"]-positions[index])<1
                    assert control.evaluate("""el=>{const r=el.getBoundingClientRect();return Math.abs(r.width-44)<1&&Math.abs(r.height-44)<1&&r.left>=0&&r.right<=innerWidth&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}""")
                assert months.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
            check()
            label=months.locator(':scope > span')
            initial=label.text_content()
            previous.tap()
            expect(label).not_to_have_text(initial)
            check()
            following.tap()
            expect(label).to_have_text(initial)
            check()
        for label,route in [('Накладные','invoices'),('Списания','writeoffs')]:
            page.goto(origin+'/#overview')
            shortcut=page.locator('.workspace-shortcuts').get_by_role('button',name=label,exact=True)
            shortcut.scroll_into_view_if_needed()
            assert shortcut.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
            shortcut.tap()
            page.locator('main.page-'+route).wait_for()
            assert page.locator('.invoice-folder').first.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        page.set_viewport_size({'width':393,'height':700})
        page.goto(origin+'/#poker')
        page.evaluate("document.documentElement.style.fontSize='130%'")
        rules=page.get_by_role('button',name='Как играть',exact=True)
        rules.scroll_into_view_if_needed()
        assert rules.evaluate('el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.height>=44&&el.scrollWidth<=el.clientWidth+1}')
        rules.tap()
        dialog=page.get_by_role('dialog',name='Как играть',exact=True)
        expect(dialog).to_be_visible()
        dialog.get_by_role('button',name='Закрыть',exact=True).click()
    print('Expense month arrows stay complete 44px targets at 280/320 and 175%, previous/next restores the month',flush=True)


def stable_section_navigation(browser,origin):
    """Actions cannot move the common family tabs or the shared chat search row."""
    with browser.new_context(viewport={"width":320,"height":800},is_mobile=True,has_touch=True,reduced_motion="reduce") as context:
        page=context.new_page()
        errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        for width in (280,320):
            page.set_viewport_size({"width":width,"height":800})
            for font in (100,175):
                page.goto(origin+"/#overview")
                page.locator('#main-workspace').wait_for()
                page.evaluate("font=>document.documentElement.style.fontSize=font+'%'",font)
                for selector,routes,title in [('.desk-task-tabs',['tasks','notebook','expenses'],'Дневник'),('.ops-material-tabs',['materials','materials/training/bar','materials/duties','materials/breakage','materials/schedule/kitchen'],'Материалы')]:
                    positions=[]
                    for route in routes:
                        page.evaluate('route=>location.hash=route',route)
                        resolved=route.split('/')[1] if route.startswith('materials/') else route
                        page.locator('#main-workspace.page-'+resolved).wait_for()
                        nav=page.locator(selector)
                        nav.wait_for()
                        expect(page.locator('#main-workspace>.page-heading h1')).to_have_text(title)
                        assert nav.count()==1
                        page.evaluate("document.fonts.ready")
                        page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
                        positions.append(nav.evaluate("el=>{const m=el.closest('main'),r=el.getBoundingClientRect();return [r.x,r.y+m.scrollTop-m.getBoundingClientRect().top]}"))
                    assert all(abs(p[0]-positions[0][0])<1 and abs(p[1]-positions[0][1])<1 for p in positions), (selector,width,font,positions)
                page.evaluate("location.hash='topics'")
                modes=page.get_by_role('navigation',name='Виды переписок')
                modes.wait_for()
                positions=[]
                for name in ['Общие чаты','Чат руководства','Личные']:
                    selected=modes.get_by_role('button',name=name,exact=True)
                    selected.click()
                    expect(selected).to_have_attribute('aria-pressed','true')
                    page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
                    search=page.locator('.chat-mode-bar>.chat-search-row')
                    expect(search.get_by_role('button',name='Найти по истории',exact=True)).to_have_count(1)
                    search.get_by_role('button',name='Действия чата',exact=True).click()
                    menu=page.get_by_role('dialog',name='Действия чата',exact=True)
                    expect(menu.get_by_role('button',name='Фильтры тем',exact=True)).to_have_count(0 if name=='Личные' else 1)
                    menu.get_by_role('button',name='Закрыть',exact=True).click()
                    assert search.locator('button').evaluate_all('''buttons=>buttons.every(button=>{
                        const r=button.getBoundingClientRect();return r.width>=44&&r.height>=44&&r.left>=0&&r.right<=innerWidth&&button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                    })''')
                    positions.append(search.evaluate("el=>{const m=el.closest('main'),r=el.getBoundingClientRect();return [r.x,r.y+m.scrollTop-m.getBoundingClientRect().top]}"))
                assert all(abs(p[0]-positions[0][0])<1 and abs(p[1]-positions[0][1])<1 for p in positions), (width,font,positions)
        assert not errors,errors
    print('Common diary/material headings, family tabs and chat search positions remain stable at 280/320 and 100/175%',flush=True)


def delegated_profile_confirmations(browser):
    """A rate checkbox cannot authorize any grant; each grant requires its own confirmation."""
    with staff_preview() as origin, browser.new_context() as owner, browser.new_context() as employee:
        before={m["id"] for m in owner.request.get(origin+"/api/account/owner-directory").json()["members"]}
        approved_employee(owner, employee, origin)
        members=owner.request.get(origin+"/api/account/owner-directory").json()["members"]
        target=[m for m in members if m["id"] not in before]
        assert len(target)==1, target
        person=target[0]
        response=owner.request.post(origin+"/api/role", headers={"Origin":origin}, data={"id":person["id"],"role":"sousChef"})
        assert response.ok, response.text()
        page=owner.new_page()
        page.goto(origin+"/#team")
        page.get_by_role("button", name="Управление", exact=True).click()
        page.get_by_role("button", name="Редактировать профиль · "+person["name"], exact=True).click()
        dialog=page.get_by_role("dialog", name="Профиль сотрудника", exact=True)
        checkbox=dialog.get_by_role("checkbox", name="Подтверждаю сохранение справочной ставки", exact=True)
        save=dialog.get_by_role("button", name="Сохранить справочную ставку", exact=True)
        writes=[]
        page.on("request",lambda request:writes.append(request) if request.method=="POST" and request.url.endswith("/api/account/profile-extras") else None)
        expected={"profiles":False,"payroll":False}
        for scope,suffix in [("profiles","анкетам"),("payroll","ЗП")]:
            for grant in (True,False):
                action=("Выдать" if grant else "Отозвать")+" доступ к "+suffix
                choice=dialog.get_by_role("button",name=action,exact=True)
                expect(checkbox).not_to_be_checked()
                checkbox.check()
                expect(save).to_be_enabled()
                before=len(writes)
                choice.click()
                group=dialog.get_by_role("group",name="Подтверждение полномочия",exact=True)
                expect(group).to_contain_text(person["name"])
                expect(group).to_contain_text(action)
                expect(group).to_contain_text("всей Окта-Брю" if scope=="payroll" else "своего отдела")
                expect(checkbox).not_to_be_checked()
                expect(save).to_be_disabled()
                group.get_by_role("button",name="Отмена",exact=True).click()
                expect(group).to_have_count(0)
                assert len(writes)==before
                expect(checkbox).not_to_be_checked()
                choice.click()
                with page.expect_response(lambda r:r.request.method=="POST" and r.url.endswith("/api/account/profile-extras")) as changed:
                    group.get_by_role("button",name="Подтвердить",exact=True).click()
                assert changed.value.ok, changed.value.text()
                expected[scope]=grant
                assert changed.value.json()["granted"]==expected
                expect(group).to_have_count(0)
                expect(checkbox).not_to_be_checked()
        assert len(writes)==4
        extra=owner.request.get(origin+"/api/account/profile-extras?id="+person["id"])
        assert extra.ok and extra.json()["rates"]==[], extra.text()
    print("Profile delegation: rate checkbox, cancel and four separate grant/revoke confirmations remain independent",flush=True)


def android_notification_offers(browser, origin):
    # Hold the real config request to prove that an unknown result cannot trigger the fallback.
    release=json.loads((ROOT / "android/release.json").read_text())
    code=release["versionCode"]
    for native in (True, False):
        for state in ("unavailable", "available", "enabled", "off", "error"):
            agent=ANDROID_AGENT+(f" OktaDesk/{code} OktaDeskMobile" if native else "")
            query="" if native else android_query(code)
            with browser.new_context(user_agent=agent, viewport={"width":280,"height":750}, is_mobile=True, has_touch=True) as context:
                account=context.request.get(origin+"/api/state").json()["viewer"]["id"]
                if state=="off":
                    context.add_init_script("localStorage.setItem("+json.dumps("okta-android-push-choice/"+account)+",'off')")
                if native and state=="available":
                    # Regression: a healthy cold start may request config later than 700 ms.
                    context.add_init_script("""(() => {
                        const original=window.fetch.bind(window);
                        window.fetch=(input,init)=>{
                            const url=typeof input==='string'?input:input.url||String(input);
                            return url.includes('/api/push/config')
                                ? new Promise(resolve=>setTimeout(resolve,950)).then(()=>original(input,init))
                                : original(input,init);
                        };
                    })()""")
                page=context.new_page()
                pending=[]
                page.route("**/api/push/config*", lambda route: pending.append(route))
                page.route("**/api/push/android", lambda route: route.fulfill(json={"enabled":state=="enabled","preview":False}))
                page.goto(origin+"/"+query+"#overview")
                deadline=time.monotonic()+8
                while not pending and time.monotonic()<deadline:
                    expect(page.get_by_role("dialog", name="Включить уведомления?", exact=True)).to_have_count(0)
                    expect(page.get_by_role("complementary", name="Уведомления о сообщениях и упоминаниях", exact=True)).to_have_count(0)
                    page.wait_for_timeout(25)
                dialog=page.get_by_role("dialog", name="Включить уведомления?", exact=True)
                fallback=page.get_by_role("complementary", name="Уведомления о сообщениях и упоминаниях", exact=True)
                expect(dialog).to_have_count(0)
                expect(fallback).to_have_count(0)
                assert pending
                for route in pending:
                    if state=="error": route.abort()
                    else: route.fulfill(json={"enabled":False, **({"android":True} if state!="unavailable" else {})})
                if state=="available":
                    expect(dialog).to_be_visible()
                    expect(fallback).to_have_count(0)
                    expect(dialog.get_by_role("button", name="Включить", exact=True)).to_be_visible()
                    dialog.get_by_role("button", name="Не сейчас", exact=True).click()
                    expect(dialog).to_have_count(0)
                elif state=="unavailable":
                    # No android field is the production server's explicit unavailable response.
                    expect(fallback).to_have_count(0)
                    expect(dialog).to_have_count(0)
                else:
                    page.wait_for_timeout(700)
                    expect(dialog).to_have_count(0)
                    expect(fallback).to_have_count(0)
    print("Android offers: unknown and failed config stay quiet, unavailable config never falls back to Web, direct setup takes priority", flush=True)


def narrow_push_offers(browser, origin):
    # Exercise the actual mounted offers, including the long legacy-WebView action.
    geometry = """el => {
      const span=el.querySelector(':scope > span'),copy=span.getBoundingClientRect(),box=el.getBoundingClientRect();
      const style=getComputedStyle(el),actions=[...el.querySelectorAll(':scope > button,:scope > a')];
      if(copy.width<box.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-2)throw Error('Offer text lost its full row');
      for(const action of actions){
        const r=action.getBoundingClientRect();
        if(r.height<44||r.top<copy.bottom-1||r.right>box.right+1||action.scrollWidth>action.clientWidth+1)throw Error('Offer action clipped or overlaps text');
      }
      for(const target of [span,...actions]){
        const walker=document.createTreeWalker(target,NodeFilter.SHOW_TEXT);
        while(walker.nextNode()){
          const node=walker.currentNode;
          for(const match of node.textContent.matchAll(/[А-Яа-яЁё]+/g)){
            const range=document.createRange();range.setStart(node,match.index);range.setEnd(node,match.index+match[0].length);
            if(range.getClientRects().length>1)throw Error('Offer breaks a Russian word');
          }
        }
      }
      if(box.height>144)throw Error('Offer leaves too little chat space');
    }"""
    cases=[(width, suffix, label, route) for width in [280, 320]
           for suffix, label, route in [(" OktaDesk/17 OktaDeskMobile", "Настроить", "settings"),
                                        (" OktaDesk/17 OktaDeskMobile", "Настроить", "topics/handover?region=kmv"),
                                        (" OktaDesk/14", "Настроить в браузере", "topics/handover?region=kmv")]]
    cases.append((430, " OktaDesk/13 OktaDeskMobile", "Настроить в браузере", "settings"))
    cases.extend((width, "", "Включить", "topics/handover?region=kmv") for width in [280,320])
    for width, suffix, label, route in cases:
        print("Push offer case", width, suffix or "browser", route, flush=True)
        with browser.new_context(user_agent=ANDROID_AGENT + suffix, viewport={"width": width, "height": 882}, is_mobile=True, has_touch=True) as context:
            if not suffix: context.grant_permissions(["notifications"])
            page=context.new_page()
            if not suffix:
                page.route("**/api/push/config*", lambda routed: routed.fulfill(json={"enabled":True,"publicKey":"B" + "A"*86}))
            page.goto(origin + "/#" + route)
            offer=page.get_by_role("complementary", name="Уведомления о сообщениях и упоминаниях", exact=True)
            if "OktaDesk/" in suffix:
                expect(offer).to_have_count(0)
                page.goto(origin + "/#settings")
                expect(page.get_by_role("heading", name="Настройки", exact=True)).to_be_visible()
                page.wait_for_timeout(500)
                update=page.get_by_role("dialog", name="Доступно обновление", exact=True)
                if update.is_visible(): update.get_by_role("button", name="Позже", exact=True).click()
                page.locator(".settings-list button.menu-choice",has_text="Уведомления").click()
                notification=page.get_by_role("dialog", name="Настройки уведомлений", exact=True)
                expect(notification.get_by_role("switch", name="Сообщения и новости", exact=True)).to_have_count(0)
                expect(notification.get_by_text("Запасной способ", exact=False)).to_have_count(0)
                if "/13 " in suffix or suffix == " OktaDesk/14":
                    expect(notification.get_by_text("Для уведомлений обновите приложение Okta-Desk.", exact=True)).to_be_visible()
                continue
            offer.get_by_role("link" if label == "Настроить в браузере" else "button", name=label, exact=True).wait_for()
            offer.evaluate(geometry)
            migration=page.get_by_role("complementary", name="Обновление для Android", exact=True)
            if suffix == " OktaDesk/14":
                release=json.loads((ROOT / "android/release.json").read_text())
                if release.get("packageName") == "ru.oktabrew.desk.mobile": expect(migration).to_be_visible()
            if migration.is_visible():
                migration.evaluate(geometry)
                assert offer.bounding_box()["height"] + migration.bounding_box()["height"] <= 240
            if route.startswith("topics"):
                assert offer.evaluate("""el => {
                  document.documentElement.setAttribute('data-chat-keyboard','');
                  try{const banners=[...document.querySelectorAll('.chat-screen .chat-push-offer')];return banners.length>0&&banners.every(banner=>getComputedStyle(banner).display==='none'&&banner.getBoundingClientRect().height===0);}
                  finally{document.documentElement.removeAttribute('data-chat-keyboard');}
                }""")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            offer.get_by_role("button", name="Не сейчас", exact=True).click()
            expect(offer).to_be_hidden()
    print("Real offers preserve Russian words and 44px actions at 280/320/430px, hide with the chat keyboard and keep two banners compact", flush=True)


def android_package_offers(browser, origin):
    release = json.loads((ROOT / "android/release.json").read_text())
    code = release["versionCode"]
    app_name = "Okta-Desk" if code >= 17 else "Okta-Desk Mobile"
    mobile = release.get("packageName") == "ru.oktabrew.desk.mobile"
    metadata_path = "/api/mobile/release/mobile" if mobile else "/api/mobile/release"
    if mobile:
        # Installed 1.8.0 opens the migration page. Cover both the trusted tab and the fallback WebView.
        for ua, query in [(ANDROID_AGENT, "?desk_android=11"), (ANDROID_AGENT + " OktaDesk/11", "")]:
            with browser.new_context(user_agent=ua, is_mobile=True, has_touch=True) as context:
                page = context.new_page()
                page.goto(f"{origin}/{query}#settings")
                banner = page.get_by_role("complementary", name="Обновление для Android")
                link = banner.get_by_role("link", name="Установить" if code >= 17 else "Установить Mobile", exact=True)
                link.wait_for()
                assert link.get_attribute("href") == "/?install=android"
                banner.get_by_role("button", name="Позже").click()
                banner.wait_for(state="hidden")
                page.reload()
                choice = page.get_by_role("link", name="Установить " + app_name, exact=False)
                choice.wait_for()
                assert not banner.is_visible()
                choice.click()
                page.get_by_role("heading", name="Приложение для Android").wait_for()
                assert page.get_by_role("link", name="Скачать APK · " + release["versionName"]).get_attribute("href") == "/download/android/latest.apk"
                assert page.locator('a[href="/download/android/legacy.apk"]').count() == 0
                assert not re.search(r'установить рядом|сохраните прежн|1\.8\.0', page.get_by_role("main").inner_text(), re.I)
        # Keep the real previous Mobile 2.0.0 (12); downloads use the exact registered signed bytes.
        for width, fmt, route_name in [(280, "brew", "topics/handover?region=kmv"), (390, "fest", "support"), (320, "fest", "notebook")]:
            with browser.new_context(user_agent=ANDROID_AGENT, viewport={"width": width, "height": 844}, is_mobile=True, has_touch=True) as context:
                page = context.new_page()
                if fmt == "fest":
                    response = context.request.post(origin + "/api/format/switch", headers={"Origin": origin}, data={"format": "fest"})
                    assert response.ok, response.text()
                page.goto(origin + "/" + android_query(12) + "#" + route_name)
                dialog = page.get_by_role("dialog", name="Доступно обновление", exact=True)
                expect(dialog).to_contain_text(app_name + " " + release["versionName"])
                expect(dialog).to_contain_text("Удалять приложение не нужно")
                for label in ["Позже", "Обновить"]:
                    control = dialog.get_by_role("button" if label == "Позже" else "link", name=label, exact=True)
                    assert control.bounding_box()["height"] >= 44
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
                with page.expect_download() as started:
                    dialog.get_by_role("link", name="Обновить", exact=True).click()
                assert hashlib.sha256(started.value.path().read_bytes()).hexdigest() == release["sha256"]
                expect(dialog).to_be_hidden()
                page.reload()
                expect(dialog).to_be_visible()  # Download is not a 24-hour deferral.
                dialog.get_by_role("button", name="Позже", exact=True).click()
                page.reload()
                expect(dialog).to_be_hidden()
                page.goto(origin + "/" + android_query(12) + "#settings")
                # Fest exposes installation controls from its home instead of a settings route.
                if fmt == "fest":
                    context.request.post(origin + "/api/format/switch", headers={"Origin": origin}, data={"format": "brew"})
                    page.reload()
                button = page.get_by_role("button", name=re.compile("^Проверить обновление APK"))
                button.click()
                expect(dialog).to_be_visible()
                dialog.get_by_role("button", name="Закрыть", exact=True).click()
                page.route("**" + metadata_path, lambda request: request.fulfill(status=503, body=""))
                button.click()
                page.get_by_text("Не удалось проверить APK. Попробуйте ещё раз.", exact=True).wait_for()
                expect(dialog).to_be_hidden()
        # Synthetic future metadata uses the existing signed fixture bytes. This is a link/UI
        # regression, never a claim that an APK with the advertised future version was installed.
        major, minor, patch = map(int, release["versionName"].split("."))
        for installed, advertised in [(14, max(15, code)), (max(15, code), max(15, code) + 1)]:
            upcoming = {"versionName": f"{major}.{minor}.{patch + advertised - code}",
                        "versionCode": advertised, "sha256": release["sha256"], "size": release["size"]}
            with browser.new_context(user_agent=ANDROID_AGENT, viewport={"width": 280 if advertised >= 17 else 344, "height": 882}, is_mobile=True, has_touch=True) as context:
                page = context.new_page()
                page.route("**" + metadata_path, lambda request: request.fulfill(json=upcoming))
                page.goto(origin + "/" + android_query(installed) + "#settings")
                dialog = page.get_by_role("dialog", name="Доступно обновление", exact=True)
                expect(dialog).to_contain_text(upcoming["versionName"])
                expect(dialog).to_contain_text(("Okta-Desk" if advertised >= 17 else "Okta-Desk Mobile") + " " + upcoming["versionName"])
                if advertised >= 17:
                    assert not re.search(r'Okta-Desk Mobile|Обновить Mobile|1\.8\.0|рядом', dialog.inner_text(), re.I)
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
                action = dialog.get_by_role("link", name="Обновить", exact=True)
                if installed < 15:
                    expect(action).to_have_attribute("href", "/download/android/mobile.apk")
                    assert action.get_attribute("download") is not None
                    with page.expect_download() as started:
                        action.click()
                    assert hashlib.sha256(started.value.path().read_bytes()).hexdigest() == release["sha256"]
                    page.reload()
                    expect(dialog).to_be_visible()
                else:
                    expected = ("intent://update/mobile#Intent;scheme=oktadeskmobile;package=ru.oktabrew.desk.mobile;"
                                f"i.versionCode={advertised};S.versionName={upcoming['versionName']};"
                                f"S.sha256={release['sha256']};l.size={release['size']};end")
                    expect(action).to_have_attribute("href", expected)
                    assert action.get_attribute("download") is None
                dialog.get_by_role("button", name="Позже", exact=True).click()
                page.reload()
                expect(dialog).to_be_hidden()
                page.get_by_role("button", name=re.compile("^Проверить обновление APK")).click()
                expect(dialog).to_be_visible()
                retry = dialog.get_by_role("link", name="Обновить", exact=True)
                expect(retry).to_have_attribute("href", "/download/android/mobile.apk" if installed < 15 else expected)
                dialog.get_by_role("button", name="Позже", exact=True).click()
        with browser.new_context(user_agent=ANDROID_AGENT, viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
            held = []
            page = context.new_page()
            page.route("**" + metadata_path, lambda request: held.append(request))
            page.goto(origin + "/" + android_query(12) + "#topics/handover?region=kmv")
            composer = page.locator(".composer textarea")
            expect(composer).to_be_visible()
            composer.fill("Черновик перед обновлением")
            assert held
            held.pop().fulfill(json={key: release[key] for key in ["versionName", "versionCode", "sha256", "size"]})
            page.wait_for_timeout(450)
            dialog = page.get_by_role("dialog", name="Доступно обновление", exact=True)
            expect(dialog).to_have_count(0)
            composer.evaluate("field => field.blur()")
            expect(dialog).to_be_visible()
            dialog.get_by_role("button", name="Позже", exact=True).click()
            expect(composer).to_have_value("Черновик перед обновлением")
        with browser.new_context(user_agent=ANDROID_AGENT) as context:
            held = []
            page = context.new_page()
            page.route("**" + metadata_path, lambda request: held.append(request))
            page.goto(origin + "/" + android_query(12) + "#settings")
            page.get_by_role("button", name=re.compile("^Профиль ·")).click()
            expect(page.get_by_role("dialog")).to_be_visible()
            assert held
            held.pop().fulfill(json={key: release[key] for key in ["versionName", "versionCode", "sha256", "size"]})
            page.wait_for_timeout(450)
            expect(page.get_by_role("dialog", name="Доступно обновление", exact=True)).to_have_count(0)
            page.get_by_role("dialog").get_by_role("button", name="Закрыть", exact=True).click()
            expect(page.get_by_role("dialog", name="Доступно обновление", exact=True)).to_be_visible()
            page.get_by_role("dialog").get_by_role("button", name="Позже", exact=True).click()
        for agent, query in [(ANDROID_AGENT, android_query(code)), (ANDROID_AGENT + " OktaDeskMobile OktaDesk/12", ""), ("Desktop", "")]:
            with browser.new_context(user_agent=agent) as context:
                page = context.new_page()
                page.goto(origin + "/" + query + "#settings")
                expect(page.get_by_role("heading", name="Настройки", exact=True)).to_be_visible()
                expect(page.get_by_role("dialog", name="Доступно обновление", exact=True)).to_have_count(0)
    print("Android shell markers: old and current packages, download digest, defer, manual check and unavailable server passed", flush=True)


def check_mobile_target(action):
    action.scroll_into_view_if_needed()
    assert action.evaluate("""el=>{
      const r=el.getBoundingClientRect(), x=r.width/2, y=r.height/2;
      return r.width>=44 && r.height>=44 && el.scrollWidth<=el.clientWidth+1 &&
        r.left>=0 && r.right<=innerWidth+1 && r.top>=-1 && r.bottom<=innerHeight+1 &&
        [[x,y],[2,y],[r.width-2,y],[x,2],[x,r.height-2]].every(([dx,dy])=>
          el.contains(document.elementFromPoint(r.left+dx,r.top+dy)));
    }"""), (action, action.bounding_box())


def invoice_card_layout(browser, origin):
    with browser.new_context(viewport={"width":280, "height":653}, locale="ru-RU", has_touch=True,
                             is_mobile=True, reduced_motion="reduce") as context:
        page = context.new_page()
        page.goto(origin + "/#invoices")
        page.locator(".invoice-folder").filter(has_text="Кирова").first.tap()
        page.get_by_role("button", name="Загрузить первую накладную").tap()
        dialog = page.get_by_role("dialog", name="Загрузить накладную")
        dialog.get_by_role("combobox", name="Оплата").tap()
        page.get_by_role("option", name="Оплачено", exact=True).tap()
        dialog.get_by_label("Поставщик и номер (необязательно)").fill("Накладная для проверки")
        photo = ROOT / "public/desk-favicon-32.png"
        dialog.get_by_label("Выбрать файлы").set_input_files(str(photo))
        dialog.locator(".selected-files li").wait_for()
        dialog.get_by_role("button", name="Сохранить", exact=True).tap()

        status = page.locator(".archive-results [role=status][aria-live=polite]")
        expect(status).to_have_text(re.compile("Накладная сохранена.*1 накладная · 1 файл", re.S))
        toggle = page.locator(".document-toggle")
        download = page.locator(".archive-download")
        expect(toggle.locator(".invoice-payment")).to_have_text("Оплачено")
        for width in [280, 320, 343, 344, 345, 360, 375, 760, 761, 1024]:
            page.set_viewport_size({"width":width, "height":653})
            for size in [100, 125]:
                zoom = page.add_style_tag(content=f"html {{font-size:{size}% !important}}")
                assert toggle.evaluate("""button => {
                  const range=new Range();
                  return document.documentElement.scrollWidth<=innerWidth+1 &&
                    [...button.querySelectorAll('strong,small')].every(label=>{
                      const node=label.firstChild;
                      return [...node.data.matchAll(/[^ ]+/g)].every(word=>{
                        range.setStart(node,word.index);
                        range.setEnd(node,word.index+word[0].length);
                        return range.getClientRects().length===1;
                      });
                    });
                }"""), (width, size)
                check_mobile_target(toggle)
                check_mobile_target(download)
                zoom.evaluate("el=>el.remove()")
        page.set_viewport_size({"width":280, "height":653})
        toggle.focus()
        page.keyboard.press("Tab")
        expect(download).to_be_focused()
        with page.expect_download() as downloaded:
            download.tap()
        assert downloaded.value.path().read_bytes()==photo.read_bytes()
        toggle.press("Enter")
        expect(toggle).to_have_attribute("aria-expanded", "true")
        page.get_by_role("button", name="Убрать из списка", exact=True).tap()
        page.get_by_role("dialog", name="Убрать из списка?").get_by_role("button", name="Отмена").tap()
        toggle.tap()
        expect(toggle).to_have_attribute("aria-expanded", "false")
        page.reload()
        expect(status).to_have_text("1 накладная · 1 файл")
        expect(toggle).to_be_visible()
        page.set_viewport_size({"width":375, "height":667})
        toggle.tap()
        page.get_by_role("button", name="Убрать из списка", exact=True).tap()
        removal = page.get_by_role("dialog", name="Убрать из списка?")
        removal.get_by_role("button", name="Убрать", exact=True).tap()
        expect(removal).to_be_hidden()
        receipt = status.get_by_text("Накладная убрана из списка", exact=True)
        expect(receipt).to_be_visible()
        expect(page.locator(".toast").filter(has_text="Накладная убрана из списка")).to_have_count(0)
        page.get_by_role("button", name="Okta-Desk · Главная").tap()
        expect(receipt).to_have_count(0)
        writeoffs = page.get_by_role("button", name="Списания", exact=True)
        expect(writeoffs).to_be_visible()
        check_mobile_target(writeoffs)
        writeoffs.tap()
        expect(page.get_by_role("button", name="Добавить списание")).to_be_visible()


def grant_card_layout(browser, origin):
    # Local read-only fixtures. No key is requested or displayed.
    sample = dict(channel="api", name="Технический помощник", requester="Руководитель", days=0,
                  scopes=["support.read"], status="approved")
    rows = [sample, dict(sample, status="active", days=7, scopes=["shift.read"]),
            dict(sample, status="pending"), dict(sample, status="revoked"),
            dict(sample, status="expired"), dict(sample, name="А"*64, channel="mcp", status="expired")]
    with browser.new_context(viewport={"width":344, "height":882}, locale="ru-RU", has_touch=True,
                             is_mobile=True, reduced_motion="reduce") as context:
        page = context.new_page()
        page.route("**/api/grants/*", lambda route: route.abort())
        page.route("**/api/grants", lambda route: route.fulfill(json={"items":[dict(row, id=str(i)) for i,row in enumerate(rows)]}))
        page.goto(origin + "/#assistants")
        cards = page.locator(".grant-card")
        expect(cards).to_have_count(len(rows))
        create = page.get_by_role("button", name="Выдать доступ", exact=True)
        dialog = page.get_by_role("dialog", name="Выдать доступ", exact=True)
        card = cards.first
        expect(card.locator(".grant-status")).to_have_text("Можно получить токен")
        assert not cards.last.locator(".grant-actions button").count()
        for width in [280, 320, 344, 375]:
            page.set_viewport_size({"width":width, "height":882})
            for size in [100, 125]:
                zoom = page.add_style_tag(content=f"html {{font-size:{size}% !important}}")
                check_mobile_target(create)
                assert card.evaluate("""card => {
                  const title=card.querySelector('h2'), node=title.firstChild, range=new Range();
                  const lines=new Set();
                  for(const word of node.data.matchAll(/[^ ]+/g)){
                    range.setStart(node,word.index);range.setEnd(node,word.index+word[0].length);
                    const rects=range.getClientRects();
                    if(rects.length!==1)return false;
                    lines.add(rects[0].top);
                  }
                  return lines.size<=2 && title.offsetWidth>120;
                }"""), (width, size)
                assert cards.evaluate_all("""cards => cards.every(card=>{
                  const box=card.getBoundingClientRect();
                  if(card.scrollWidth>card.clientWidth+1 || box.right>innerWidth+1 || box.left<0)return false;
                  const buttons=Array.from(card.querySelectorAll('.grant-actions button'));
                  return buttons.every((button,i)=>{
                    const r=button.getBoundingClientRect(), style=getComputedStyle(button);
                    return r.width>=44 && r.height>=44 && r.left-box.left>=10 && box.right-r.right>=10 &&
                      parseFloat(style.paddingLeft)>=10 && parseFloat(style.paddingRight)>=10 &&
                      button.scrollWidth<=button.clientWidth+1 && (!i||r.top-buttons[i-1].getBoundingClientRect().bottom>=7);
                  });
                })"""), (width, size)
                zoom.evaluate("el=>el.remove()")
        page.set_viewport_size({"width":344, "height":882})
        for keyboard in [True, False]:
            if keyboard:
                create.focus()
                page.keyboard.press("Tab")
                page.keyboard.press("Shift+Tab")
                expect(create).to_be_focused()
                assert create.evaluate("el=>parseFloat(getComputedStyle(el).outlineWidth)>0")
                page.keyboard.press("Enter")
            else:
                create.tap()
            expect(dialog).to_be_visible()
            page.keyboard.press("Escape")
            expect(create).to_be_focused()
            check_mobile_target(create)
        issue = card.get_by_role("button", name="Получить токен", exact=True)
        revoke = card.get_by_role("button", name="Отозвать доступ", exact=True)
        for button in [issue,revoke]:
            check_mobile_target(button)
        issue.focus()
        page.keyboard.press("Tab")
        expect(revoke).to_be_focused()
        assert revoke.evaluate("el=>parseFloat(getComputedStyle(el).outlineWidth)>0")
        page.keyboard.press("Enter")
        expect(page.get_by_role("dialog",name="Отозвать доступ?")).to_be_visible()
        page.keyboard.press("Escape")
        expect(revoke).to_be_focused()


def working_bot_permissions(browser, origin):
    with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        # Exercise both clipboard outcomes without copying anything.
        page.add_init_script("""Object.defineProperty(navigator,'clipboard',{value:{
          writeText:async()=>{if(window.refuseCopy)throw Error('Unavailable')}
        }})""")
        page.goto(origin + "/#assistants")
        create = page.get_by_role("button", name="Выдать доступ", exact=True)
        status = page.locator('.grant-feedback.section-intro [role=status]')
        create.click()
        dialog = page.get_by_role("dialog")
        dialog.get_by_label("Имя помощника").fill("Тест рабочего токена")
        dialog.get_by_role("combobox", name="Срок действия, Бессрочно").wait_for()
        dialog.get_by_label("Читать темы и сообщения руководства").check()
        dialog.get_by_role("button", name="Выдать доступ").click()
        card = page.locator(".grant-card").filter(has_text="Тест рабочего токена")
        expect(status).to_have_text("Разрешение сохранено")
        expect(create).to_be_focused()
        card.get_by_role("button", name="Изменить права").click()
        assert not status.inner_text()
        assert dialog.get_by_label("Читать темы и сообщения руководства").is_checked()
        dialog.get_by_label("Читать темы и сообщения руководства").uncheck()
        dialog.get_by_label("Читать чек-листы").check()
        page.route("**/api/grants/permissions", lambda route: route.fulfill(status=409, json={"error":"Повторите изменение"}), times=1)
        save = dialog.get_by_role("button", name="Сохранить права")
        save.click()
        expect(dialog.get_by_role("alert")).to_have_text("Повторите изменение")
        assert not status.inner_text()
        save.click()
        expect(status).to_have_text("Разрешение сохранено")
        card.get_by_text(re.compile("Читать чек-листы")).wait_for()
        assert "Читать темы и сообщения руководства" not in card.inner_text()
        card.get_by_role("button", name="Получить токен").click()
        field = dialog.get_by_role("textbox", name="Токен бота")
        token = field.input_value()
        assert re.fullmatch(r"okb_[a-f0-9]{64}", token)
        assert not status.inner_text()
        copy = dialog.get_by_role("button", name="Скопировать", exact=True)
        copy_status = dialog.locator('[role=status][aria-atomic=true]')
        position = copy.bounding_box()
        copy.tap()
        expect(copy_status).to_have_text("Токен скопирован")
        assert copy.bounding_box() == position
        page.evaluate("window.refuseCopy = true")
        copy.click()
        expect(copy_status).to_have_text("Токен выделен для копирования")
        assert field.evaluate("e => e===document.activeElement && !e.selectionStart && e.selectionEnd===e.value.length")
        dialog.get_by_role("button", name="Готово").click()
        assert not page.locator(".toast").filter(has_text="Токен").count()
        page.reload()
        card.get_by_role("button", name="Показать токен").click()
        assert field.input_value() == token
        dialog.get_by_role("button", name="Готово").click()
        revoke = card.get_by_role("button", name="Отозвать доступ")
        revoke.click()
        dialog.get_by_role("button", name="Отмена").click()
        assert not status.inner_text()
        revoke.click()
        dialog.get_by_role("button", name="Отозвать", exact=True).click()
        expect(status).to_have_text("Доступ отозван")
        card.get_by_role("button", name="Удалить токен").click()
        dialog.get_by_role("button", name="Удалить", exact=True).click()
        card.wait_for(state="detached")
        expect(status).to_have_text("Токен удалён")

        # Resolve the synthetic request only after leaving its page.
        pending = []
        page.route("**/api/grants/request", lambda route: pending.append(route), times=1)
        create.press("Enter")
        dialog.get_by_label("Имя помощника").fill("Тест перехода")
        with page.expect_request("**/api/grants/request"):
            dialog.get_by_role("button", name="Выдать доступ").click()
        page.evaluate("location.hash='#settings'")
        page.locator(".page-settings h1").wait_for()
        with page.expect_response("**/api/grants/request"):
            pending.pop().fulfill(status=200, json={"ok": True})
        assert not page.get_by_text("Разрешение сохранено", exact=True).count()
        page.get_by_role("button", name=re.compile("^Боты и токены")).click()
        expect(create).to_be_visible()
        assert not status.inner_text()
        assert not page.locator(".toast").filter(has_text="Разрешение сохранено").count()
    print("Owner issued, reopened, revoked and deleted a bot token in the mobile form", flush=True)


def main():
    registration = runpy.run_path(str(ROOT / "scripts/check-choice-ui.py"))["verify"]
    code = json.loads((ROOT / "android/release.json").read_text())["versionCode"]
    executable = os.getenv("CHROMIUM_PATH") or shutil.which("chromium")
    with staff_preview() as origin, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=executable)
        try:
            followups = runpy.run_path(str(ROOT / "scripts/check-support-followups.py"))
            with staff_preview(with_roster=True, roster_names=("Альфа", "Бета"), chat_colleagues=True) as support_origin:
                followups["verify"](browser, support_origin, ANDROID_AGENT)
            with staff_preview(chat_colleagues=True) as video_origin:
                followups["composer_actions"](browser, video_origin)
                followups["inline_chat_media"](browser, video_origin)
                followups["video_from_gallery"](browser, video_origin)
            with staff_preview() as expense_origin:
                followups["shared_expenses_live_refresh"](browser, expense_origin)
            with staff_preview() as expense_restore_origin:
                followups["shared_expenses_wallet_restore"](browser, expense_restore_origin)
            with staff_preview(chat_colleagues=True, prepare=followups["prepare_badging"]) as badge_origin:
                with browser.new_context(is_mobile=True, has_touch=True, viewport={"width": 393, "height": 852},
                                         user_agent=ANDROID_AGENT) as context:
                    followups["launcher_badge"](context.new_page(), badge_origin)
            with staff_preview() as compact_expense_origin:
                followups["compact_expense_history"](browser, compact_expense_origin)
            android_notification_offers(browser, origin)
            narrow_push_offers(browser, origin)
            android_package_offers(browser, origin)
            with staff_preview() as invoice_origin:
                invoice_card_layout(browser, invoice_origin)
            grant_card_layout(browser, origin)
            working_bot_permissions(browser, origin)
            anonymous_replies(browser, origin)
            runpy.run_path(str(ROOT / "scripts/check-avatar-fallback.py"))["verify"](browser)
            runpy.run_path(str(ROOT / "scripts/check-guide-media-refresh.py"))["verify"](browser)
            action_layouts(browser, origin)
            material_writer_controls(browser)
            team_role_matrix_controls(browser)
            section_title_text_bounds(browser,origin)
            narrow_month_buttons(browser,origin)
            stable_section_navigation(browser,origin)
            recovery = runpy.run_path(str(ROOT / "scripts/check-section-recovery.py"))
            with staff_preview(chat_colleagues=True) as local:
                recovery["section"](browser, local)
                recovery["poker"](browser, local)
            delegated_profile_confirmations(browser)
            touch_section_tabs(browser, origin)
            fingerprints = set()
            for width, height, theme in [(360, 740, "dark"), (768, 1024, "light")]:
                measurements = []
                for android in (False, True):
                    options = {"viewport": {"width": width, "height": height}, "is_mobile": True,
                               "has_touch": True, "color_scheme": theme, "reduced_motion": "reduce"}
                    if android:
                        options["user_agent"] = ANDROID_AGENT
                    with browser.new_context(**options) as context:
                        page = context.new_page()
                        errors = []
                        page.on("pageerror", lambda error: errors.append(str(error)))
                        fingerprints.add(registration(page, origin, code if android else None))
                        measurements.append(workspace(page, origin, code if android else None))
                        assert not errors, errors
                web, android = measurements
                for name in web:
                    assert all(abs(x - y) <= 1 for x, y in zip(web[name], android[name])), (name, web, android)
                print(f"{width} px {theme}: registration, {len(web)} workspace controls and transitions match")
            assert fingerprints == {json.loads((ROOT / "dist/client/desk-version.json").read_text())["build"]}
            for platform in (None, code):
                verify_poker_table_chat(browser, platform)
                verify_poker_invite_route(browser, platform)
                verify_poker_midnight(browser, platform)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
