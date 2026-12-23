"""Check source CSS against dense controls, modal notices and large-text toolbars offline."""
from pathlib import Path
import os
import shutil

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
STYLES = ["style", "choice-field", "controls", "board", "workspace", "dual-screen",
          "conversation", "staff-desk", "poker", "expenses"]


def reduced_transitions(browser):
    styles = "\n".join((ROOT / f"src/client/{name}.css").read_text() for name in ["style", "interactions"])
    probe = ".reduced-transition-probe,.reduced-transition-probe::before,.reduced-transition-probe::after{transition:opacity 130ms linear}.reduced-transition-probe::before,.reduced-transition-probe::after{content:''}"
    with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
        context.route("**/*", lambda route: route.abort())
        page = context.new_page()
        page.set_content('<html class="reduced-transition-probe"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+styles+probe+'</style></head><body class="reduced-transition-probe"><main class="reduced-transition-probe"><section class="reduced-transition-probe"><button class="button reduced-transition-probe" id="motion-button">Сохранить</button></section></main></body></html>')
        inspect = """() => {
          const rows=[];
          for(let node=document.getElementById('motion-button');node;node=node.parentElement){
            for(const pseudo of [null,'::before','::after']){
              const style=getComputedStyle(node,pseudo);
              rows.push({tag:node.tagName,pseudo,property:style.transitionProperty,duration:style.transitionDuration});
            }
          }
          return rows;
        }"""
        page.emulate_media(reduced_motion="no-preference")
        normal = page.evaluate(inspect)
        assert len(normal) == 15 and {row["tag"] for row in normal} == {"BUTTON", "SECTION", "MAIN", "BODY", "HTML"}
        assert all(row["property"] == "opacity" and row["duration"] == "0.13s" for row in normal if row["tag"] != "BUTTON"), normal
        page.emulate_media(reduced_motion="reduce")
        reduced = page.evaluate(inspect)
        assert all(row["property"] == "none" and row["duration"] == "0s" for row in reduced), reduced
        page.emulate_media(reduced_motion="no-preference")
        assert page.evaluate(inspect) == normal
    print("REDUCED_TRANSITIONS_BUTTON_ANCESTORS_HTML_PSEUDO_OK", flush=True)


def verify(browser):
    styles = "\n".join((ROOT / f"src/client/{name}.css").read_text() for name in STYLES)
    interactions = (ROOT / "src/client/interactions.css").read_text()
    markup = '''<main class="main-content">
      <div class="sticker-choices custom-sticker-choices"><div class="custom-sticker-item">
        <button id="send-sticker"><img alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='144'%3E%3C/svg%3E"><span>Стикер</span></button>
        <button class="icon-button custom-sticker-remove" id="remove-sticker">×</button></div></div>
      <div class="bubble-meta"><button class="icon-button bubble-more" id="message-tools">…</button></div>
      <div class="week-days"><button class="icon-button" id="calendar-day">7</button></div>
      <div class="pk-room"><div class="pk-room-menu"><button class="icon-button" id="game-info">i</button></div></div>
      <ol class="topic-order-list"><li draggable="true"><span>Тема</span><button class="icon-button" id="drag-action">↑</button></li></ol>
      <div class="desk-work"><div class="desk-list-tools"><div class="filters" data-swipe-tabs>
        <button aria-pressed="true" class="selected">Все</button><button aria-pressed="false">Новые</button>
        <button aria-pressed="false">В работе</button><button aria-pressed="false">Решено</button>
        <button aria-pressed="false">Ждут подтверждения</button></div><button class="icon-button" id="refresh">↻</button></div></div>
      <div class="button-row"><button class="button primary" id="primary">Сохранить</button>
        <button class="button danger" id="danger">Удалить</button><button class="button danger-bg" id="danger-bg">Удалить</button></div>
      <button class="text-button" id="free-action">Свободное действие</button><button class="archive-back" id="back">Назад</button>
      <div class="material-detail"><article class="document"><div class="document-intro"><div class="doc-meta">Версия 2<div style="display:grid"><span aria-hidden="true" style="grid-area:1/1;visibility:hidden">Материал сохранён</span><span id="material-status" role="status" style="grid-area:1/1"></span></div></div></div><div class="document-body"><section><h2>Содержание</h2>Текст</section><button class="text-button danger" id="material-remove">Удалить материал</button></div></article>
      <div id="nested"><div class="scrim"><section class="dialog" role="dialog"><div class="dialog-head"><h2>Удалить материал?</h2><button class="icon-button">×</button></div>
        <p>Проверочный материал</p><p class="form-error" role="alert">Сохранённая ошибка</p><div class="button-row"><button class="button secondary" id="cancel">Отмена</button><button class="button danger" id="delete">Удалить</button></div></section></div></div></div>
    </main><div class="toast" data-kind="status"><span>Материал сохранён</span><button id="hide-toast">×</button></div>
    <footer class="expense-composer-foot"><button class="text-button" id="expense-more">Подробно</button></footer><nav class="desktop-nav"><button class="nav-link">Чат</button></nav><i class="spin"></i>'''
    with browser.new_context(viewport={"width": 393, "height": 793}, is_mobile=True, has_touch=True) as context:
        context.route("**/*", lambda route: route.abort())
        page = context.new_page()
        page.set_content('<meta name="viewport" content="width=device-width,initial-scale=1"><style>'+styles+'</style>'+markup)
        page.evaluate("window.__nested=document.querySelector('#nested');window.__nested.remove()")
        dense = ["remove-sticker", "message-tools", "calendar-day", "game-info", "drag-action"]
        dimensions = lambda: page.evaluate("ids=>ids.map(id=>{const r=document.getElementById(id).getBoundingClientRect();return [r.width,r.height];})", dense)
        before = dimensions()
        page.add_style_tag(content=interactions)
        assert dimensions() == before, (before, dimensions())
        assert page.locator("#remove-sticker").evaluate("el=>el.getBoundingClientRect().width") == 30
        page.locator("#send-sticker").scroll_into_view_if_needed()
        assert page.locator("#send-sticker").evaluate("el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el;}")
        page.evaluate("window.__notice=document.querySelector('.toast');window.__notice.remove()")
        remove = page.locator("#material-remove")
        remove.scroll_into_view_if_needed()
        original_box = remove.bounding_box()
        page.locator("#material-status").evaluate("el=>el.textContent='Материал сохранён'")
        assert page.locator("#material-status").inner_text() == "Материал сохранён"
        assert remove.bounding_box() == original_box
        assert page.locator(".toast").count() == 0
        assert remove.evaluate("el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el;}")
        page.evaluate("document.body.append(window.__notice);document.querySelector('.material-detail').append(window.__nested)")
        # The nested scrim is intentionally not an App dialog state variable.
        assert page.locator(".toast").evaluate("el=>getComputedStyle(el).display") == "none"
        for selector in ["#cancel", "#delete"]:
            assert page.locator(selector).evaluate("el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el;}")
        assert page.locator(".dialog").evaluate("el=>Math.abs(el.getBoundingClientRect().bottom-innerHeight)<1")
        for kind in ["status", "task", "error"]:
            page.locator(".toast").evaluate("(el,kind)=>el.dataset.kind=kind", kind)
            assert page.locator(".toast").evaluate("el=>getComputedStyle(el).display") == "none"
        assert page.locator(".dialog .form-error").is_visible()
        page.locator(".scrim").evaluate("el=>el.classList.remove('scrim')")
        assert page.locator(".toast").evaluate("el=>getComputedStyle(el).display") == "none"
        page.locator("#nested").evaluate("el=>el.remove()")
        assert page.locator(".toast").is_visible()
        page.evaluate("document.body.insertAdjacentHTML('beforeend','<dialog open id=temporary-dialog>Выбор</dialog>')")
        assert page.locator(".toast").evaluate("el=>getComputedStyle(el).display") == "none"
        page.locator("#temporary-dialog").evaluate("el=>el.remove()")
        assert page.locator(".toast").is_visible()
        assert page.locator("#hide-toast").evaluate("el=>{const r=el.getBoundingClientRect();return r.width>=44&&r.height>=44;}")
        page.locator(".toast").evaluate("el=>el.remove()")
        # Color is never interpolated against a simultaneously changing surface.
        for selector in ["#primary", "#danger", "#danger-bg"]:
            button = page.locator(selector)
            button.scroll_into_view_if_needed()
            color = button.evaluate("el=>getComputedStyle(el).color")
            button.hover()
            box = button.bounding_box()
            page.mouse.move(box["x"]+box["width"]/2, box["y"]+box["height"]/2)
            page.mouse.down()
            assert button.evaluate("el=>getComputedStyle(el).color") == color
            assert button.evaluate("el=>!getComputedStyle(el).transitionProperty.split(',').map(p=>p.trim()).includes('color')")
            page.mouse.up()
            assert button.evaluate("el=>getComputedStyle(el).color") == color
        page.evaluate("""()=>{const buttons=document.querySelectorAll('.filters button');buttons[0].classList.remove('selected');buttons[0].setAttribute('aria-pressed','false');buttons[1].classList.add('selected');buttons[1].setAttribute('aria-pressed','true');}""")
        assert page.locator(".filters button").evaluate_all("els=>els.every(el=>getComputedStyle(el).transitionDuration==='0s')")
        assert page.locator(".filters button").evaluate_all("els=>els.filter(el=>getComputedStyle(el).backgroundColor===getComputedStyle(els[1]).backgroundColor).length") == 1
        for width, font in [(393, 16), (320, 28), (761, 16), (1060, 16)]:
            page.set_viewport_size({"width": width, "height": 900})
            page.evaluate("font=>document.documentElement.style.fontSize=font+'px'", font)
            assert page.locator(".desk-list-tools").evaluate("""el=>{const box=el.getBoundingClientRect(),refresh=el.querySelector('#refresh').getBoundingClientRect(),filters=el.firstElementChild.getBoundingClientRect();return getComputedStyle(el).display==='grid'&&Math.abs(refresh.width-44)<1&&refresh.right<=box.right+1&&Math.abs(refresh.top-filters.top)<1&&el.scrollWidth<=el.clientWidth;}"""), (width, font)
            page.locator("#material-status").evaluate("el=>el.textContent=''")
            settled = remove.bounding_box()
            page.locator("#material-status").evaluate("el=>el.textContent='Материал сохранён'")
            assert remove.bounding_box() == settled, (width, font)
            if width >= 761:
                assert page.locator(".desktop-nav .nav-link").evaluate("el=>el.getBoundingClientRect().width>=44")
        assert page.locator("#back").evaluate("el=>el.getBoundingClientRect().height>=44")
        assert page.locator("#expense-more").evaluate("el=>el.getBoundingClientRect().height>=44")
        page.emulate_media(reduced_motion="reduce")
        assert page.locator(".spin").evaluate("el=>getComputedStyle(el).animationName") == "none"
    print("INTERACTION_CONTROLS_DENSE_MODAL_CONTRAST_LARGE_TEXT_OK", flush=True)
    reduced_transitions(browser)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=["chromium", "webkit"], default="chromium")
    parser.add_argument("--reduced-transitions", action="store_true")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        options = {"executable_path": os.getenv("CHROMIUM_PATH") or shutil.which("chromium")} if args.engine == "chromium" else {}
        browser = getattr(playwright, args.engine).launch(**options)
        try:
            if args.reduced_transitions:
                reduced_transitions(browser)
            else:
                verify(browser)
        finally:
            browser.close()
