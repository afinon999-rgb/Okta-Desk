"""Exercise forms with a keyboard that shrinks and pans only the visual viewport."""
import uuid

# set_viewport_size changes the layout viewport too. Safari can leave it intact
# and report the keyboard and focus pan only through VisualViewport events.
KEYBOARD = """([top, height, scale = null]) => {
  const view = window.visualViewport;
  for (const [key, value] of Object.entries({offsetTop: top, height, scale})) {
    if (value === null) delete view[key];
    else Object.defineProperty(view, key, {configurable: true, value});
  }
  view.dispatchEvent(new Event('resize'));
  view.dispatchEvent(new Event('scroll'));
  return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
}"""


def inside(control, top, height):
    control.page.wait_for_function(
        """([el, top, height]) => {
          const r = el.getBoundingClientRect();
          return r.height > 0 && r.top >= top - 1 && r.bottom <= top + height + 1;
        }""", arg=[control.element_handle(), top, height], timeout=3000)


def apply_fixture(request, origin):
    email = f"layout-{uuid.uuid4().hex[:12]}@example.test"
    form = {"email": email, "password": "test-pass-47", "role": "barista", "format": "brew",
            "workplace": "kirova", "phone": "+79990000000", "full_name": "Пробная Анкета", "gender": "female",
            "birth_date": "1996-02-29"}
    assert request.post(origin + "/api/auth/apply", headers={"origin": origin}, data=form).ok
    session = request.post(origin + "/api/auth/login", headers={"origin": origin},
                           data={"email": email, "password": form["password"]})
    assert session.ok
    cookie = session.headers["set-cookie"].split(";", 1)[0]
    state = request.get(origin + "/api/state", headers={"cookie": cookie}).json()
    assert state["viewer"]["staff_access"] is False
    return state


def check_keyboard(browser, origin, guest, options, top, height, pending_state):
    if options["viewport"]["width"] == 820:
        check_registration_root_pan(browser, guest)
    with browser.new_context(**options, service_workers="block") as context:
        page = context.new_page()
        page.goto(guest + "/register")
        email = page.locator('[name=email]')
        email.fill("draft@example.test")
        page.evaluate(KEYBOARD, [top, height])
        screen = page.locator(".email-screen")
        inside(screen, top, height)
        assert abs(screen.bounding_box()["height"] - height) <= 1
        inside(email, top, height)

        # During a transition Safari can briefly return zero and then settle without another event.
        page.evaluate(KEYBOARD, [0, 0])
        inside(screen, top, height)
        if options["viewport"]["width"] == 320:
            # On a small iPhone the transition spans more than the first delayed read.
            page.wait_for_timeout(650)
        page.evaluate("""([top, height]) => {
          Object.defineProperty(visualViewport, 'height', {configurable: true, value: height});
          Object.defineProperty(visualViewport, 'offsetTop', {configurable: true, value: top});
        }""", [top + 7, height + 15])
        inside(screen, top + 7, height + 15)
        assert abs(screen.bounding_box()["height"] - height - 15) <= 1
        page.evaluate(KEYBOARD, [top, height])

        note = page.locator("textarea")
        note.fill("Черновик")
        inside(note, top, height)
        submit = page.get_by_role("button", name="Отправить заявку")
        scroller = screen.locator(".email-scroll")
        scroller.evaluate("(el) => { el.scrollTop = el.scrollHeight; }")
        assert scroller.evaluate("el => el.scrollTop > 0") and screen.evaluate("el => el.scrollTop === 0")
        inside(submit, top, height)
        # The OS can pan again without changing the keyboard height.
        page.evaluate(KEYBOARD, [top + 16, height])
        inside(screen, top + 16, height)
        assert note.input_value() == "Черновик" and email.input_value() == "draft@example.test"
        # A tap on the iPad form margin can arrive while Safari still focuses the field.
        note.focus()
        screen.dispatch_event("click")
        assert not note.evaluate("el => el === document.activeElement")
        assert note.input_value() == "Черновик"
        email.focus()
        email.dispatch_event("click")
        assert email.evaluate("el => el === document.activeElement")
        page.get_by_role("combobox", name="Пол").click()
        picker = page.get_by_role("dialog", name="Пол")
        inside(picker, top + 16, height)
        picker.get_by_role("option", name="Женский").click()
        page.evaluate(KEYBOARD, [None, None])
        assert abs(screen.bounding_box()["height"] - page.evaluate("innerHeight")) <= 1
        assert note.input_value() == "Черновик"

        # Pinching alone belongs to Safari. Opening and dismissing the keyboard
        # at that same zoom level must still resize the form and preserve text.
        if context.browser.browser_type.name == "webkit":
            scale = 1.25
            original = screen.bounding_box()
            zoom_height = original["height"] / scale
            email.focus()
            page.evaluate(KEYBOARD, [12, zoom_height, scale])
            assert screen.bounding_box()["height"] == original["height"]
            page.evaluate(KEYBOARD, [top, height / scale, scale])
            inside(screen, top, height / scale)
            inside(email, top, height / scale)
            page.evaluate(KEYBOARD, [12, zoom_height, scale])
            assert abs(screen.bounding_box()["height"] - original["height"]) <= 1
            assert page.evaluate("visualViewport.scale") == scale
            assert email.input_value() == "draft@example.test"
            page.evaluate(KEYBOARD, [None, None])

        # WebKit correctly refuses the Secure login cookie on the HTTP-only local
        # preview. Use the pending response from that same isolated server for geometry.
        page.route(guest + "/api/state*", lambda route: route.fulfill(json=pending_state))
        page.goto(guest)
        status = page.get_by_role("button", name="Проверить статус")
        profile = page.get_by_role("button", name="Профиль", exact=True)
        status.wait_for()
        for font_size in ("100%", "175%"):
            page.evaluate("size => document.documentElement.style.fontSize = size", font_size)
            a, b = status.bounding_box(), profile.bounding_box()
            assert min(a["height"], b["height"]) >= 44
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            if b["y"] >= a["y"] + a["height"]:
                assert b["y"] - a["y"] - a["height"] >= 8
            else:
                assert abs(a["y"] - b["y"]) < 1 and abs(a["height"] - b["height"]) < 1
                assert b["x"] - a["x"] - a["width"] >= 8
        page.evaluate("document.documentElement.style.removeProperty('font-size')")
        status.click()
        profile.click()
        dialog = page.get_by_role("dialog", name="Профиль")
        dialog.wait_for()
        page.evaluate(KEYBOARD, [top, height])
        inside(dialog, top, height)
        dialog.get_by_role("button", name="Закрыть", exact=True).click()

        page.goto(origin + "/#topics/bar")
        draft = page.get_by_role("textbox", name="Сообщение", exact=True)
        draft.fill("Текст в рабочем чате")
        page.evaluate(KEYBOARD, [top, height])
        inside(draft, top, height)
        inside(page.get_by_role("button", name="Отправить сообщение"), top, height)
        assert not page.locator(".announcement-audience").count()
        if options['viewport']['width']<=760 or height<470:
            assert page.locator('.chat-mode-bar:visible,.chat-context-actions:visible').count()==0
        page.evaluate(KEYBOARD, [None, None])
        assert draft.input_value() == "Текст в рабочем чате"
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

        for route,hint in [('topics','Тема или сообщение'),('topics?view=direct','Имя или сообщение')]:
            page.goto(origin+'/#'+route)
            compact=page.evaluate("matchMedia('(max-width:760px), (pointer:coarse) and (orientation:landscape) and (max-width:1000px) and (max-height:550px)').matches")
            search=page.get_by_placeholder("Поиск чатов" if compact else hint,exact=True)
            search.fill('Сохранённый поиск')
            page.evaluate(KEYBOARD,[top,height])
            inside(search,top,height)
            assert search.evaluate('el=>el===document.activeElement')
            assert search.input_value()=='Сохранённый поиск'
            page.evaluate(KEYBOARD,[None,None])
            assert search.input_value()=='Сохранённый поиск'

        if options["viewport"]["width"] == 390:
            page.goto(origin + "/#invoices")
            page.get_by_role("button", name="Загрузить накладную", exact=True).click()
            dialog = page.get_by_role("dialog", name="Загрузить накладную")
            note = dialog.get_by_role("textbox", name="Комментарий (необязательно)", exact=True)
            note.fill("Накладная после поворота")
            page.set_viewport_size({"width": 844, "height": 390})
            page.evaluate(KEYBOARD, [55, 208])
            inside(note, 55, 208)
            assert note.evaluate("el => el === document.activeElement")
            assert note.input_value() == "Накладная после поворота"
            assert dialog.evaluate("el => el.scrollHeight > el.clientHeight")
            page.evaluate(KEYBOARD, [None, None])
            dialog.get_by_role("button", name="Отмена", exact=True).click()
            dialog.wait_for(state="hidden")


def check_registration_root_pan(browser, origin):
    with browser.new_context(viewport={"width": 820, "height": 1052}, locale="ru-RU",
                             service_workers="block", has_touch=True, is_mobile=True) as context:
        page = context.new_page()
        page.goto(origin + "/register")
        email = page.locator("input[type=email]").first
        note = page.locator("textarea").first
        email.fill("draft@example.test")
        page.set_viewport_size({"width": 820, "height": 715})
        note.fill("Черновик")
        note.blur()
        page.set_viewport_size({"width": 820, "height": 1052})
        page.evaluate("document.body.style.minHeight='1067px'")

        def pan():
            page.evaluate("window.scrollTo(window.scrollX,15);visualViewport.dispatchEvent(new Event('resize'))")
            page.wait_for_timeout(100)

        # Editing, zoom, keyboard coverage and other pages retain their document position.
        email.focus()
        pan()
        assert page.evaluate("window.scrollY") == 15
        email.blur()
        page.evaluate(KEYBOARD, [0, 1052 / 1.25, 1.25])
        pan()
        assert page.evaluate("window.scrollY") == 15
        page.evaluate(KEYBOARD, [0, 715, 1])
        pan()
        assert page.evaluate("window.scrollY") == 15
        page.evaluate(KEYBOARD, [None, None, None])
        page.locator(".email-screen").evaluate("el => el.classList.replace('email-screen','pan-fixture')")
        pan()
        assert page.evaluate("window.scrollY") == 15
        page.locator(".pan-fixture").evaluate("el => el.classList.replace('pan-fixture','email-screen')")
        pan()
        page.wait_for_function("window.scrollY === 0")
        box = page.locator(".email-screen").bounding_box()
        assert abs(box["y"]) <= 1 and abs(box["y"] + box["height"] - 1052) <= 1, box
        assert email.input_value() == "draft@example.test" and note.input_value() == "Черновик"

        # Root recovery must leave the form's own scroll position intact at the same height.
        scroller = page.locator(".email-scroll")
        scroller.evaluate("el => { el.style.flex='none'; el.style.height='200px'; el.scrollTop=37; }")
        scroll_before = scroller.evaluate("el => el.scrollTop")
        assert scroll_before > 0
        pan()
        page.wait_for_function("window.scrollY === 0")
        assert scroller.evaluate("el => el.scrollTop") == scroll_before

        # A late document pan after the first frame must also settle without a size change.
        email.focus()
        email.blur()
        page.wait_for_timeout(150)
        page.evaluate("window.scrollTo(window.scrollX,15)")
        page.wait_for_timeout(600)
        assert page.evaluate("window.scrollY") == 0
        assert email.input_value() == "draft@example.test" and note.input_value() == "Черновик"
