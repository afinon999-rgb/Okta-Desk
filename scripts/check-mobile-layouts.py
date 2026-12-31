"""Run the same staff UI on WebKit, Chromium and a folding viewport with a live draft."""
from datetime import date, datetime, timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import sqlite3
import time
import uuid
from contextlib import closing

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
shared = runpy.run_path(str(ROOT / "scripts/check-workspace-ui.py"))
registration = runpy.run_path(str(ROOT / "scripts/check-choice-ui.py"))["verify"]


def payroll_actions(browser, origin):
    with browser.new_context(viewport={"width": 320, "height": 667}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        page.goto(origin + "/#payroll")
        for label in ("Добавить человека", "Добавить смену", "Начислить премию"):
            button = page.get_by_role("button", name=label, exact=True)
            button.wait_for()
            box = button.bounding_box()
            assert box["x"] >= 0 and box["x"] + box["width"] <= 320, (label, box)
        page.get_by_role("button", name="Начислить премию", exact=True).click()
        expect(page.get_by_role("dialog")).to_be_visible()


def route_indicator(browser, origin):
    with browser.new_context(viewport={"width": 393, "height": 852}, is_mobile=True, has_touch=True,
                             locale="ru-RU", reduced_motion="no-preference") as context:
        page=context.new_page()
        page.goto(origin + "/#overview")
        page.locator(".board-grid").wait_for()
        for route in ["tasks", "overview"]:
            page.evaluate("route => {location.hash=route}", route)
            page.wait_for_function("""route => document.querySelector('main.page-'+route) !== null""", arg=route)
            nav=page.get_by_role("navigation", name="Нижнее меню")
            assert nav.locator("button.active").count()==1
            assert nav.locator("button").evaluate_all("""buttons => buttons.every(button => {
              const icon=button.querySelector('.mobile-nav-icon'), active=button.getAttribute('aria-current')==='page';
              const bg=getComputedStyle(icon).backgroundColor, ink=getComputedStyle(icon.querySelector('svg')).color;
              return active ? bg !== 'rgba(0, 0, 0, 0)' && bg !== ink : bg === 'rgba(0, 0, 0, 0)';
            })"""), route


def bottom_navigation_geometry(browser, origin, engine):
    """Separate stale VisualViewport reports, real browser resizing and a focused keyboard."""
    apple = engine == "webkit"
    sizes = [(320, 568, 0), (393, 852, 34), (430, 932, 34), (852, 393, 21), (744, 1133, 34)] if apple else [
        (344, 882, 0), (673, 841, 24), (915, 412, 16)]
    trims = (0, 12, 34, 52, 90)
    for width, height, safe_bottom in sizes:
        for installed in ((False, True) if apple else (False,)):
            tablet = apple and width == 744
            compact = apple and not tablet and width < height and (installed or safe_bottom > 16)
            agent = ('Mozilla/5.0 (' + ('iPad' if tablet else 'iPhone') +
                     '; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1') if apple else shared['ANDROID_AGENT']
            with browser.new_context(viewport={"width": width, "height": height}, user_agent=agent,
                                     is_mobile=True, has_touch=True) as context:
                if apple:
                    context.add_init_script("""(() => {
                        const media=window.matchMedia.bind(window), supports=CSS.supports.bind(CSS);
                        window.matchMedia=q=>q==='(display-mode:standalone)'?{matches:INSTALLED}:media(q);
                        CSS.supports=(...args)=>args[0]==='-webkit-touch-callout'?true:supports(...args);
                    })()""".replace("INSTALLED", "true" if installed else "false"))
                context.add_init_script("""(() => {
                    let trim = 0;
                    const viewport = window.visualViewport;
                    const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height').get;
                    Object.defineProperty(viewport, 'height', {get: () => height.call(viewport) - trim});
                    window.setTestBottomTrim = pixels => {
                        trim = pixels;
                        viewport.dispatchEvent(new Event('resize'));
                    };
                })()""")

                def model_system_inset(route):
                    response = route.fetch()
                    css = response.text().replace("env(safe-area-inset-bottom,0px)", f"{safe_bottom}px")
                    if installed:
                        # Linux WebKit models installed Apple presentation explicitly.
                        css = (css.replace("(display-mode:standalone)", "(min-width:0px)")
                               .replace("(display-mode:browser)", "(max-width:0px)")
                               .replace("(-webkit-touch-callout:none)", "(display:grid)"))
                    route.fulfill(response=response, body=css)

                context.route("**/*.css", model_system_inset)
                page = context.new_page()
                page.goto(origin + "/#overview")
                page.get_by_role("navigation", name="Нижнее меню").wait_for()

                page.wait_for_function("expected=>document.documentElement.hasAttribute('data-installed-iphone')===expected", arg=bool(apple and installed and not tablet))
                page.wait_for_function("expected=>document.documentElement.hasAttribute('data-iphone-safari-nav')===expected", arg=bool(apple and not installed and not tablet and width < height and safe_bottom > 16))

                def geometry(cover, expected):
                    label_inset = expected if compact and cover == 0 else expected + 1 if installed else -1
                    page.wait_for_function("""([cover, expected, labelInset]) => {
                        const nav = document.querySelector('.mobile-nav');
                        const buttons = Array.from(nav.querySelectorAll('button'));
                        const edge = nav.getBoundingClientRect().bottom;
                        const labels=buttons.map(b=>b.lastElementChild.getBoundingClientRect());
                        return Math.abs(edge - (innerHeight - cover)) < 2 && buttons.length === 5 &&
                          buttons.every((button,i) => {
                            const rect = button.getBoundingClientRect(),label=labels[i];
                            return rect.height >= 44 && rect.width >= 44 && rect.left>=-1 && rect.right<=innerWidth+1 &&
                              Math.abs(edge - rect.bottom - expected) < 1 && button.scrollWidth<=button.clientWidth+1 &&
                              label.left>=rect.left-1 && label.right<=rect.right+1 &&
                              (labelInset<0 || Math.abs(edge-label.bottom-labelInset)<1) &&
                              (!i || labels[i-1].right<=label.left+0.4) &&
                              button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)) &&
                              button.contains(document.elementFromPoint(label.x+label.width/2,label.bottom-.5));
                          });
                    }""", arg=[cover, expected, label_inset], timeout=4000)

                resting_inset = min(16, safe_bottom) if compact else max(2, safe_bottom)
                for route in ("overview", "topics", "materials", "notebook", "expenses", "more", "settings"):
                    page.evaluate("route => {location.hash=route}", route)
                    page.locator("main.page-" + route).wait_for()
                    if route=="overview":
                        page.locator('.overview-backdrop').wait_for(state="attached")
                        assert page.locator('.overview-backdrop').count()==1, 'Home must render exactly one backdrop'
                        iphone = apple and not tablet
                        check_background = """iphone => {
                            const bg=document.querySelector('.overview-backdrop'),header=document.querySelector('.board-header');
                            if(!bg||document.querySelectorAll('.overview-backdrop').length!==1)return false;
                            const rect=bg.getBoundingClientRect();
                            if(!iphone)return getComputedStyle(bg).position==='fixed' &&
                              Math.abs(rect.top-header.getBoundingClientRect().bottom+parseFloat(getComputedStyle(header).borderBottomWidth))<1;
                            const frame=bg.parentElement,nav=document.querySelector('.mobile-nav'),bounds=frame.getBoundingClientRect();
                            return frame.matches('.overview-frame') && !frame.closest('main') &&
                              getComputedStyle(bg).position==='absolute' && getComputedStyle(bg).pointerEvents==='none' &&
                              getComputedStyle(frame).pointerEvents==='none' && getComputedStyle(frame).overflow==='hidden' &&
                              Math.abs(bounds.top-header.getBoundingClientRect().bottom)<1 &&
                              Math.abs(bounds.bottom-nav.getBoundingClientRect().top)<1 &&
                              Math.abs(rect.top-bounds.top)<1 && Math.abs(rect.left-bounds.left)<1 &&
                              Math.abs(rect.right-bounds.right)<1;
                        }"""
                        page.wait_for_function(check_background,arg=iphone,timeout=4000)
                        before=page.locator('.overview-backdrop').bounding_box()
                        page.locator('#main-workspace').evaluate('main=>main.scrollTop=150')
                        page.wait_for_function(check_background,arg=iphone,timeout=4000)
                        after=page.locator('.overview-backdrop').bounding_box()
                        assert all(abs(after[key]-before[key])<1 for key in ('x','y','width','height')), (before,after)
                        page.locator('#main-workspace').evaluate('main=>main.scrollTop=0')
                    for trim in trims:
                        # A stale report without focus never lifts the resting bar.
                        page.evaluate("pixels => window.setTestBottomTrim(pixels)", trim)
                        geometry(0, resting_inset)
                    page.evaluate("window.setTestBottomTrim(0)")
                    for trim in trims:
                        # Dynamic browser chrome resizes the actual viewport, rather than faking a keyboard.
                        page.set_viewport_size({"width":width,"height":height-trim})
                        geometry(0, resting_inset)
                    page.set_viewport_size({"width":width,"height":height})
                    page.evaluate("""() => {
                        const input=document.createElement('textarea');input.id='geometry-keyboard';
                        input.style.cssText='position:fixed;left:0;top:0;width:1px;height:1px';
                        document.body.append(input);input.focus({preventScroll:true});
                    }""")
                    for trim in trims:
                        cover=max(120,min(200,height-300))+trim
                        page.evaluate("pixels => window.setTestBottomTrim(pixels)", cover)
                        geometry(cover, max(2, safe_bottom-cover) if installed else max(2, safe_bottom))
                    page.evaluate("document.getElementById('geometry-keyboard').remove();window.setTestBottomTrim(0)")
                    geometry(0,resting_inset)
                print(f"{engine} {width}×{height} installed={installed}: stale, browser and keyboard bottom geometry passed", flush=True)


def check_roster_period(browser, origin):
    with browser.new_context(viewport={"width": 393, "height": 852}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        refreshes = []
        page.on("request", lambda req: refreshes.append(req.url) if "/api/schedule/check" in req.url else None)
        page.goto(origin + "/#materials/schedule/kitchen")
        for area in ["Кухня", "Бар"]:
            page.get_by_role("group", name="Направление графика").get_by_role("button", name=area).click()
            table = page.get_by_role("region", name=area + " · Кирова", exact=True)
            headers = table.locator("thead time")
            headers.nth(28).wait_for(state="attached")
            today = date.fromisoformat(table.locator('time[aria-current="date"]').get_attribute("datetime"))
            expected = [(today + timedelta(days=n)).isoformat() for n in range(-14, 15)]
            assert headers.evaluate_all("els => els.map(el => el.dateTime)") == expected
            assert table.locator(".roster-mark").all_text_contents() == (["У"] if area == "Бар" else ["1"]) * 3
            page.wait_for_function("""label => {
              const box=document.querySelector('[role=region][aria-label="'+label+'"]');
              if (!box) return false;
              const selected=box.querySelector('th[data-selected]').getBoundingClientRect();
              const left=box.querySelector('thead th').getBoundingClientRect().right;
              const right=box.getBoundingClientRect().right;
              return Math.abs(selected.left+selected.right-left-right)<8 &&
                box.scrollLeft>0 && box.scrollLeft+box.clientWidth<box.scrollWidth;
            }""", arg=area + " · Кирова")
        employee = page.get_by_role("combobox", name="Сотрудник")
        employee.click()
        page.get_by_role("option", name="Тестовая Смена").click()
        kitchen = page.get_by_role("group", name="Направление графика").get_by_role("button", name="Кухня")
        retry = page.get_by_role("button", name="Повторить загрузку")
        dates = page.get_by_role("region", name="Кухня · Кирова", exact=True).locator("thead time")
        published = "**/api/schedule/published?*"
        requests = []
        page.on("request", lambda req: requests.append(req.url) if "/api/schedule/published?" in req.url else None)

        def unavailable(route):
            assert route.request.method == "GET"
            route.fulfill(status=503, json={"error": "Нет связи с графиком"})

        # A transient error should now recover without a manual action.
        page.route(published, unavailable, times=1)
        kitchen.click()
        dates.nth(28).wait_for(state="attached")
        assert len(requests) == 2 and len(set(requests)) == 1, requests
        assert "Все сотрудники" in employee.get_attribute("aria-label")
        assert not retry.is_visible()

        # Preserve the manual retry and reset checks for a sustained outage.
        page.get_by_role("group", name="Направление графика").get_by_role("button", name="Бар").click()
        page.get_by_role("region", name="Бар · Кирова", exact=True).locator("thead time").nth(28).wait_for(state="attached")
        employee.click()
        page.get_by_role("option", name="Тестовая Смена").click()
        requests.clear()
        page.route(published, unavailable)
        kitchen.click()
        retry.wait_for()
        assert len(requests) == 3 and len(set(requests)) == 1, requests
        assert "Все сотрудники" in employee.get_attribute("aria-label")
        page.unroute(published, unavailable)
        retry.click()
        dates.nth(28).wait_for(state="attached")
        assert len(requests) == 4 and len(set(requests)) == 1, requests
        assert not retry.is_visible()
        assert not refreshes, refreshes


def other_sections(page, invoice_title):
    def open_section(label):
        page.locator("nav.mobile-nav:visible, nav.desktop-nav:visible").get_by_role("button", name="Разделы").click()
        links = page.get_by_role("navigation", name="Рабочие разделы")
        links.get_by_role("button", name=label, exact=False).click()

    for name, path in [("Адреса и телефоны", "addresses"), ("Накладные", "invoices"),
                       ("Списания", "writeoffs"), ("Достижения", "achievements"), ("Покер", "poker")]:
        open_section(name)
        main = page.locator("main.page-" + path)
        main.get_by_role("heading", name=name, level=1).wait_for()
        assert not page.get_by_text("Разрешение сохранено", exact=True).count()
        if path == "addresses":
            phones = main.locator('a[href^="tel:"]')
            phones.nth(3).wait_for()
            assert phones.count() == 4
        elif path == "invoices":
            upload = main.get_by_role("button", name="Загрузить накладную", exact=True)
            dialog = page.get_by_role("dialog", name="Загрузить накладную")
            point = dialog.locator('select[aria-label="Точка"]')
            payment_field = dialog.locator('select[aria-label="Оплата"]')
            upload.click()
            assert dialog.locator("select[required]").count() == 2
            assert dialog.locator("select[required]").evaluate_all("els => els.every(el => !el.value && !el.validity.valid)")
            dialog.get_by_role("combobox", name="Точка").click()
            page.get_by_role("option", name=re.compile("Кирова")).click()
            expect(point).to_have_value("kirova")
            dialog.get_by_role("combobox", name="Оплата").click()
            page.get_by_role("option", name="Оплачено", exact=True).click()
            expect(payment_field).to_have_value("paid")
            dialog.get_by_role("button", name="Отмена", exact=True).click()
            expect(dialog).to_be_hidden()
            folders = main.get_by_role("navigation", name="Папки точек")
            folders.get_by_role("button", name=re.compile("ЗЦ.*Заготовочный цех")).click()
            main.get_by_text("ЗЦ · Заготовочный цех", exact=True).wait_for()
            main.get_by_role("combobox").first.wait_for()
            upload.click()
            assert dialog.locator("select[required]").count() == 2
            expect(point).to_have_value("internal:prep-kitchen")
            assert point.evaluate("el => el.validity.valid")
            assert payment_field.evaluate("el => !el.value && !el.validity.valid")
            dialog.get_by_role("combobox", name="Оплата").click()
            page.get_by_role("option", name="Не оплачено", exact=True).click()
            expect(payment_field).to_have_value("unpaid")
            expect(point).to_have_value("internal:prep-kitchen")
            day = dialog.get_by_label("День накладной", exact=True)
            document_date = datetime.strptime(day.input_value(), "%d.%m.%Y").date() - timedelta(days=2)
            day.fill(document_date.strftime("%d.%m.%Y"))
            dialog.get_by_label("Поставщик и номер (необязательно)", exact=True).fill(invoice_title)
            dialog.get_by_role("button", name="Сохранить", exact=True).click()
            expect(dialog.get_by_role("alert")).to_have_text("Прикрепите файл.")
            expect(day).to_have_value(document_date.strftime("%d.%m.%Y"))
            if page.viewport_size["height"] >= 360:
                # The validation message, close and submit actions stay reachable at both ends.
                assert dialog.evaluate("""dialog => {
                  const fields = dialog.querySelector('.invoice-fields');
                  const fixed = [...dialog.querySelectorAll('.dialog-head button,.form-actions button,[role=alert]')];
                  for (const top of [0, fields.scrollHeight]) {
                    fields.scrollTop = top;
                    for (const element of fixed) {
                      const r = element.getBoundingClientRect();
                      if (r.top < 0 || r.bottom > innerHeight + 1 ||
                          !element.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))) return false;
                    }
                  }
                  return fields.scrollWidth <= fields.clientWidth + 1;
                }""")
            dialog.get_by_label("Выбрать файлы").set_input_files(str(ROOT / "public/desk-favicon-32.png"))
            dialog.get_by_role("button", name="Сохранить", exact=True).click()
            invoice = main.locator(".archive-document").filter(has=page.get_by_text(invoice_title, exact=True))
            payment = invoice.get_by_text("Не оплачено", exact=True)
            payment.wait_for()
            day_heading = main.locator(".invoice-day").filter(has_text=invoice_title).locator("time")
            expect(day_heading).to_have_attribute("datetime", document_date.isoformat())
            status = main.locator('.archive-results [role="status"][aria-live="polite"]')
            expect(status).to_have_count(1)
            receipt = status.get_by_text("Накладная сохранена", exact=True)
            expect(receipt).to_be_visible()
            assert not page.get_by_text("Разрешение сохранено", exact=True).count()
            expect(page.locator(".toast").filter(has_text="Накладная сохранена")).to_have_count(0)
            for action in [invoice.locator(".document-toggle"), invoice.locator(".archive-download")]:
                action.scroll_into_view_if_needed()
                assert action.evaluate("""el => {
                  const r=el.getBoundingClientRect();
                  return r.width>=44 && r.height>=44 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                }""")
            page.reload()
            main.get_by_text("ЗЦ · Заготовочный цех", exact=True).wait_for()
            payment.wait_for()
            expect(receipt).to_have_count(0)
        elif path == "writeoffs":
            main.get_by_role("button", name="Добавить списание").click()
            dialog = page.get_by_role("dialog", name="Новое списание")
            dialog.get_by_role("combobox", name="Точка").click()
            page.get_by_role("option", name="Кирова", exact=True).click()
            dialog.get_by_label("Что списано").fill("Тестовый продукт")
            dialog.get_by_label("Вес или количество").fill("1,25")
            dialog.get_by_role("combobox", name="Единица").click()
            page.get_by_role("option", name="кг", exact=True).click()
            assert not dialog.get_by_label("Причина (необязательно)").get_attribute("required")
            dialog.get_by_label("Причина (необязательно)").fill("Повреждена упаковка")
            dialog.get_by_label("Фото списания").set_input_files(str(ROOT / "public/desk-favicon-32.png"))
            dialog.get_by_role("button", name="Убрать фото").wait_for()
            measure = dialog.locator(".writeoff-measure")
            tops = measure.locator("input,button[role=combobox]").evaluate_all("els => els.map(el => el.getBoundingClientRect().top)")
            assert len(tops) == 2 and max(tops)-min(tops) <= 2, tops
            photos = []
            page.on("request", lambda req: photos.append(req.url) if "/api/attachment?" in req.url or "/api/media-preview?" in req.url else None)
            dialog.get_by_role("button", name="Сохранить списание").click()
            main.get_by_text("1,25 кг", exact=True).first.wait_for()
            row = main.locator(".writeoff-list > li").first
            row.get_by_text("Повреждена упаковка").wait_for()
            assert not photos, photos
            row.get_by_role("button", name="Посмотреть фото").click()
            photo_dialog = page.get_by_role("dialog", name="Фото списания", exact=True)
            img = photo_dialog.locator("img")
            img.wait_for()
            assert img.evaluate("img => img.decode().then(() => img.naturalWidth === 32)")
            photo_dialog.get_by_role("button", name="Закрыть", exact=True).click()
        elif path == "achievements":
            main.locator(".achievements").wait_for()
        elif path == "poker":
            table = main.get_by_role("region", name="Игровые столы")
            main.locator(".pk-tables, .pk-recess").wait_for()
            if table.is_visible():
                assert table.get_by_role("button").count() == 3
            else:
                main.get_by_role("heading", name="Дилер отошел в туалет", exact=True).wait_for()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), path


def staff_desk(page, label):
    from datetime import date, timedelta
    memo = "Проверить поставку — " + label
    problem = "Обрезается поле — " + label
    page.evaluate("location.hash = 'more'")
    page.get_by_role("navigation", name="Рабочие разделы").get_by_role("button", name="Сообщить о проблеме", exact=False).click()
    page.get_by_role("button", name="Новое обращение").click()
    dialog = page.get_by_role("dialog", name="Сообщить о проблеме")
    dialog.get_by_label("Что произошло?").fill(problem)
    dialog.get_by_label("Скриншот", exact=True).set_input_files(str(ROOT / "public/desk-favicon-32.png"))
    dialog.get_by_role("img", name="Выбранный скриншот").wait_for()
    dialog.get_by_role("button", name="Отправить обращение").click()
    page.get_by_role("button", name=problem, exact=False).click()
    detail = page.get_by_role("dialog")
    preview = detail.get_by_role("button", name="Посмотреть скриншот")
    expect(preview.locator("img")).to_have_count(0)
    preview.click()
    photo = page.get_by_role("dialog", name=re.compile(r"^Скриншот к обращению №\d+$"))
    photo_name = photo.get_attribute("aria-label")
    assert re.fullmatch(r"Скриншот к обращению №\d+", photo_name), photo_name
    enlarged = photo.get_by_role("img", name=photo_name, exact=True)
    expect(enlarged).to_be_visible()
    assert enlarged.evaluate("img => img.decode().then(() => img.naturalWidth === 32)")
    photo.get_by_role("button", name="Увеличить", exact=True).click()
    expect(photo.get_by_role("button", name="Уместить фото", exact=True)).to_be_visible()
    photo.get_by_role("button", name="Закрыть", exact=True).click()
    expect(photo).to_have_count(0)
    expect(detail).to_be_visible()
    expect(detail).to_contain_text(problem)
    expect(preview).to_be_focused()
    detail.get_by_role("combobox", name=re.compile("^Статус")).click()
    page.get_by_role("option", name="В работе", exact=True).click()
    detail.get_by_label("Ответ сотруднику").fill("Проверено")
    detail.get_by_label("Попросить автора проверить исправление").check()
    detail.get_by_role("button", name="Сохранить", exact=True).click()
    detail.wait_for(state="hidden")
    row = page.get_by_role("button", name=problem, exact=False)
    row.get_by_text("Ждёт вашей проверки", exact=True).wait_for()
    filters = page.get_by_role("group", name="Статус обращения")
    filters.get_by_role("button", name="Ждут подтверждения", exact=True).click()
    expect(filters.get_by_role("button", name="Ждут подтверждения", exact=True)).to_have_attribute("aria-pressed", "true")
    row.get_by_text("Ждёт вашей проверки", exact=True).wait_for()
    row.click()
    detail.get_by_role("button", name="Проблема осталась").click()
    detail.get_by_label("Что ещё нужно исправить?").fill("Проверить узкий экран")
    detail.get_by_role("button", name="Отправить замечание").click()
    detail.wait_for(state="hidden")
    expect(page.locator(".desk-notice")).to_have_text("Замечание отправлено")
    expect(row).to_have_count(0)
    page.get_by_text("Обращений, ожидающих подтверждения, нет", exact=True).wait_for()
    filters.get_by_role("button", name="Все", exact=True).click()
    row.get_by_text("На доработке", exact=True).wait_for()
    row.click()
    expect(detail.locator(".desk-status")).to_have_text("На доработке")
    detail.get_by_text("Проверить узкий экран", exact=True).wait_for()
    detail.get_by_label("Ответ сотруднику").fill("Узкий экран проверен")
    detail.get_by_label("Попросить автора проверить исправление").check()
    detail.get_by_role("button", name="Сохранить", exact=True).click()
    detail.wait_for(state="hidden")
    filters.get_by_role("button", name="Ждут подтверждения", exact=True).click()
    row.get_by_text("Ждёт вашей проверки", exact=True).wait_for()
    row.click()
    detail.get_by_role("button", name="Всё работает — закрыть обращение").click()
    detail.wait_for(state="hidden")
    expect(page.locator(".desk-notice")).to_have_text("Исправление подтверждено")
    expect(row).to_have_count(0)
    page.get_by_text("Обращений, ожидающих подтверждения, нет", exact=True).wait_for()
    filters.get_by_role("button", name="Все", exact=True).click()
    row.get_by_text("Решено", exact=True).wait_for()
    page.evaluate("location.hash = 'tasks'")
    diary = page.get_by_role("navigation", name="Разделы дневника")
    expect(diary.get_by_role("button")).to_have_text(["Мои записи", "Задачи смены", "Мои расходы"])
    for button in diary.get_by_role("button").all():
        icon = button.locator("svg")
        assert icon.is_visible() and icon.bounding_box()["width"] >= 16, (label, button.text_content())
    diary.get_by_role("button", name="Мои расходы", exact=True).click()
    page.get_by_role("heading", name="Мои расходы", exact=True).wait_for()
    diary.get_by_role("button", name="Мои записи", exact=True).click()
    page.get_by_role("button", name="Добавить запись").click()
    editor = page.get_by_role("dialog")
    editor.get_by_label("Моя запись").fill(memo)
    editor.get_by_label("Напомнить мне").check()
    editor.get_by_label("Дата", exact=True).fill((date.today() + timedelta(days=2)).strftime("%d.%m.%Y"))
    editor.get_by_label("Время, МСК").fill("13:25")
    editor.get_by_role("button", name="Сохранить запись").click()
    row = page.locator(".desk-note").filter(has_text=memo)
    row.get_by_text("13:25", exact=False).wait_for()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    note_route = "**/api/notebook"
    held = []

    def completing(request):
        return request.method == "POST" and request.url.endswith("/api/notebook") and request.post_data_json["action"] == "done"

    def pause_completion(route):
        if completing(route.request):
            held.append(route)
        else:
            route.fallback()

    page.route(note_route, pause_completion)
    try:
        with page.expect_request(completing):
            row.get_by_role("button", name="Завершить запись").click()
        with page.expect_response(lambda response: response.url.endswith("/api/notebook?done=1")):
            page.get_by_role("button", name="Завершённые", exact=True).click()
        expect(row).to_have_count(0)
        assert len(held) == 1
        held.pop().continue_()
        row.get_by_role("button", name="Вернуть в активные").wait_for()
    finally:
        for route in held:
            route.abort()
        page.unroute(note_route, pause_completion)
    row.get_by_role("button", name="Удалить запись").click()
    page.get_by_role("dialog").get_by_role("button", name="Удалить", exact=True).click()
    row.wait_for(state="detached")


def fest_desk(page):
    def switch(current, target):
        page.get_by_role("button", name="Сменить формат · " + current).click()
        modal = page.get_by_role("dialog")
        modal.locator(".format-option." + target).click()
        modal.get_by_role("button", name="Открыть формат").click()
    page.evaluate("location.hash = 'overview'")
    switch("Окта-Брю", "fest")
    home = page.locator(".fest-home")
    home.get_by_role("heading", name="Мои записи", exact=True).wait_for()
    home.get_by_role("button", name="Чат", exact=True).click()
    rooms = page.get_by_role("complementary", name="Темы чата")
    page.get_by_role("button", name="Чат руководства").wait_for()
    assert rooms.get_by_role("button", name=re.compile("Общий чат двух форматов")).count() == 0
    rooms.get_by_role("button", name=re.compile("Передача смены")).click()
    thread = page.get_by_role("region", name="Передача смены")
    thread.get_by_role("textbox", name="Сообщение", exact=True).wait_for()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "Общий чат Окта-Фест"
    thread.get_by_role("button", name="Список тем").click()
    page.get_by_role("navigation", name="Нижнее меню").get_by_role("button", name="Главная").click()
    home.get_by_role("button", name="Чат", exact=True).wait_for()
    sections = (
        ("Покер", "Покер", ".pk-tables, .pk-recess"),
        ("Сообщить о проблеме", "Сообщить о проблеме", ".desk-work"),
        ("Все записи", "Дневник", ".desk-work"),
    )
    for opener, name, content in sections:
        home.get_by_role("button", name=opener, exact=True).click()
        section = page.locator(".fest-team-page")
        section.get_by_role("heading", level=1, name=name).wait_for()
        section.locator(content).wait_for()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), name
        section.get_by_role("button", name="Окта-Фест", exact=True).click()
    switch("Окта-Фест", "brew")
    page.locator(".page-overview").wait_for()


def apple_tap_without_click(control):
    control.evaluate("""control => {
        function touch(type, fingers, changed) {
            const event = new Event(type, {bubbles:true, cancelable:true});
            Object.assign(event, {touches:fingers, changedTouches:changed});
            control.dispatchEvent(event);
        }
        const bounds = control.getBoundingClientRect();
        const point = {identifier:1, clientX:bounds.left+bounds.width/2, clientY:bounds.top+bounds.height/2};
        const dragged = {...point, clientY:point.clientY+25};
        const other = {...point, identifier:2};
        const before = location.hash;
        touch('touchstart',[point],[point]);
        touch('touchmove',[dragged],[dragged]);
        touch('touchend',[],[point]);
        touch('touchstart',[point,other],[point,other]);
        touch('touchend',[],[point]);
        touch('touchstart',[point],[point]);
        touch('touchcancel',[],[point]);
        touch('touchend',[],[point]);
        if (location.hash !== before) throw Error('A scroll, pinch or cancelled tap changed the active route');
        // Reproduce mobile Safari delivering a complete touch with no subsequent click.
        touch('touchstart',[point],[point]);
        touch('touchend',[],[point]);
    }""")



def apple_diary_tap(page, origin):
    page.goto(origin + "/#tasks")
    tasks = page.locator("main.page-tasks")
    tasks.wait_for()
    tabs = tasks.get_by_role("navigation", name="Разделы дневника")
    expenses = tabs.get_by_role("button", name="Мои расходы", exact=True)
    expenses.scroll_into_view_if_needed()
    apple_tap_without_click(expenses)
    page.get_by_role("button", name="Подробно", exact=True).wait_for()
    page.go_back()
    page.wait_for_function("location.hash === '#tasks'")
    tasks.wait_for()
    print("WebKit: stationary touch without click opened expenses once")


def apple_topic_menu_release(page, origin):
    # Synthetic Safari compatibility mouse events must be hit-tested after the menu mounts.
    for header in [False, True]:
        for cancelable in [False, True]:
            for command in [False, True]:
                page.goto(origin + ("/#topics/bar" if header else "/#topics"))
                target = page.locator(".thread-topic-title" if header else ".room-results .chat-list-row:visible").first
                target.scroll_into_view_if_needed()
                posts = []
                def record(request):
                    if request.method == "POST" and any(action in request.url for action in ["topic/preference", "group-topic/pin", "topic/archive-news", "topic/delete"]):
                        posts.append(request.url)
                page.on("request", record)
                try:
                    target.evaluate("""async (el, options) => {
                        const r=el.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
                        const finger={identifier:41,target:el,clientX:x,clientY:y};
                        const touch=(type,touches,cancelable)=>{const event=new Event(type,{bubbles:true,cancelable});Object.assign(event,{touches,changedTouches:[finger]});el.dispatchEvent(event);};
                        touch('touchstart',[finger],true);
                        el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch',isPrimary:true,clientX:x,clientY:y}));
                        const deadline=performance.now()+1400;
                        while(!document.querySelector('.chat-topic-menu')&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
                        const menu=document.querySelector('.chat-topic-menu');
                        if(!menu)throw Error('hold did not open topic menu');
                        el.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:'touch',isPrimary:true,clientX:x,clientY:y}));
                        touch('touchend',[],options.cancelable);
                        let px=x, py=y;
                        if(options.command){
                            const button=[...menu.querySelectorAll('button')].find(b=>b.textContent==='Без звука');
                            if(!button)throw Error('missing mute command');
                            const b=button.getBoundingClientRect();px=b.x+b.width/2;py=b.y+b.height/2;
                        }
                        for(const type of ['mousedown','mouseup','click']){
                            const hit=document.elementFromPoint(px,py);
                            if(!hit)throw Error('missing hit target');
                            hit.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,detail:1,clientX:px,clientY:py}));
                        }
                    }""", {"cancelable": cancelable, "command": command})
                    page.locator(".chat-topic-menu").wait_for()
                    assert not posts, posts
                    # The next real tap must work immediately, without a cooldown.
                    page.get_by_role("button", name="Закрыть", exact=True).tap()
                    page.locator(".chat-topic-menu").wait_for(state="hidden")
                finally:
                    page.remove_listener("request", record)


def apple_menu_tap_without_click(control, mode="tap"):
    return control.evaluate("""(el, mode) => {
        const box=el.getBoundingClientRect(), scrim=el.classList.contains('scrim');
        const finger={identifier:71,clientX:scrim?box.x+2:box.x+box.width/2,clientY:scrim?box.y+2:box.y+box.height/2};
        const start=performance.now();
        function touch(type,touches,changed=[finger],cancelable=true,at=start){
            const event=new Event(type,{bubbles:true,cancelable});
            Object.assign(event,{touches,changedTouches:changed});
            Object.defineProperty(event,'timeStamp',{value:at});
            el.dispatchEvent(event);return event.defaultPrevented;
        }
        if(mode==='release')return touch('touchend',[]);
        touch('touchstart',[finger]);
        if(mode==='move')touch('touchmove',[{...finger,clientX:finger.clientX+25}]);
        if(mode==='pinch')touch('touchstart',[finger,{...finger,identifier:72}]);
        if(mode==='cancel')touch('touchcancel',[]);
        if(mode==='scroll')document.dispatchEvent(new Event('scroll'));
        if(mode==='rotate')window.dispatchEvent(new Event('orientationchange'));
        return touch('touchend',[],[finger],mode!=='uncancelable',start+(mode==='long'?450:50));
    }""", mode)


def apple_topic_menu_intended_tap(page, origin):
    calls = []
    def preference(route):
        # A local response exercises the existing command handler without changing settings.
        calls.append(route.request.post_data_json)
        route.fulfill(status=200, json={"ok": True})
    page.route("**/api/topic/preference?*", preference)
    try:
        for header in [False, True]:
            for real_tap in [False, True]:
                for action in ["close", "backdrop", "mute", "pin"]:
                    page.goto(origin + ("/#topics/bar" if header else "/#topics"))
                    opener = page.locator(".thread-topic-title" if header else ".room-results .chat-list-row:visible").first
                    opener.scroll_into_view_if_needed()
                    initial = page.evaluate("location.hash")
                    before = len(calls)
                    opener.evaluate("""async el => {
                        const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
                        const finger={identifier:41,clientX:x,clientY:y};
                        const start=new Event('touchstart',{bubbles:true,cancelable:true});
                        Object.assign(start,{touches:[finger],changedTouches:[finger]});el.dispatchEvent(start);
                        el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch',isPrimary:true,clientX:x,clientY:y}));
                        const deadline=performance.now()+1400;
                        while(!document.querySelector('.chat-topic-menu')&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
                        if(!document.querySelector('.chat-topic-menu'))throw Error('hold did not open topic menu');
                        el.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:'touch',isPrimary:true,clientX:x,clientY:y}));
                        const end=new Event('touchend',{bubbles:true,cancelable:false});
                        Object.assign(end,{touches:[],changedTouches:[finger]});el.dispatchEvent(end);
                    }""")
                    menu = page.locator(".chat-topic-menu")
                    menu.wait_for()
                    close = menu.get_by_role("button", name="Закрыть", exact=True)
                    if not real_tap and action == "close":
                        for invalid in ["release", "move", "pinch", "cancel", "scroll", "rotate", "uncancelable", "long"]:
                            prevented = apple_menu_tap_without_click(close, invalid)
                            if invalid == "release":
                                assert prevented, "The opening gesture must still be consumed by its guard"
                            assert menu.is_visible(), invalid
                            assert len(calls) == before
                    target = (close if action == "close" else page.locator(".scrim:has(>.chat-topic-menu)") if action == "backdrop"
                              else menu.get_by_role("button", name="Без звука" if action == "mute" else "Закрепить у меня", exact=True))
                    if real_tap:
                        if action == "backdrop":
                            target.tap(position={"x": 2, "y": 2})
                        else:
                            target.tap()
                    else:
                        assert apple_menu_tap_without_click(target), action
                    menu.wait_for(state="hidden")
                    assert page.evaluate("location.hash") == initial
                    assert len(calls) == before + (1 if action in ["mute", "pin"] else 0), calls
                    if action in ["mute", "pin"]:
                        assert calls[-1]["flag"] == ("muted" if action == "mute" else "pinned"), calls[-1]
                if real_tap:
                    for method in ["keyboard", "mouse"]:
                        before = len(calls)
                        opener.dispatch_event("contextmenu")
                        menu.wait_for()
                        if method == "keyboard":
                            page.keyboard.press("Escape")
                        else:
                            menu.get_by_role("button", name="Закрыть", exact=True).click()
                        menu.wait_for(state="hidden")
                        assert len(calls) == before
                        assert page.evaluate("location.hash") == initial
        print("WebKit: fresh native nonpassive touch without click and real tap close the topic menu, backdrop and commands exactly once")
    finally:
        page.unroute("**/api/topic/preference?*", preference)


def chat_mode_hit_targets(browser, origin):
    with browser.new_context(viewport={"width": 280, "height": 760}, is_mobile=True,
                             has_touch=True, locale="ru-RU", reduced_motion="reduce") as context:
        page = context.new_page()
        for width in [280, 320, 335, 336, 344, 375, 390]:
            page.set_viewport_size({"width": width, "height": 760})
            for arrange in [False, True]:
                for unread in [False, True]:
                    heights = []
                    for mode in ["topic", "lead", "direct"]:
                        page.goto(origin + "/#topics" + ("?view=" + mode if mode != "topic" else ""))
                        page.get_by_role("navigation", name="Виды переписок").wait_for()
                        page.wait_for_function("getComputedStyle(document.querySelector('.chat-mode-bar')).display === 'flex'")
                        page.evaluate("document.fonts.ready")
                        # Reproduce WebKit retaining the wider viewport's gutter after resize.
                        page.set_viewport_size({"width": 760, "height": 760})
                        page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
                        page.set_viewport_size({"width": width, "height": 760})
                        page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
                        result = page.evaluate("""({arrange, unread}) => {
                            const bar=document.querySelector('.chat-mode-bar');
                            bar.classList.toggle('arrange-topics',arrange);
                            const nav=bar.querySelector('.chat-modes');
                            nav.querySelectorAll('b').forEach(el=>el.remove());
                            if(unread)nav.dataset.modeUnread='true';else delete nav.dataset.modeUnread;
                            if(unread)[...nav.querySelectorAll('button')].forEach(button=>{
                                const badge=document.createElement('b');badge.textContent='99+';button.append(badge);
                            });
                            const search=bar.querySelector('.chat-search-row .chat-search-toggle');
                            if(!search||search.ariaLabel!=='Найти по истории')throw Error('missing accessible history search target');
                            const actions=bar.querySelector('button[aria-label="Действия чата"]');
                            if(!actions||actions.getAttribute('aria-haspopup')!=='dialog')throw Error('missing accessible chat actions');
                            if(bar.querySelector('input').placeholder!=='Поиск чатов'||nav.getBoundingClientRect().top<search.getBoundingClientRect().bottom-.5)throw Error('search row must come before modes');
                            if(bar.getBoundingClientRect().height>92)throw Error('chat controls took an extra line');
                            const inspect=()=>{
                            const buttons=[...bar.querySelectorAll('button')].filter(el=>el.offsetWidth);
                            for(const button of buttons){
                                const r=button.getBoundingClientRect();
                                if(r.left<0||r.right>innerWidth||r.width<44||r.height<44||button.scrollWidth>button.clientWidth+1)throw Error('cropped target '+button.ariaLabel);
                                if(!button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))throw Error('covered target '+button.ariaLabel);
                                for(const other of buttons.filter(el=>el!==button)){
                                    const n=other.getBoundingClientRect();
                                    if(Math.min(r.right,n.right)>Math.max(r.left,n.left)+0.4&&Math.min(r.bottom,n.bottom)>Math.max(r.top,n.top)+0.4)throw Error('intersecting targets '+button.ariaLabel+' / '+other.ariaLabel+' '+JSON.stringify([r.toJSON(),n.toJSON()]));
                                }
                                for(const label of button.querySelectorAll('.mode-short,b')){
                                    const n=label.getBoundingClientRect();
                                    if(n.width&&(n.left<r.left-1||n.right>r.right+1||n.top<r.top-1||n.bottom>r.bottom+1))throw Error('cropped label or badge');
                                    if(!unread&&label.matches('.mode-short')&&n.width&&Math.abs((n.top+n.bottom-r.top-r.bottom)/2)>1)throw Error('uncentered label');
                                    if(label.matches('.mode-short')&&n.width){
                                        const text=document.createRange();text.selectNodeContents(label);
                                        if(text.getClientRects().length!==1)throw Error('broken folder word');
                                    }
                                }
                            }
                            };
                            inspect();
                            const lead=nav.querySelector('button[aria-label="Чат руководства"]'),afterLead=lead?.nextSibling;
                            if(lead){
                                lead.remove();nav.dataset.modeCount='2';inspect();
                                const widths=[...nav.querySelectorAll('button')].map(button=>button.getBoundingClientRect().width);
                                if(Math.abs(widths[0]-widths[1])>1)throw Error('uneven two-tab navigation');
                                nav.insertBefore(lead,afterLead);nav.dataset.modeCount='3';
                            }
                            return bar.getBoundingClientRect().height;
                        }""", {"arrange": arrange, "unread": unread})
                        heights.append(result)
                        actions=page.get_by_role('button',name='Действия чата',exact=True)
                        actions.click()
                        menu=page.get_by_role('dialog',name='Действия чата',exact=True)
                        expect(menu).to_be_visible()
                        expect(menu.get_by_role('button',name='Анонимно владельцу',exact=True)).to_be_visible()
                        toggle=menu.get_by_role('button',name='Фильтры тем',exact=True)
                        if mode=='direct':
                            expect(toggle).to_have_count(0)
                        else:
                            expect(toggle).to_have_attribute('aria-controls','topic-filters')
                            assert toggle.get_attribute('aria-expanded') in ['true','false']
                        assert menu.locator('button:visible').evaluate_all("""buttons=>buttons.every(button=>{
                            const r=button.getBoundingClientRect();return r.width>=44&&r.height>=44&&r.left>=0&&r.right<=innerWidth&&button.scrollWidth<=button.clientWidth+1&&button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                        })""")
                        order=menu.get_by_role('button',name='Порядок тем',exact=True)
                        if arrange and not unread and mode=='topic' and order.count():
                            order.click()
                            dialog=page.get_by_role('dialog',name='Порядок тем',exact=True)
                            expect(dialog).to_be_visible()
                            dialog.get_by_role('button',name='Закрыть',exact=True).click()
                            expect(dialog).to_have_count(0)
                        else:
                            menu.get_by_role('button',name='Закрыть',exact=True).click()
                        expect(menu).to_have_count(0)
                        nav = page.get_by_role("navigation", name="Виды переписок")
                        nav.get_by_role("button", name="Личные", exact=True).click()
                        nav.get_by_role("button", name="Личные", exact=True, pressed=True).wait_for()
                    assert max(heights) - min(heights) <= 1, (width, arrange, unread, heights)
        page.goto(origin + "/#topics/bar")
        compose = page.get_by_role("textbox", name="Сообщение", exact=True)
        page.set_viewport_size({"width": 280, "height": 760})
        compose.fill("")
        assert compose.evaluate("el=>getComputedStyle(el).whiteSpace") == "nowrap"
        compose.fill("Синтетическое длинное сообщение " * 20)
        assert compose.evaluate("el=>getComputedStyle(el).whiteSpace") == "pre-wrap"
        print("Chat modes: labels, 99+ badges and hit targets remain separate, 44px and stable across narrow folders")


def apple_chat_tap(page, origin):
    apple_topic_menu_release(page, origin)
    apple_topic_menu_intended_tap(page, origin)
    page.goto(origin + "/#topics")
    row = page.locator(".room-results .chat-list-row:visible").first
    row.scroll_into_view_if_needed()
    initial = page.evaluate("location.hash")
    apple_tap_without_click(row)
    page.wait_for_function("location.hash.startsWith('#topics/')")
    page.go_back()
    page.wait_for_function("initial => location.hash === initial", arg=initial)
    row.press("Enter")
    page.wait_for_function("location.hash.startsWith('#topics/')")
    print("WebKit: tap without click and keyboard open a chat; scroll, pinch and cancellation preserve the list")


def changing_screen(browser, origin, code):
    with browser.new_context(viewport={"width": 344, "height": 882}, is_mobile=True, has_touch=True,
                             user_agent=shared["ANDROID_AGENT"], reduced_motion="reduce") as context:
        page = context.new_page()
        page.goto(origin + "/" + shared["android_query"](code) + "#topics/bar")
        draft = page.get_by_role("textbox", name="Сообщение", exact=True)
        draft.fill("Черновик при раскрытии телефона")
        draft.evaluate("(control) => control.blur()")
        document_id = page.evaluate("window.testDocument = crypto.randomUUID()")
        device = context.new_cdp_session(page)
        for width, height, posture in [(673, 841, "folded"), (884, 1104, "continuous"),
                                      (915, 412, "continuous"), (344, 882, "continuous")]:
            device.send("Emulation.setDevicePostureOverride", {"posture": {"type": posture}})
            page.set_viewport_size({"width": width, "height": height})
            if posture == "folded":
                device.send("Emulation.setDisplayFeaturesOverride", {"features": [
                    {"orientation": "vertical", "offset": width // 2, "maskLength": 0}]})
            else:
                device.send("Emulation.clearDisplayFeaturesOverride")
            page.wait_for_function("""([width, height]) => {
                const shell = document.querySelector('.chat-screen');
                return innerWidth === width && Math.abs(shell.getBoundingClientRect().height - height) <= 1;
            }""", arg=[width, height])
            assert draft.input_value() == "Черновик при раскрытии телефона"
            assert page.evaluate("window.testDocument") == document_id
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            send = page.locator(".compose-line .send-button")
            box = send.bounding_box()
            assert box and box["width"] > 0 and box["x"] >= 0 and box["x"] + box["width"] <= width + 1
            assert box["y"] >= 0 and box["y"] + box["height"] <= height + 1, (width, height, box)
        print("Fold, unfold, rotate and fold back: the thread, draft and send button persisted")
        draft.focus()
        page.set_viewport_size({"width": 344, "height": 420})
        page.wait_for_selector("html[data-chat-keyboard]")
        draft.evaluate("(control) => control.blur()")
        assert page.locator("html[data-chat-keyboard]").count() == 1
        page.set_viewport_size({"width": 344, "height": 882})
        page.wait_for_selector("html:not([data-chat-keyboard])")
        assert draft.input_value() == "Черновик при раскрытии телефона"


def divided_displays(browser, origin, guest):
    with browser.new_context(is_mobile=True, has_touch=True, locale="ru-RU") as context:
        page = context.new_page()
        device = context.new_cdp_session(page)
        for orientation, width, height, edge, gap in [
                ("vertical", 1102, 740, 534, 34), ("horizontal", 704, 810, 394, 22)]:
            metrics = {"width": width, "height": height, "screenWidth": width, "screenHeight": height,
                       "mobile": True, "deviceScaleFactor": 1, "devicePosture": {"type": "folded"}}
            feature = {"orientation": orientation, "offset": edge, "maskLength": gap}
            device.send("Emulation.setDeviceMetricsOverride", {**metrics, "displayFeature": feature})
            pane_width = edge if orientation == "vertical" else width
            pane_height = edge if orientation == "horizontal" else height

            def reachable(control):
                control.scroll_into_view_if_needed()
                box = control.bounding_box()
                assert box and 0 <= box["x"] and box["x"] + box["width"] <= pane_width + 1, box
                assert 0 <= box["y"] and box["y"] + box["height"] <= pane_height + 1, box
                assert control.evaluate("""el => {
                    const r = el.getBoundingClientRect();
                    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                }"""), box

            page.goto(guest)
            page.wait_for_function("window.viewport?.segments?.length === 2")
            reachable(page.get_by_role("button", name="Войти", exact=True))
            page.goto(guest + "/register")
            page.locator('label:has(input[name="format"][value="brew"])').click()
            page.get_by_role("combobox", name="Должность", exact=False).click()
            other = page.get_by_role("option", name="Другое")
            reachable(other)
            other.click()
            page.goto(origin + "/#overview")
            reachable(page.get_by_role("button", name="Профиль · ", exact=False))
            chat_link = page.locator("nav.mobile-nav").get_by_role("button", name="Чат", exact=False)
            reachable(chat_link)
            chat_link.click()
            page.evaluate("location.hash='topics/bar'")
            draft = page.get_by_role("textbox", name="Сообщение", exact=True)
            draft.fill("До раскрытия")
            draft.evaluate("el => el.blur()")
            send = page.locator(".compose-line .send-button")
            reachable(send)

            # A continuous folding screen can report two segments with no obscured pixels.
            device.send("Emulation.setDeviceMetricsOverride",
                        {**metrics, "displayFeature": {**feature, "maskLength": 0}})
            page.wait_for_function("""([w,h]) => {
                const r = document.querySelector('.chat-screen').getBoundingClientRect();
                return Math.abs(r.width - w) < 2 && Math.abs(r.height - h) < 2;
            }""", arg=[width, height])
            assert draft.input_value() == "До раскрытия"
            print(f"{orientation} hinge {gap}px: guest, role choice, profile, navigation and chat passed", flush=True)


def group_topic_indicator(browser, user_agent):
    paths = []
    with shared["staff_preview"](chat_colleagues=True, prepare=paths.append) as host, browser.new_context(
        viewport={"width": 320, "height": 640}, is_mobile=True, has_touch=True, user_agent=user_agent,
        locale="ru-RU", reduced_motion="reduce", service_workers="block"
    ) as context:
        page = context.new_page()

        def create(path, **fields):
            response = page.request.post(host + "/api/" + path, data={"id": str(uuid.uuid4()), **fields})
            assert response.ok, response.status
            return response.json()["id"]

        def receive(topic, count):
            with closing(sqlite3.connect(paths[0])) as db, db:
                db.executemany("""INSERT INTO messages(token,topic_id,author,body,created_at)
                    VALUES(?,?,'chat-alpha','Проверка',?)""",
                    [(str(uuid.uuid4()), topic, int(time.time()*1000)) for _ in range(count)])

        parent = create("direct/group", title="Вопросы для следующей смены", members=["chat-alpha", "chat-beta"])
        first, second = [create("group-topic", parent_id=parent, title=title, emoji="📋") for title in ("Планы", "Обсуждение")]
        receive(first, 2)
        receive(second, 3)
        page.goto(host + "/#topics/" + parent + "?view=direct")
        toggle = page.get_by_role("button", name="Темы группы", exact=True)
        badge = toggle.locator(".activity-count")
        panel = page.locator(".group-topic-list")
        back = panel.get_by_role("button", name="Вернуться в группу")
        expect(badge).to_have_text("5")
        expect(toggle).to_have_accessible_description("Непрочитанных сообщений в темах группы 5")
        box = toggle.bounding_box()
        assert box["height"] >= 44 and box["width"] >= 44
        draft = page.locator(".composer textarea")
        draft.fill("План на завтра")
        point = badge.bounding_box()
        page.touchscreen.tap(point["x"] + point["width"]/2, point["y"] + point["height"]/2)
        expect(panel).to_be_visible()
        for title, count in (("Планы", "2"), ("Обсуждение", "3")):
            expect(panel.locator(".chat-list-row", has_text=title).locator(".unread")).to_have_text(count)
        back.tap()
        expect(draft).to_have_value("План на завтра")
        expect(badge).to_have_text("5")
        draft.fill("")
        for title, remaining in (("Планы", "3"), ("Обсуждение", None)):
            toggle.press("Enter")
            with page.expect_response(lambda r: r.url.startswith(host + "/api/read?") and r.request.method == "POST") as read:
                panel.get_by_text(title, exact=True).tap()
            assert read.value.ok
            expect(page.locator(".thread-head h2")).to_have_text(title)
            expect(toggle.locator(".activity-count")).to_have_count(0)  # child back arrow
            toggle.tap()
            back.tap()
            expect(page.locator(".group-topics-toggle")).to_be_visible()
            if remaining:
                expect(badge).to_have_text(remaining)
        expect(badge).to_have_count(0)
        expect(toggle).not_to_have_attribute("aria-describedby", re.compile(".+"))
        receive(second, 123)
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(badge).to_have_text("99+")
        expect(toggle).to_have_accessible_description("Непрочитанных сообщений в темах группы 123")
        expect(badge).to_have_attribute("aria-hidden", "true")
        expect(badge).to_have_css("pointer-events", "none")
        # The right-hand curve of the badge extends past the button's rounded background.
        page.set_viewport_size({"width": 371, "height": 698})
        page.wait_for_function("innerWidth === 371")
        badge.scroll_into_view_if_needed()
        point = badge.bounding_box()
        left, top = point["x"], point["y"]
        right, bottom = left + point["width"], top + point["height"]
        cx, cy = (left + right) / 2, (top + bottom) / 2
        for x, y in ((right - 3, top + 4), (right - 1, cy), (left + 1, cy), (cx, top + 1), (cx, bottom - 1)):
            page.touchscreen.tap(x, y)
            expect(panel).to_be_visible()
            back.tap()
            expect(badge).to_be_visible()
        assert toggle.evaluate("""button => {
            const box = button.getBoundingClientRect();
            const hits = (x, y) => document.elementFromPoint(x, y)?.closest('button') === button;
            for (let y = box.top + 1; y < box.bottom; y++) {
                if (hits(box.left - 1, y) || hits(box.right + 1, y)) return false;
            }
            return true;
        }""")
        toggle.press("Space")
        expect(panel).to_be_visible()
        back.tap()
        page.set_viewport_size({"width": 1024, "height": 768})
        expect(panel).to_be_visible()
        expect(page.locator(".group-topics-toggle")).to_be_hidden()
        print("Group topic counts, badge tap, draft, child receipts, live refresh and desktop panel passed", flush=True)
        page.close()
        check_zoomed_group(context, host, parent)


def check_zoomed_group(context, host, parent):
    """The real group actions and submit stay usable across split zoom reports."""
    page = context.new_page()
    page.add_init_script("""(() => {
        Object.defineProperty(navigator,'userAgent',{value:'iPhone Safari',configurable:true});
        const supports = CSS.supports.bind(CSS);
        CSS.supports = (...args) => args[0]==='-webkit-touch-callout' || supports(...args);
        const view = {width:320,height:640,scale:1,offsetTop:0,offsetLeft:0};
        for (const key of Object.keys(view))
            Object.defineProperty(visualViewport,key,{get:()=>view[key],configurable:true});
        window.reportView = values => {
            Object.assign(view,values);
            visualViewport.dispatchEvent(new Event('resize'));
        };
    })()""")
    page.goto(host + "/#topics/" + parent + "?view=direct")
    field = page.locator(".composer textarea")
    field.wait_for()
    page.wait_for_function("""() => [...document.styleSheets].some(sheet =>
        sheet.href?.includes('/assets/conversation-') && sheet.cssRules.length)""")
    field.fill("Первая строка\nВторая строка")
    field.focus()
    page.wait_for_function("document.activeElement === document.querySelector('.composer textarea')")

    def zoom(scale, height, top):
        view = dict(width=320/scale, height=height, scale=scale, offsetTop=top, offsetLeft=48)
        page.evaluate("view=>reportView(view)", view)
        page.wait_for_function("""view=>{
            const r=document.querySelector('.app-shell').getBoundingClientRect();
            return Math.abs(r.width-view.width)<1 && Math.abs(r.height-view.height)<1 &&
                Math.abs(r.left-view.offsetLeft)<1 && Math.abs(r.top-view.offsetTop)<1;
        }""", arg=view)
        return view

    def check_controls(view, controls):
        for control in controls:
            assert control.evaluate("""(el,v)=>{
                const r=el.getBoundingClientRect(), hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
                return r.left>=v.offsetLeft-1 && r.right<=v.offsetLeft+v.width+1 &&
                    r.top>=v.offsetTop-1 && r.bottom<=v.offsetTop+v.height+1 &&
                    r.width>=44 && r.height>=44 && el.contains(hit);
            }""", view), (view, control.bounding_box())

    submit = page.get_by_role("button", name="Отправить сообщение", exact=True)
    for scale, height, top in [(1.25, 512, 106), (1.25, 270, 170), (2, 142, 208)]:
        controls = [field, submit, page.locator(".thread-head .mobile-back"),
                    page.locator(".thread-topic-title"), page.locator(".thread-head > button:last-child")]
        if scale < 2:
            controls += [page.locator(".group-topics-toggle"), page.get_by_role("button", name="Поиск в теме", exact=True)]
        check_controls(zoom(scale, height, top), controls)
        expect(field).to_have_value("Первая строка\nВторая строка")
    with page.expect_response(lambda r: "/api/message?" in r.url and r.request.method == "POST") as sent:
        submit.tap()
    assert sent.value.ok
    expect(field).to_have_value("")
    page.locator(".group-topics-toggle").tap()
    expect(page.locator(".group-topic-list")).to_be_visible()
    page.get_by_role("button", name="Вернуться в группу").tap()
    page.locator(".thread-head .mobile-back").tap()
    nav = page.get_by_role("navigation", name="Нижнее меню")
    nav.wait_for()
    page.evaluate("reportView({height:320,offsetTop:0})")
    page.wait_for_function("""()=>{
        const r=document.querySelector('.app-shell').getBoundingClientRect();
        return Math.abs(r.width-160)<1 && Math.abs(r.top)<1 && Math.abs(r.height-320)<1;
    }""")
    assert nav.evaluate("""el=>{
        const area=el.getBoundingClientRect(), buttons=[...el.querySelectorAll('button')];
        if (area.left<47 || area.right>209 || area.bottom>321 || area.height<44) return false;
        for (const button of buttons) {
            el.scrollLeft=button.offsetLeft;
            const r=button.getBoundingClientRect();
            if (r.left<area.left-1 || r.right>area.right+1 || r.width<44 || r.height<44) return false;
        }
        el.scrollLeft=0;
        return buttons.length>0;
    }""")
    search = page.locator(".chat-search-row input")
    search.fill("План")
    assert search.evaluate("""el=>{
        const row=el.closest('.chat-search-row'), items=[el,...row.querySelectorAll('button')];
        const boxes=items.map(item=>item.getBoundingClientRect()).filter(r=>r.width>0);
        return boxes.length>=2 && boxes.every((r,i)=>r.width>=44 && r.left>=47 && r.right<=209 &&
            boxes.slice(i+1).every(b=>b.left>=r.right-1 || b.right<=r.left+1 || b.top>=r.bottom-1 || b.bottom<=r.top+1));
    }""")

    # A topic has an emoji and a pin. An empty direct chat keeps both recording controls.
    direct = page.request.post(host + "/api/direct", headers={"Origin": host}, data={"person_id": "chat-alpha"})
    assert direct.ok, direct.status
    for room in ["bar", direct.json()["id"]]:
        page.goto("about:blank")
        page.goto(host + "/#topics/" + room)
        field.focus()
        page.wait_for_function("document.activeElement === document.querySelector('.composer textarea')")
        options = page.get_by_role("button", name="Параметры чата", exact=True)
        if room == "bar":
            field.fill("Проверка\nдвух строк")
            check_controls(zoom(1.25, 270, 170), [field, submit, options, page.locator(".topic-pin-toggle")])
            assert field.evaluate("el=>el.scrollHeight<=el.clientHeight+1")
            check_controls(zoom(2, 142, 208), [field, submit, options])
            assert field.evaluate("el=>el.scrollHeight<=el.clientHeight+1")
            page.evaluate("document.documentElement.style.fontSize='175%'")
            assert field.evaluate("el=>parseFloat(getComputedStyle(el).fontSize)>=28 && getComputedStyle(el).overflowY==='auto'")
            expect(field).to_have_value("Проверка\nдвух строк")
        else:
            check_controls(zoom(2, 142, 208), [field, options, page.locator(".compose-video"), page.locator(".compose-record")])


def security_heading(browser, user_agent):
    with shared["staff_preview"]() as host, browser.new_context(
        viewport={"width": 320, "height": 640}, is_mobile=True, has_touch=True, user_agent=user_agent,
        locale="ru-RU", reduced_motion="reduce", service_workers="block"
    ) as context:
        page = context.new_page()

        denied = browser.browser_type.name == "chromium"
        if denied:
            page.add_init_script("Object.defineProperty(Notification, 'permission', {value:'denied'})")

        # Check the real conditional read before the layout fixture replaces the count.
        # The static page makes no concurrent reads or writes to activity.
        page.goto(host + "/privacy.html", wait_until="domcontentloaded")
        result = page.evaluate("""async () => {
            const path = '/api/activity?chat=all';
            const first = await fetch(path, {cache:'no-store'});
            const feed = await first.json(), tag = first.headers.get('etag');
            const same = await fetch(path, {cache:'no-store', headers:{'If-None-Match':tag}});
            return [first.status, Array.isArray(feed.items), !!tag, same.status,
                    same.headers.get('etag') === tag, (await same.text()).length];
        }""")
        assert result == [200, True, True, 304, True, 0], result
        print(browser.browser_type.name + ": real activity returned 200 then empty 304", flush=True)

        def feed(route):
            response = route.fetch()
            assert response.status == 200, response.status
            # This body belongs to the layout fixture. Inheriting the server ETag
            # would validate different bytes and leave later fixture reads empty.
            route.fulfill(status=200, headers={"Cache-Control": "no-store"},
                          json={**response.json(), "unread_security": count})

        page.route(host + "/api/activity?chat=all", feed)
        for fmt in ("brew", "fest"):
            if fmt == "fest":
                assert page.request.post(host + "/api/format/switch", data={"format": fmt}).ok
            for count in (0, 123):
                page.goto(host + ("/#settings" if fmt == "brew" else "/#overview"))
                bell = page.locator(".bell-button:visible")
                expect(bell).to_have_count(1)
                bell.tap()
                expect(page.locator("[role=dialog] .push-setting")).to_have_count(0)
                heading = page.locator(".security-heading")
                expect(heading.locator("strong")).to_have_text("Безопасность")
                if count:
                    expect(heading.locator("span")).to_have_text("Новые · 123")
                else:
                    expect(heading.locator("span")).to_have_count(0)
                page.evaluate("document.fonts.ready")
                def check_rows(heading):
                    for width in (390, 320, 280):
                        page.set_viewport_size({"width": width, "height": 640})
                        for size in (100, 165, 200):
                            page.evaluate("z => document.documentElement.style.fontSize = z + '%'", size)
                            fits = heading.evaluate("""button => {
                                const panel = button.closest('[role=dialog]'), box = button.getBoundingClientRect();
                                const rows = button.classList.contains('security-heading') ? [button] : [...panel.querySelectorAll('.push-setting>.setting-line')];
                                const fits = el => el.scrollWidth <= el.clientWidth + 1;
                                const inside = el => {
                                    const bounds = el.getBoundingClientRect();
                                    return [...el.children].every(child => {
                                        const r = child.getBoundingClientRect();
                                        return r.width > 0 && r.left >= bounds.left - 1 && r.right <= bounds.right + 1;
                                    });
                                };
                                return box.height >= 44 && fits(panel) && fits(button) &&
                                    rows.length > 0 && rows.every(row => fits(row) && inside(row));
                            }""")
                            assert fits, (fmt, count, width, size)
                check_rows(heading)
                original = heading.get_attribute("aria-expanded")
                heading.tap()
                expect(heading).to_have_attribute("aria-expanded", "false" if original == "true" else "true")
                heading.tap()
                expect(heading).to_have_attribute("aria-expanded", original)
                page.locator("[role=dialog]").get_by_role("button", name="Закрыть", exact=True).tap()
                if fmt == "brew":
                    page.locator(".settings-list button.menu-choice", has_text="Уведомления").tap()
                else:
                    page.get_by_role("button", name="Настройки уведомлений", exact=True).tap()
                expect(page.locator("[role=dialog] .mention-inbox")).to_have_count(0)
                if denied:
                    help_button = page.get_by_role("button", name="Как разрешить", exact=True)
                    help_button.tap()
                    expect(help_button).to_have_attribute("aria-expanded", "true")
                check_rows(page.locator("[role=dialog] .push-setting").first)
                if denied:
                    help_button.tap()
                    expect(help_button).to_have_attribute("aria-expanded", "false")
                page.goto("about:blank")
        print("Owner security heading and count fit both formats at 280/320/390px and 100/165/200% text", flush=True)


def ios_install_guide(browser, guest, user_agent):
    """The pre-install guide uses numbered steps, unlike the installed app's help paragraphs."""
    if json.loads((ROOT / "ios/release.json").read_text())["url"]:
        return

    def check(page, selector):
        guide = page.locator(selector + " .ios-install")
        summary = guide.locator("summary")
        summary.tap()
        items = guide.locator("li")
        expect(items).to_have_count(3)
        expect(items.first).to_contain_text("Поделиться")
        expect(items.nth(1)).to_contain_text("Добавить")
        page.evaluate("document.fonts.ready")
        for width in (320, 280):
            page.set_viewport_size({"width": width, "height": 568})
            for size in (100, 165, 200):
                page.evaluate("z => document.documentElement.style.fontSize = z + '%'", size)
                # The document can fit even when a nested scrolling panel clips a word.
                fit = guide.evaluate("""details => {
                    const list = details.querySelector('ol'), css = getComputedStyle(list);
                    const bounds = details.getBoundingClientRect();
                    const lines = [...list.children].flatMap(item => {
                        const range = document.createRange();
                        range.selectNodeContents(item);
                        return [...range.getClientRects()];
                    });
                    return {
                        text: lines.length > 0 && lines.every(r => r.left >= bounds.left - 1 && r.right <= bounds.right + 1),
                        panel: details.scrollWidth <= details.clientWidth + 1,
                        numbers: css.listStyleType !== 'none' && parseFloat(css.paddingInlineStart) >= parseFloat(css.fontSize),
                        margin: details.closest('.settings-list') ? parseFloat(css.marginInlineStart) : null
                    };
                }""")
                assert fit["text"] and fit["panel"] and fit["numbers"], (selector, width, size, fit)
                if fit["margin"] is not None:
                    assert fit["margin"] == (51 if size == 100 else 0), (selector, width, size, fit)
        items.last.evaluate("item => item.scrollIntoView({block:'end'})")
        expect(items.last).to_be_in_viewport()
        summary.tap()
        expect(items.first).to_be_hidden()
        page.evaluate("document.documentElement.style.removeProperty('font-size')")
        page.set_viewport_size({"width": 320, "height": 568})

    with shared["staff_preview"]() as host, browser.new_context(
        viewport={"width": 320, "height": 568}, is_mobile=True, has_touch=True, user_agent=user_agent,
        locale="ru-RU", reduced_motion="reduce", service_workers="block"
    ) as context:
        page = context.new_page()
        page.goto(guest)
        check(page, ".email-install")
        page.goto(host + "/#settings")
        check(page, ".settings-list")
        page.goto(host + "/?notifications=android")
        check(page, ".android-notice-page")
        assert page.request.post(host + "/api/format/switch", data={"format": "fest"}).ok
        page.goto(host + "/#overview")
        check(page, ".fest-home")
        page.get_by_role("button", name="Настройки уведомлений", exact=True).tap()
        check(page, "[role=dialog] .push-setting")
        print("Safari install steps fit five panels at 280/320px and 100/165/200% text", flush=True)


def guest_install(page, origin):
    release = json.loads((ROOT / "android/release.json").read_text())
    held = release["sha256"] in json.loads((ROOT / "android/quarantine.json").read_text())
    apple = json.loads((ROOT / "ios/release.json").read_text())["url"]
    page.goto(origin)
    page.get_by_role("button", name="Войти", exact=True).wait_for()
    panel = page.get_by_role("region", name="Установить приложение")
    path = "/download/android/latest.apk"
    if held:
        assert panel.get_by_text("APK временно", exact=False).is_visible()
    else:
        link = panel.locator(f'a[href="{path}"]')
        assert release["versionName"] in link.inner_text()
        with page.expect_download() as received:
            link.click()
        file = received.value
        assert file.suggested_filename == release["file"]
        assert hashlib.sha256(file.path().read_bytes()).hexdigest() == release["sha256"]
    if apple:
        assert panel.get_by_role("link", name="iPhone и iPad", exact=False).get_attribute("href") == apple
    else:
        panel.locator("summary").click()
        assert panel.get_by_text("Откройте эту страницу в Safari", exact=False).is_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    calls = []
    page.on("request", lambda req: calls.append(req.url))
    page.goto(origin + "/?install=android")
    page.get_by_role("heading", name="Приложение для Android").wait_for()
    assert page.get_by_role("button", name="Войти", exact=True).count() == 0
    assert not any("/api/state" in url for url in calls)
    assert page.locator(f'a[href="{path}"]').count() == (0 if held else 1)


def main():
    keyboard = runpy.run_path(str(ROOT / "scripts/check-keyboard-ui.py"))
    code = json.loads((ROOT / "android/release.json").read_text())["versionCode"]
    expected = json.loads((ROOT / "dist/client/desk-version.json").read_text())["build"]
    cases = {"chromium": [(280, 653), (344, 882), (673, 841), (884, 1104), (915, 412), (1440, 900)],
             "webkit": [(375, 667), (393, 852), (430, 932), (852, 393), (820, 1180)]}
    with shared["staff_preview"](with_roster=True) as origin, shared["staff_preview"](as_owner=False) as guest, sync_playwright() as pw:
        request = pw.request.new_context()
        try:
            pending = keyboard["apply_fixture"](request, guest)
        finally:
            request.dispose()
        for engine, sizes in cases.items():
            browser_type = getattr(pw, engine)
            binary = ((os.getenv("CHROMIUM_PATH") or shutil.which("chromium")) if engine == "chromium"
                      else os.getenv("WEBKIT_PATH"))
            browser = browser_type.launch(executable_path=binary)
            try:
                with shared["staff_preview"](with_roster=True) as roster_origin:
                    shared["reactions_and_shared_schedule"](browser, roster_origin)
                    payroll_actions(browser, roster_origin)
                chat_mode_hit_targets(browser, origin)
                route_indicator(browser, origin)
                bottom_navigation_geometry(browser, origin, engine)
                mobile_agent = pw.devices["iPhone 13" if engine == "webkit" else "Pixel 5"]["user_agent"]
                group_topic_indicator(browser, mobile_agent)
                security_heading(browser, mobile_agent)
                startup = runpy.run_path(str(ROOT / "scripts/check-section-recovery.py"))
                startup["shell_styles"](browser, guest)
                startup["shell_modules"](browser, guest)
                if engine == "webkit":
                    ios_install_guide(browser, guest, pw.devices["iPhone 13"]["user_agent"])
                    bottom_checks=runpy.run_path(str(ROOT / "scripts/check-bottom135-ui.py"))
                    with shared["staff_preview"](as_owner=False) as guest_origin:
                        bottom_checks["check_guest_without_navigation"](browser, guest_origin)
                    bottom_checks["check_iphone_focus_viewport"](browser, origin)
                    bottom_checks["check_bottom_navigation"](browser, origin)
                    bottom_checks["check_native_navigation"](browser, origin)
                    with shared["staff_preview"](chat_colleagues=True) as taps_origin:
                        runpy.run_path(str(ROOT / "scripts/check-mobile-taps.py"))["check_mobile_taps"](browser, taps_origin)
                check_roster_period(browser, origin)
                # Exercise a fresh desktop profile opening a saved schedule link before any notification opt-in.
                with browser.new_context(viewport={"width": 1366, "height": 900}, locale="ru-RU") as desktop:
                    page = desktop.new_page()
                    page.goto(origin + "/#materials/schedule/kitchen", wait_until="domcontentloaded")
                    page.get_by_role("textbox", name="Дата графика", exact=True).wait_for(timeout=15000)
                    assert not page.evaluate("async () => Boolean(await navigator.serviceWorker?.getRegistration())")
                    print(f"{engine}: cold desktop schedule opened")
                for width, height in sizes:
                    options = {"viewport": {"width": width, "height": height}, "is_mobile": width < 1300,
                               "has_touch": width < 1300, "locale": "ru-RU", "reduced_motion": "reduce",
                               "color_scheme": "dark" if width % 2 else "light"}
                    android = engine == "chromium" and width < 1300
                    if engine == "webkit":
                        options["user_agent"] = pw.devices["iPad (gen 7)" if width == 820 else "iPhone 13"]["user_agent"]
                    elif android:
                        options["user_agent"] = shared["ANDROID_AGENT"]
                    with browser.new_context(**options) as context:
                        if (width, height) == sizes[0]:
                            guest_page = context.new_page()
                            guest_install(guest_page, guest)
                            guest_page.close()
                            print(f"{engine}: guest Android download and iOS installation passed")
                        page = context.new_page()
                        errors = []
                        page.on("pageerror", lambda error: errors.append(str(error)))
                        assert registration(page, origin, code if android else None) == expected
                        shared["workspace"](page, origin, code if android else None)
                        other_sections(page, f"Накладная для проверки {engine} {width}×{height}")
                        if width in (344, 375, 820):
                            staff_desk(page, f'{engine}-{width}')
                        if width in (344, 375):
                            fest_desk(page)
                        if engine == "webkit" and width in (375, 820):
                            apple_diary_tap(page, origin)
                        if engine == "webkit" and width == 375:
                            apple_chat_tap(page, origin)
                        assert not errors, errors
                    print(f"{engine} {width}×{height}: registration and staff sections passed", flush=True)
                keyboard_sizes = ([(1024, 768, 164, 320), (820, 1180, 210, 540), (390, 844, 100, 365),
                                   (320, 568, 70, 193), (375, 667, 100, 238), (667, 375, 63, 146)]
                                  if engine == "webkit" else [(360, 800, 80, 365), (673, 841, 120, 360)])
                for width, height, top, visible in keyboard_sizes:
                    options = {"viewport": {"width": width, "height": height}, "is_mobile": True,
                               "has_touch": True, "locale": "ru-RU", "reduced_motion": "reduce"}
                    keyboard["check_keyboard"](browser, origin, guest, options, top, visible, pending)
                    print(f"{engine} {width}×{height}: keyboard pan, form, picker, approval and chat passed", flush=True)
                if engine == "chromium":
                    changing_screen(browser, origin, code)
                    divided_displays(browser, origin, guest)
                if engine == "webkit":
                    followups = runpy.run_path(str(ROOT / "scripts/check-support-followups.py"))
                    with shared["staff_preview"](chat_colleagues=True) as video_origin:
                        followups["inline_chat_media"](browser, video_origin)
                        followups["video_from_gallery"](browser, video_origin, "short-chromium-camera.mp4")
                        followups["video_from_gallery"](browser, video_origin, "ios-camera-note.mp4", system_camera=True)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
