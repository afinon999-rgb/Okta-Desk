"""Regressions for section recovery, chat gestures, dialog stacking, revalidation and poker."""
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
            # Keep the child unavailable across the visible chat's one automatic retry.
            if not online and url.split("?")[0] == origin + child:
                return route.abort("internetdisconnected")
            route.continue_()

        page.route(origin + "/assets/**", load)
        page.locator(".mobile-nav").get_by_role("button", name="Чат", exact=True).click()
        retry = page.locator(".section-load-error").get_by_role("button", name="Повторить", exact=True)
        retry.wait_for()
        assert origin + child + "?retry=1" in calls, calls
        assert origin + chat + "?retry=1" in calls, calls
        assert not any(".js?retry=" in url and not url.endswith("?retry=1") for url in calls), calls
        page.evaluate("window.beforeRetry = true")
        online = True
        retry.click()
        row = page.locator(".chat-list-row").filter(has_text="Передача смены")
        row.wait_for()
        assert page.evaluate("window.beforeRetry")
        assert origin + child + "?retry=2" in calls, calls
        assert origin + chat + "?retry=2" in calls, calls
        assert not any(url.endswith("?retry=3") for url in calls), calls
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
        for peak, end, dy, selected in [(57, 27, 0, False), (57, 42, 0, True), (50, 40, 30, True)]:
            message.evaluate("""(node,[peak,end,dy])=>{
              const pointer=(type,distance,y)=>node.dispatchEvent(new PointerEvent(type,{
                bubbles:true,pointerType:'touch',pointerId:17,isPrimary:true,clientX:240-distance,clientY:100-y
              }));
              pointer('pointerdown',0,0);pointer('pointermove',peak,dy);
              if(!node.closest('.reply-ready'))throw Error('Missing reply indicator');
              pointer('pointermove',end,dy);pointer('pointerup',end,dy);
            }""", [peak, end, dy])
            expect(reply).to_have_count(int(selected))
            if selected:
                page.get_by_role("button", name="Отменить ответ", exact=True).click()
            expect(composer).to_have_value("Черновик")

        page.set_viewport_size({"width": 1024, "height": 768})
        for mode in ["reduce", "no-preference"]:
            page.emulate_media(reduced_motion=mode)
            for trigger in [page.get_by_role("button", name="Параметры чата", exact=True),
                            page.locator(".message-feed .bubble-more").last]:
                trigger.click()
                close = page.locator(".thread .scrim").get_by_role("button", name="Закрыть", exact=True)
                close.wait_for()
                assert close.evaluate("""button=>{
                    const r=button.getBoundingClientRect();
                    return [[.5,.5],[.2,.2],[.8,.2],[.8,.8],[.2,.8]].every(([x,y])=>
                      button.contains(document.elementFromPoint(r.left+x*r.width,r.top+y*r.height)));
                }""")
                close.click()
                expect(composer).to_have_value("Черновик")

    with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        page.goto(origin + "/#topics")
        page.get_by_role("button", name="Действия чата", exact=True).click()
        page.get_by_role("button", name="Новая тема", exact=True).first.click()
        title = page.locator(".topic-form input[maxlength='80']")
        title.fill("Тестовый черновик")
        page.locator(".topic-form .choice-trigger").first.click()
        picker = page.locator("dialog.choice-dialog")
        expect(picker).to_be_visible()
        page.route("**/api/state?*", lambda r: r.fulfill(status=503, json={"error": "Сеть недоступна"}))
        page.evaluate("""()=>{
            Object.defineProperty(document,'hidden',{value:true,configurable:true});
            document.dispatchEvent(new Event('visibilitychange'));
            delete document.hidden;
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        retry = page.locator("#session-check [data-launch-retry]")
        expect(retry).to_be_visible()
        expect(picker).to_be_hidden()
        retry.focus()
        expect(retry).to_be_focused()
        page.unroute("**/api/state?*")
        retry.click()
        expect(picker).to_be_visible()
        picker.get_by_role("button",name="Закрыть список").click()
        expect(title).to_have_value("Тестовый черновик")

        assert page.request.post(origin + "/api/format/switch", data={"format": "fest"}).ok
        # A fresh document makes the selected format authoritative.
        page.goto(origin + "/?fest=1#team")
        home = page.locator(".fest-team-page header .text-button").first
        expect(home).to_have_text("На главную")
        assert home.bounding_box()["height"] >= 44
        home.click()
        page.locator(".fest-links").wait_for()
        assert page.request.post(origin + "/api/format/switch", data={"format": "brew"}).ok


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
        next_turn = snapshot(2)
        next_turn["table"]["deadline"] = next_turn["serverNow"] + 3000
        fresh[0].fulfill(json=next_turn)
        expect(form).to_have_count(0)
        expect(page.get_by_role("button", name="Ставка", exact=True)).to_be_enabled()
        expect(page.locator(".poker-game .form-error")).to_have_count(0)
        assert len(writes) == 1 and writes[0]["amount"] == 520
        expect(page.locator(".pk-seat.me")).to_contain_text("Ваш ход")
        expect(page.locator(".pk-turn-heading")).to_contain_text("Время хода истекло", timeout=6000)
        expect(page.locator(".pk-seat.me")).not_to_contain_text("Ваш ход")
        expect(page.get_by_role("button", name="Ставка", exact=True)).to_be_disabled()
        for read in stale[1:] + fresh[1:]:
            read.abort()


def shell_styles(browser, origin):
    """The neutral retry remains accessible while the main CSS is missing."""
    for failure in ("pending", "lost", "unavailable"):
        with browser.new_context(viewport={"width": 393, "height": 852}, is_mobile=True,
                                 has_touch=True, service_workers="block") as context:
            page = context.new_page()
            attempts, pending = [], []
            online = False

            def intercept(route):
                attempts.append(route.request.url)
                if online:
                    return route.continue_()
                if failure == "pending":
                    pending.append(route)
                    return
                if failure == "lost":
                    return route.abort("internetdisconnected")
                route.fulfill(status=503, headers={"Cache-Control": "no-store"}, body="")

            page.route(re.compile(r"/assets/okta-desk-\w{8}\.css(?:\?retry=1)?$"), intercept)
            page.goto(origin + "/register", wait_until="commit")
            retry = page.locator("#startup-fallback a")
            retry.wait_for()
            page.wait_for_function("document.querySelector('#startup-fallback')._oktaWatching === true")
            if failure == "pending":
                page.wait_for_function("document.querySelector('link[rel=stylesheet]') !== null")
                assert pending
            else:
                page.wait_for_function("document.querySelector('#desk-shell-style')._oktaReady.then(ready=>!ready)")
                assert sum(url.endswith("?retry=1") for url in attempts) == 1, attempts
            assert not page.locator("#root").evaluate("el=>el.hasChildNodes()")
            assert retry.evaluate("el=>el.getBoundingClientRect().height >= 44")
            online = True
            if pending:
                for route in pending:
                    route.continue_()
            else:
                retry.click()
            page.locator(".email-screen").wait_for()
            expect(retry).to_be_hidden()
            assert page.evaluate("""() => {
                const links = document.querySelectorAll('link[rel=stylesheet][href*="/assets/okta-desk-"]');
                return links.length === 1 && links[0].sheet.cssRules.length > 0;
            }""")


def shell_modules(browser, origin):
    """One automatic attempt after a failed graph, then recovery remains manual."""
    for target in ("okta-desk", "chunk"):
        with browser.new_context(viewport={"width": 393, "height": 852}, is_mobile=True,
                                 has_touch=True, service_workers="block") as context:
            page = context.new_page()
            failed, recovered, documents, failures = [], [], [], []
            page.on("request", lambda req: documents.append(req.url) if req.is_navigation_request() else None)
            # Include transient hints removed on load. WebKit must never see one.
            page.add_init_script("""
                window.shellHints = [];
                new MutationObserver(changes => {
                    for (const change of changes) for (const node of change.addedNodes)
                        if (node.rel === 'modulepreload') window.shellHints.push(node.getAttribute('href'));
                }).observe(document, {subtree:true, childList:true});
            """)
            def verify_hints():
                hints, allowed = page.evaluate("""() => [
                    window.shellHints,
                    navigator.userAgentData?.brands?.some(b=>b.brand==='Chromium') && !navigator.connection?.saveData
                        ? JSON.parse(document.getElementById('desk-shell-imports').textContent) : []
                ]""")
                assert sorted(hints) == sorted(allowed), (hints, allowed)
                assert len(set(hints)) == len(hints)
                return bool(hints)

            online = False

            def interrupt(route):
                url = route.request.url
                if not failed or url == failed[0]:
                    if not online:
                        failed.append(url)
                        failures.append(len(documents))
                        return route.abort("internetdisconnected")
                    recovered.append(url)
                route.continue_()

            page.route(re.compile(r"/assets/" + target + r"-\w{8}\.js$"), interrupt)
            page.goto(origin + "/register", wait_until="load")
            assert failed and len(documents) == 1
            warmed = verify_hints()
            # Wait through the second failed graph before offering the network.
            # Otherwise a manual click races the one automatic reload on slow CI.
            page.wait_for_function("performance.getEntriesByType('navigation')[0].type==='reload'")
            page.wait_for_load_state("load")
            assert documents == [origin + "/register"] * 2, documents
            assert verify_hints() == warmed
            # Chromium can fall back to the actual import after an interrupted
            # hint. Both requests must belong to the same entry in that document.
            cap = 2 if warmed and target == "chunk" else 1
            assert len(set(failed)) == 1 and set(failures) == {1, 2}, (failed, failures)
            assert all(1 <= failures.count(n) <= cap for n in (1, 2)), failures
            retry = page.locator("#startup-fallback a")
            retry.wait_for()
            assert not page.locator("#root").evaluate("el=>el.hasChildNodes()")
            online = True
            retry.click()
            page.locator(".email-screen").wait_for()
            assert failed[0] in recovered and page.url == origin + "/register"
            assert documents == [origin + "/register"] * 3 and len(recovered) == 1, (documents, recovered)
            expect(page.locator("link[rel=modulepreload]")).to_have_count(0)
            expect(retry).to_be_hidden()
