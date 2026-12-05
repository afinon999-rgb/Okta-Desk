"""Compare core staff workflows in web and Android layouts using an isolated database."""
import contextlib
from datetime import datetime, timezone
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import sqlite3
import subprocess
import tempfile

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ANDROID_AGENT = ("Mozilla/5.0 (Linux; Android 13; Pixel 5) AppleWebKit/537.36 "
                 "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36")


@contextlib.contextmanager
def staff_preview(as_owner=True, clock_file=None, with_roster=False, roster_names=("Тестовая Смена",), chat_colleagues=False):
    with tempfile.TemporaryDirectory(prefix="okta-desk-ui-") as runtime:
        command = ["node", "scripts/preview.mjs", "--host", "127.0.0.1",
                   "--port", "0", "--runtime-dir", runtime]
        if clock_file is not None:
            clock = Path(runtime) / "poker-clock.mjs"
            clock.write_text("import {readFileSync} from 'node:fs';\n"
                             f"Date.now = () => Number(readFileSync({json.dumps(str(clock_file))}, 'utf8'));\n")
            command[1:1] = ["--import", str(clock)]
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
                    "full_name": "Тестовый Профиль", "birth_date": "1996-02-29",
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
            yield origin
        finally:
            process.terminate()
            process.wait(timeout=10)


def workspace(page, origin, android_code=None):
    dimensions = {}
    query = f"?desk_android={android_code}" if android_code else ""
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
    capture("Папки чата", modes)
    modes.get_by_role("button", name="Чат руководства").click()
    page.get_by_role("complementary", name="Темы руководства").wait_for()
    filters = page.get_by_role("button", name="Поиск и фильтры")
    if not page.get_by_placeholder("Название темы или эмодзи").is_visible():
        filters.click()
    search = page.get_by_placeholder("Название темы или эмодзи")
    search.fill("проверка")
    assert search.input_value() == "проверка"
    capture("Поиск руководства", search)
    modes.get_by_role("button", name="Личные").click()
    direct = page.get_by_placeholder("Имя или последнее сообщение")
    direct.fill("проверка")
    capture("Личные сообщения", direct)

    tab("Материалы")
    directory = page.get_by_role("navigation", name="Каталог техкарт")
    capture("Техкарты", directory)
    for section in ("Кухня", "Бар · Москва", "Бар · КМВ"):
        assert directory.get_by_role("button", name=section, exact=True).is_visible()
    directory.get_by_role("button", name="Кухня", exact=True).click()
    page.get_by_role("heading", name="Техкарты · Кухня", exact=True).wait_for()
    assert page.url.endswith("#materials/recipes/kitchen")
    tab("Материалы")
    sections = page.get_by_role("navigation", name="Разделы материалов")
    assert sections.get_by_role("button").all_text_contents() == [
        "ТК и Обучение", "Инструкции и чек-листы", "График смен", "Должностные", "Бой посуды"]
    library = page.get_by_role("group", name="ТК и Обучение")
    library.get_by_role("button", name="Обучение", exact=True).click()
    page.get_by_role("group", name="Направление обучения").get_by_role("button", name="Кухня").click()
    assert page.url.endswith("#materials/training/kitchen")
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
    return dimensions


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
            page.goto(origin + (f"/?desk_android={android_code}" if android_code else "/"))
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
            context.set_offline(False)
            with page.expect_response(lambda r: "/api/poker" in r.url) as reply:
                page.evaluate("window.dispatchEvent(new Event('online'))")
            assert reply.value.json()["paused"]
            clock.write_text(str(midnight))
            page.clock.fast_forward(901_000)
            page.locator(".pk-room, .pk-tables").wait_for()
            assert page.evaluate("fetch('/api/poker').then(r => r.json()).then(game => game.wallet)") == 0
            if page.locator(".pk-wallet-number").is_visible():
                assert page.locator(".pk-wallet-number").inner_text() == "0"
            else:
                assert page.locator(".pk-join").is_disabled()
            print(f"{'Android' if android_code else 'Web'}: open game pauses at 23:45 and reopens with zero chips at Moscow midnight", flush=True)


def anonymous_replies(browser, origin):
    import uuid
    subject = "Проверка ответа " + uuid.uuid4().hex[:8]
    with browser.new_context() as owner, browser.new_context(service_workers="block") as employee:
        headers = {"origin": origin}
        email = uuid.uuid4().hex + "@example.test"
        form = {"email": email, "password": "test-letter-session", "role": "barista", "format": "brew",
                "workplace": "kirova", "full_name": "Проверочный Сотрудник", "gender": "female", "birth_date": "1996-02-29"}
        assert employee.request.post(origin + "/api/auth/apply", headers=headers, data=form).ok
        login = employee.request.post(origin + "/api/auth/login", headers=headers, data={"email": email, "password": form["password"]})
        assert login.ok
        # Forward the real HTTPS-only session cookie inside this loopback HTTP fixture.
        session = login.headers["set-cookie"].split(";", 1)[0]
        def local_device(context):
            def authenticated(route):
                response = route.fetch(headers={**route.request.headers, "cookie": session}, max_redirects=0)
                route.fulfill(response=response)
            context.route(origin + "/api/**", authenticated)
        local_device(employee)
        identity = employee.request.get(origin + "/api/state", headers={"cookie": session}).json()["viewer"]
        assert not identity["staff_access"] and not identity["is_owner"]
        assert owner.request.post(origin + "/api/staff/email-decision", headers=headers,
                                  data={"id": identity["id"], "status": "approved", "role": "barista", "format": "brew"}).ok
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
        assert form["full_name"] not in inbox.inner_text() and email not in inbox.inner_text()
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
        with browser.new_context(service_workers="block") as fresh:
            local_device(fresh)
            page = fresh.new_page()
            page.goto(origin + "/#letters")
            page.get_by_role("button", name="Отправить владельцу").wait_for()
            assert not page.get_by_text(subject).count()
    print("Anonymous owner reply received, read and remembered in the employee session", flush=True)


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
        page.get_by_role("button", name="Добавить расход", exact=True).click()
        dialog = page.get_by_role("dialog", name="Новый расход")
        description = dialog.locator('input[name="description"]')
        category = dialog.locator('select[name="category"]')
        labels = category.locator("option").all_text_contents()
        assert len(set(labels)) == len(labels) and not any(text.startswith("Авто ·") or text == "Авто" for text in labels)
        description.fill("Такси до кафе")
        assert category.input_value() == "transport"
        dialog.get_by_role("combobox", name=re.compile("Категория")).click()
        page.get_by_role("option", name="Кафе", exact=True).click()
        description.fill("Бензин")
        assert category.input_value() == "cafe"
        dialog.get_by_role("button", name="Определить по описанию").click()
        assert category.input_value() == "car"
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
        page.goto(origin + "/#materials")
        nav = page.get_by_role("navigation", name="Разделы материалов")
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
        device.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [
            {"x": held["x"] + held["width"] / 2, "y": held["y"] + held["height"] / 2}]})
        menu = page.get_by_role("dialog")
        menu.wait_for(timeout=3000)
        device.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        menu.get_by_role("button", name=re.compile("уведомления")).wait_for(timeout=3000)
        menu.get_by_role("button", name="Закрыть", exact=True).tap()
        menu.wait_for(state="hidden")
        swipe_content(row, -85)
        nav.get_by_role("button", name="Общие чаты", pressed=True).wait_for()
        for label, direction in [("Чат руководства", -85), ("Личные", -85), ("Чат руководства", 85), ("Общие чаты", 85)]:
            if label == "Личные":
                swipe_content(page.locator("main h1").first, direction)
            else:
                swipe(direction)
            nav.get_by_role("button", name=label, pressed=True).wait_for(timeout=5000)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    print("Diary, materials and chat switch from content and tabs. Nested filters, controls and edge gestures work independently", flush=True)


def android_package_offers(browser, origin):
    release = json.loads((ROOT / "android/release.json").read_text())
    code = release["versionCode"]
    for installed in (code - 1, code):
        with browser.new_context(user_agent=ANDROID_AGENT, is_mobile=True, has_touch=True) as context:
            page = context.new_page()
            with page.expect_response(lambda response: response.url == origin + "/api/mobile/release") as result:
                page.goto(f"{origin}/?desk_android={installed}#settings")
            assert result.value.json()["versionCode"] == code
            banner = page.get_by_role("complementary", name="Обновление для Android")
            button = page.get_by_role("button", name=re.compile("^Проверить обновление APK"))
            if installed < code:
                link = banner.get_by_role("link", name="Скачать APK")
                link.wait_for()
                payload = context.request.get(origin + link.get_attribute("href"))
                assert payload.ok and hashlib.sha256(payload.body()).hexdigest() == release["sha256"]
                banner.get_by_role("button", name="Позже").click()
                banner.wait_for(state="hidden")
            button.click()
            if installed < code:
                page.get_by_role("link", name="Скачать APK " + release["versionName"], exact=True).wait_for()
                page.get_by_text("Доступен APK " + release["versionName"] + ".", exact=True).wait_for()
            else:
                page.get_by_text("Установлен актуальный APK " + release["versionName"] + f" (сборка {code}).", exact=True).wait_for()
                assert not banner.is_visible()
            page.route("**/api/mobile/release", lambda route: route.fulfill(status=503, body=""))
            button.click()
            page.get_by_text("Не удалось проверить APK. Попробуйте ещё раз.", exact=True).wait_for()
            assert not page.get_by_role("link", name="Скачать APK " + release["versionName"], exact=True).is_visible()
    print("Android shell markers: old and current packages, download digest, defer, manual check and unavailable server passed", flush=True)


def working_bot_permissions(browser, origin):
    with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        page.goto(origin + "/#assistants")
        page.get_by_role("button", name="Выдать доступ", exact=True).click()
        dialog = page.get_by_role("dialog")
        dialog.get_by_label("Имя помощника").fill("Тест рабочего токена")
        dialog.get_by_role("combobox", name="Срок действия, Бессрочно").wait_for()
        dialog.get_by_label("Читать темы и сообщения руководства").check()
        dialog.get_by_role("button", name="Выдать доступ").click()
        card = page.locator(".grant-card").filter(has_text="Тест рабочего токена")
        card.get_by_role("button", name="Изменить права").click()
        assert dialog.get_by_label("Читать темы и сообщения руководства").is_checked()
        dialog.get_by_label("Читать темы и сообщения руководства").uncheck()
        dialog.get_by_label("Читать чек-листы").check()
        dialog.get_by_role("button", name="Сохранить права").click()
        card.get_by_text(re.compile("Читать чек-листы")).wait_for()
        assert "Читать темы и сообщения руководства" not in card.inner_text()
        card.get_by_role("button", name="Получить токен").click()
        field = dialog.get_by_role("textbox", name="Токен бота")
        token = field.input_value()
        assert re.fullmatch(r"okb_[a-f0-9]{64}", token)
        dialog.get_by_role("button", name="Готово").click()
        page.reload()
        card.get_by_role("button", name="Показать токен").click()
        assert field.input_value() == token
        dialog.get_by_role("button", name="Готово").click()
        card.get_by_role("button", name="Отозвать доступ").click()
        dialog.get_by_role("button", name="Отозвать", exact=True).click()
        card.get_by_role("button", name="Удалить токен").click()
        dialog.get_by_role("button", name="Удалить", exact=True).click()
        card.wait_for(state="detached")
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
            android_package_offers(browser, origin)
            working_bot_permissions(browser, origin)
            anonymous_replies(browser, origin)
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
                verify_poker_midnight(browser, platform)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
