"""Exercise the public registration UI using Playwright and an installed Chromium."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import time
from xml.etree import ElementTree

from playwright.sync_api import sync_playwright


ANDROID_RELEASE = json.loads((Path(__file__).resolve().parents[1] / "android/release.json").read_text())
ANDROID_PACKAGE = ANDROID_RELEASE.get("packageName", "ru.oktabrew.desk")


def android_query(code):
    if not code:
        return ""
    channel = "&desk_package=mobile" if ANDROID_PACKAGE == "ru.oktabrew.desk.mobile" else ""
    return f"?desk_android={code}{channel}"


def watch_native_contextmenu(page):
    page.evaluate("""() => {
      window.__qaNativeContextMenu=[];
      window.__qaNativeContextListener=event=>window.__qaNativeContextMenu.push({
        cancelable:event.cancelable,prevented:event.defaultPrevented
      });
      // Registered after the application's capture guard but before React's bubble handlers.
      document.addEventListener('contextmenu',window.__qaNativeContextListener,true);
    }""")


def emit_system_contextmenu(target):
    # Headless Chromium opens the app's touch menu but does not emit Android's native
    # contextmenu for a CDP touch. Supply that cancellable browser event separately.
    target.evaluate("""element => element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles:true,cancelable:true,button:2
    }))""")


def assert_native_contextmenu(page):
    try:
        page.wait_for_function("""() => window.__qaNativeContextMenu?.some(
          event => event.cancelable && event.prevented)""", timeout=3000)
    finally:
        page.evaluate("""() => {
          document.removeEventListener('contextmenu',window.__qaNativeContextListener,true);
          delete window.__qaNativeContextListener;
        }""")


def long_press_guard(page, target=None):
    """Check cancellable native events without interrupting the app's own handlers."""
    target = target or page.locator("main h1").first
    target.wait_for()
    return target.evaluate("""target => {
      const coarse=matchMedia('(pointer:coarse)').matches;
      const body=getComputedStyle(document.body),bodySelect=body.userSelect||body.webkitUserSelect;
      const callout=body.getPropertyValue('-webkit-touch-callout');
      if(coarse&&(bodySelect!=='none'||(CSS.supports('-webkit-touch-callout','none')&&callout!=='none')))
        throw Error('Coarse-pointer body selection is not disabled: '+bodySelect+' / '+callout);
      function fire(element,type){
        let reached=0;
        const listener=()=>{reached++};
        element.addEventListener(type,listener);
        const event=new Event(type,{bubbles:true,cancelable:true});
        element.dispatchEvent(event);
        element.removeEventListener(type,listener);
        return {prevented:event.defaultPrevented,reached};
      }
      for(const type of ['contextmenu','selectstart']){
        const result=fire(target,type);
        if(result.prevented!==coarse||result.reached!==1)
          throw Error(type+' guard/propagation mismatch: '+JSON.stringify({coarse,...result}));
      }
      const form=target.closest('main')||document.body;
      const input=document.querySelector('input[name="email"],.composer textarea')||document.createElement('input');
      if(!input.isConnected)form.append(input);
      const editable=document.createElement('div');editable.contentEditable='true';
      const text=document.createElement('span');text.textContent='QA editable';editable.append(text);form.append(editable);
      try{
        for(const element of [input,text])for(const type of ['contextmenu','selectstart']){
          const result=fire(element,type);
          if(result.prevented||result.reached!==1)throw Error(type+' was blocked inside an editable control');
        }
        const inputStyle=getComputedStyle(input),inputSelect=inputStyle.userSelect||inputStyle.webkitUserSelect;
        if(coarse&&inputSelect!=='text')throw Error('Editable text selection was not restored: '+inputSelect);
      }finally{editable.remove();if(input!==document.querySelector('input[name="email"],.composer textarea'))input.remove();}
      return coarse;
    }""")


def verify(page, origin, android_code=None):
    route = "/register" + android_query(android_code)
    response = page.goto(origin.rstrip("/") + route, wait_until="networkidle")
    assert response.ok, response.status
    page.locator("label").filter(has=page.locator('input[name="format"][value="brew"]')).click()

    for name, choice, field_name in [("Пол", "Мужской", "gender"), ("Должность", "Другое", "role")]:
        trigger = page.get_by_role("combobox", name=re.compile("^" + name))
        trigger.click()
        dialog = page.get_by_role("dialog", name=name)
        assert dialog.is_visible()
        if field_name == "role":
            assert dialog.get_by_role("option").all_text_contents() == [
                "Бариста", "Повар", "Кухонный рабочий", "Другое"
            ]
        box = dialog.bounding_box()
        assert box and box["x"] >= -1 and box["x"] + box["width"] <= page.viewport_size["width"] + 1
        dialog.get_by_role("option", name=choice, exact=True).click()
        control = page.locator(f'select[name="{field_name}"]')
        assert control.locator("option:checked").inner_text() == choice
        assert control.evaluate("(el) => new FormData(el.form).get(el.name) === el.value")
        trigger.press("ArrowDown")
        selected = dialog.get_by_role("option", selected=True)
        assert selected.inner_text() == choice
        selected.press("Home")
        assert dialog.get_by_role("option").first.evaluate("(el) => el === document.activeElement")
        page.keyboard.press("Escape")
        assert trigger.evaluate("(el) => el === document.activeElement")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    long_press_guard(page)
    return page.locator('meta[name="okta-desk-build"]').get_attribute("content")


def verify_android(serial, origin):
    """Use the installed APK and Android's accessibility tree on a dedicated QA device."""
    def shell(*args):
        return subprocess.check_output(["adb", "-s", serial, "shell", *args], text=True, timeout=30)

    def screen():
        data = shell("uiautomator", "dump", "/dev/tty")
        start, end = data.find("<hierarchy"), data.rfind("</hierarchy>")
        if start < 0 or end < start:
            return []
        return list(ElementTree.fromstring(data[start:end + len("</hierarchy>")]).iter("node"))

    def find(label, scroll=False):
        deadline = time.monotonic() + 55
        while time.monotonic() < deadline:
            for node in screen():
                names = [node.get("text", ""), node.get("content-desc", "")]
                if any(n == label or n.startswith(label + ",") for n in names):
                    return node
            if scroll:
                swipe = [width // 2, height * 7 // 10, width // 2, height * 3 // 10, 250]
                shell("input", "swipe", *map(str, swipe))
            time.sleep(0.5)
        raise AssertionError(f"Installed APK did not display {label!r}")

    def tap(node):
        left, top, right, bottom = map(int, re.findall(r"\d+", node.get("bounds", "")))
        shell("input", "tap", str((left + right) // 2), str((top + bottom) // 2))

    width, height = map(int, re.findall(r"(\d+)x(\d+)", shell("wm", "size"))[-1])
    shell("am", "start", "-a", "android.intent.action.VIEW", "-d", origin.rstrip("/") + "/register",
          "-n", ANDROID_PACKAGE + "/.DeskActivity")
    tap(find("Окта-Брю"))
    for field, choice in [("Пол", "Мужской"), ("Должность", "Другое")]:
        tap(find(field, scroll=True))
        find("Закрыть список")
        if field == "Должность":
            for role in ["Бариста", "Повар", "Кухонный рабочий", "Другое"]:
                find(role)
        tap(find(choice))
        # The trigger announces both the field and its committed value.
        find(field + ", " + choice)
    print("Installed Android APK: registration choices match the web form")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    parser.add_argument("--chromium")
    parser.add_argument("--android-serial", help="also check the signed APK on this adb device")
    args = parser.parse_args()
    cases = [(320, "light", True), (360, "dark", True), (390, "dark", False), (768, "light", False)]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.chromium, headless=True)
        builds = set()
        android_code = ANDROID_RELEASE["versionCode"]
        for width, theme, android in cases:
            options = {"viewport": {"width": width, "height": 760}, "color_scheme": theme,
                       "is_mobile": width < 700, "has_touch": True}
            if android:
                options["user_agent"] = ("Mozilla/5.0 (Linux; Android 13; Pixel; wv) AppleWebKit/537.36 "
                                         "(KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.179 Mobile Safari/537.36")
            context = browser.new_context(**options)
            errors = []
            page = context.new_page()
            page.on("pageerror", lambda error: errors.append(str(error)))
            builds.add(verify(page, args.origin, android_code if android else None))
            assert not errors, errors
            print(f"{width}px, {theme}, {'Android UA' if android else 'browser'}: passed")
            context.close()
        assert len(builds) == 1 and re.fullmatch(r"[a-f0-9]{64}", builds.pop())
        browser.close()
    if args.android_serial:
        verify_android(args.android_serial, args.origin)


if __name__ == "__main__":
    main()
