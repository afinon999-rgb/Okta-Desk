"""Regression cases for a missing shared ESM child, a short release recoil and a stalled poker read."""
import re
import time

from playwright.sync_api import expect


def section(browser, origin):
    with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                             service_workers="block") as context:
        page = context.new_page()
        page.goto(origin + "/#overview")
        page.locator(".board-grid").wait_for()
        graph = page.locator("#desk-lazy-imports").evaluate("el=>JSON.parse(el.textContent)")
        chat = next(url for url in graph if re.fullmatch(r"/assets/chat-\w{8}\.js", url))
        views = next(url for url in graph if re.fullmatch(r"/assets/views-\w{8}\.js", url))
        child = next(url for url in graph[chat] if url not in graph[views])
        calls = []
        online = False

        def load(route):
            url = route.request.url
            calls.append(url)
            if not online and url == origin + child:
                return route.abort("internetdisconnected")
            route.continue_()

        page.route(origin + "/assets/**", load)
        page.locator(".mobile-nav").get_by_role("button", name="Чат", exact=True).click()
        retry = page.locator(".section-load-error").get_by_role("button", name="Повторить", exact=True)
        retry.wait_for()
        assert not any(".js?retry=" in url for url in calls)
        page.evaluate("window.beforeRetry = true")
        online = True
        retry.click()
        row = page.locator(".chat-list-row").filter(has_text="Передача смены")
        row.wait_for()
        assert page.evaluate("window.beforeRetry")
        assert origin + child + "?retry=1" in calls
        assert all(url.split("?")[0] in {origin + key for key in [chat, *graph[chat]]}
                   for url in calls if ".js?retry=" in url)
        row.click()
        composer = page.locator(".composer textarea")
        text = "Проверка ответа " + str(time.monotonic_ns())
        composer.fill(text)
        page.get_by_role("button", name="Отправить сообщение", exact=True).click()
        message = page.locator(".message-feed").get_by_text(text, exact=True)
        message.wait_for()
        composer.fill("Черновик")
        reply = page.locator(".composer-context .ops-reply")
        for end, selected in [(27, False), (42, True)]:
            message.evaluate("""(node,end)=>{
              const pointer=(type,distance)=>node.dispatchEvent(new PointerEvent(type,{
                bubbles:true,pointerType:'touch',pointerId:17,isPrimary:true,clientX:240-distance,clientY:100
              }));
              pointer('pointerdown',0);pointer('pointermove',57);
              if(!node.closest('.reply-ready'))throw Error('Missing reply indicator');
              pointer('pointermove',end);pointer('pointerup',end);
            }""", end)
            expect(reply).to_have_count(int(selected))
            expect(composer).to_have_value("Черновик")
        page.get_by_role("button", name="Отменить ответ", exact=True).click()
        expect(composer).to_have_value("Черновик")


def poker(browser, origin):
    with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
        user = context.request.get(origin + "/api/state").json()["viewer"]["id"]
        page = context.new_page()
        stale, fresh, writes = [], [], []

        def snapshot(version):
            now = int(time.time() * 1000)
            player = dict(id=user, name="Тест", seat=1, stack=1490, streetBet=10)
            bot = dict(id="bot", name="Осьминог", seat=2, stack=1480, streetBet=20, bot=True)
            table = dict(id=1, revision=version, handId="test", practice=True, blinds=[10, 20],
                         phase="preflop" if version == 1 else "flop", players=[player, bot],
                         actorSeat=1, deadline=now+17000, bet=20 if version == 1 else 0, pot=30,
                         legal=dict(minRaiseTo=40, maxRaiseTo=1500, canRaise=True, callAmount=10))
            return dict(table=table, serverNow=now, breakAt=now+180000, resumesAt=now+240000, myPracticeTable=1)

        def intercept(route):
            if route.request.method == "POST":
                writes.append(route.request.post_data_json)
                return route.fulfill(status=409, json={"error":"Ход изменился."})
            if writes:
                fresh.append(route)
            elif not stale:
                stale.append(None)
                route.fulfill(json=snapshot(1))
            else:
                stale.append(route)

        page.route(origin + "/api/poker**", intercept)
        page.goto(origin + "/#poker?table=1")
        page.get_by_role("button", name="Повысить", exact=True).click()
        form = page.locator(".pk-raise")
        field = form.locator("input[type=number]")
        for value in ["", "39", "1501"]:
            field.fill(value)
            expect(form.locator("button[type=submit]")).to_be_disabled()
        field.fill("520")
        until = time.monotonic() + 4
        with page.expect_request(origin + "/api/poker?table=1"):
            page.evaluate("window.dispatchEvent(new Event('online'))")
        while len(stale) < 2 and time.monotonic() < until:
            page.wait_for_timeout(20)
        assert len(stale) >= 2
        with page.expect_request(origin + "/api/poker?table=1", timeout=4000):
            form.get_by_role("button", name="Внести 510").click()
        expect(form.locator(".form-error")).to_have_text("Ход изменился.")
        expect(form.locator("button[type=submit]")).to_be_disabled()
        until = time.monotonic() + 4
        while not fresh and time.monotonic() < until:
            page.wait_for_timeout(20)
        assert fresh
        fresh[0].fulfill(json=snapshot(2))
        expect(form).to_have_count(0)
        expect(page.get_by_role("button", name="Ставка", exact=True)).to_be_enabled()
        expect(page.locator(".poker-game .form-error")).to_have_count(0)
        assert len(writes) == 1 and writes[0]["amount"] == 520
        for read in stale[1:]:
            read.abort()
