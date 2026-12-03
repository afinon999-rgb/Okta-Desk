"""Compare core staff workflows in web and Android layouts using an isolated database."""
import contextlib
from datetime import datetime, timezone
import http.client
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import tempfile

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ANDROID_AGENT = ("Mozilla/5.0 (Linux; Android 13; Pixel 5) AppleWebKit/537.36 "
                 "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36")


@contextlib.contextmanager
def staff_preview(as_owner=True, clock_file=None):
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
    page.get_by_role("button", name="График смен", exact=True).click()
    teams = page.get_by_role("group", name="Направление графика")
    teams.get_by_role("button", name="Бар", exact=True).click()
    assert teams.get_by_role("button", name="Бар", exact=True).get_attribute("aria-pressed") == "true"
    selector = page.get_by_role("combobox", name=re.compile("^Точка для графика"))
    selector.click()
    locations = page.get_by_role("dialog", name="Точка для графика")
    capture("Выбор точки графика", locations)
    locations.get_by_role("button", name="Закрыть список").click()

    tab("Дневник")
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
    assert not grant.get_by_role("checkbox", name="Читать темы и сообщения").count()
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


def main():
    registration = runpy.run_path(str(ROOT / "scripts/check-choice-ui.py"))["verify"]
    code = json.loads((ROOT / "android/release.json").read_text())["versionCode"]
    executable = os.getenv("CHROMIUM_PATH") or shutil.which("chromium")
    with staff_preview() as origin, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=executable)
        try:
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
