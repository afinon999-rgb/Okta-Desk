"""Offline source-CSS/native-dialog fixture for the message profile's two actions."""
from pathlib import Path
import argparse
import os
import shutil
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]

def verify(browser):
    styles="\n".join((ROOT/f"src/client/{name}.css").read_text() for name in ["style","workspace","interactions"])
    with browser.new_context(viewport={"width":320,"height":720},is_mobile=True,has_touch=True) as context:
        context.route("**/*",lambda route:route.abort())
        page=context.new_page()
        for font in [16,28]:
            page.set_content('<meta name="viewport" content="width=device-width,initial-scale=1"><style>'+styles+'</style><button id="outside">Снаружи</button><dialog class="dialog staff-contact-dialog"><div class="dialog-head"><h2>Проверочный профиль сотрудника</h2><button class="text-button" id="close">Закрыть</button></div><div class="detail-stack staff-contact-profile"><span class="avatar staff-contact-avatar">ПП</span><p>'+('Проверочный отдел. '*20)+'</p><div class="staff-contact-chat-actions"><button class="button primary" id="write">Написать лично</button><a class="button secondary" id="call" href="tel:+79990000000">Позвонить · +79990000000</a></div></div></dialog>')
            page.evaluate("font=>{document.documentElement.style.fontSize=font+'px';const dialog=document.querySelector('dialog');document.getElementById('close').onclick=()=>dialog.close();dialog.addEventListener('cancel',e=>{e.preventDefault();dialog.close();});dialog.showModal();}",font)
            actions=page.locator('.staff-contact-chat-actions')
            page.locator('#write').scroll_into_view_if_needed()
            assert actions.evaluate("""el=>{const [a,b]=el.children,x=a.getBoundingClientRect(),y=b.getBoundingClientRect(),r=el.getBoundingClientRect();return Math.abs(x.width-r.width)<1&&Math.abs(y.width-r.width)<1&&x.height>=44&&y.height>=44&&Math.abs(y.top-x.bottom-8)<1&&el.scrollWidth<=el.clientWidth;}"""),(font,actions.bounding_box())
            assert page.locator('#write').evaluate("el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el;}")
            assert page.locator('#call').get_attribute('href')=='tel:+79990000000'
            page.locator('#write').focus()
            visited=set()
            for key in ['Tab']*7+['Shift+Tab']*7:
                page.keyboard.press(key)
                active=page.evaluate("({id:document.activeElement.id,inside:document.querySelector('dialog').contains(document.activeElement),chrome:document.activeElement===document.body})")
                # Native modal dialogs can report BODY while browser chrome owns focus.
                assert active['inside'] or active['chrome'],active
                visited.add(active['id'])
            assert {'close','write','call'}<=visited,visited
            page.locator('#outside').evaluate('el=>el.focus()')
            assert page.evaluate("document.activeElement.id!=='outside'")
            page.keyboard.press('Escape')
            assert not page.locator('dialog').evaluate('el=>el.open')
    print('STAFF_CONTACT_ACTIONS_320_175_NATIVE_TAB_ESCAPE_SCROLL_OK',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--engine',choices=['chromium','webkit'],default='chromium');args=parser.parse_args()
    with sync_playwright() as p:
        options={'executable_path':os.getenv('CHROMIUM_PATH') or shutil.which('chromium')} if args.engine=='chromium' else {}
        browser=getattr(p,args.engine).launch(**options)
        try:verify(browser)
        finally:browser.close()
