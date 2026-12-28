"""Synthetic mobile checks against the same built assets the server embeds."""
import os
from pathlib import Path
import shutil
import sys
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import expect, sync_playwright

base = Path(sys.argv[1]).resolve()
origin = 'https://fixture.test'
reply = ('Длинный ответ с переносами\n' + 'слово ' * 34 + '\n') * 3

def check(browser, workspace):
    with browser.new_context(viewport={'width': 320, 'height': 720}, is_mobile=True,
                             has_touch=True, service_workers='block') as context:
        page = context.new_page()
        page.set_default_timeout(20000)
        page.add_init_script("""window.gaps=0;
          function frame(){
            const root=document.querySelector('#root'),cover=document.querySelector('#startup-fallback');
            if(cover && !root.hasChildNodes() && document.querySelector('#session-check').hidden &&
               !cover.getClientRects().length)window.gaps++;
            if(!root?.hasChildNodes())requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);""")
        errors = []
        page.on('pageerror',lambda error: errors.append(str(error)))
        former = workspace == 'brew'
        viewer = dict(id='reader',name='Проверка',is_owner=True,role='manager',home_format='brew',
                      active_format=workspace,dual_access=True,region='kmv',staff_access=True,
                      expense_access=True,auth_method='email')
        report = dict(id='11111111-2222-4333-8444-555555555555',seq=7,workspace=workspace,
            status='in_progress',description='Проверка',author_name='Бывший сотрудник' if former else 'Автор',
            created_at=1798000000000,own_report=False,response=reply,version=2,attachments=[],feedback_files=[])
        pending, writes, icon_requests = [], [], []
        stage = 'entry'
        def icon(selector):
            image=page.locator(selector+' .launch-icon')
            image.wait_for()
            box=image.bounding_box()
            assert box['width']==box['height']==80 and image.get_attribute('alt')==''
            assert 'data:image/svg+xml;base64,' in image.evaluate('el=>getComputedStyle(el).content')
        def route(r):
            u=urlparse(r.request.url)
            if u.hostname!='fixture.test':return r.abort()
            if r.request.method!='GET':writes.append(u.path)
            if u.path=='/app-180.png':
                icon_requests.append(u.path)
                return r.abort('internetdisconnected')
            if (stage=='entry' and u.path.endswith(('.js','.css')) or stage=='state' and u.path=='/api/state'
                    or stage=='email' and '/assets/email-auth-' in u.path):
                pending.append(r)
                return
            if u.path=='/api/state':
                q=parse_qs(u.query)
                return r.fulfill(json=dict(day=q['day'][0],region=q['region'][0],viewer=viewer,members=[viewer],
                    topics=[],rooms=[],tasks=[],completions=[],materials=[],notes=[],home_notes=[],branches=[]))
            if u.path=='/api/support':return r.fulfill(json={'items':[report]})
            if u.path=='/api/support/messages':
                return r.fulfill(json={'items':[dict(seq=1,body=reply,own=False,side='author',created_at=1798000000000)]})
            if u.path=='/api/activity':
                return r.fulfill(json=dict(items=[],total=0,chat_unread=0,news_unread=0,
                    chat_regions=dict(domodedovo=0,kmv=0,shared=0),unread_letters=0,unread_security=0))
            if u.path.startswith('/api/'):return r.fulfill(json={'items':[],'unread':0})
            file=(base/('index.html' if u.path in ('/','/register') else u.path[1:])).resolve()
            if base in file.parents and file.is_file():return r.fulfill(path=file)
            return r.abort()
        context.route('**/*',route)
        page.goto(origin+'/#support',wait_until='commit')
        icon('#startup-fallback')
        assert page.locator('#session-check .launch-icon[alt=""]').count()==1
        stage='state'
        held,pending=pending,[]
        for r in held:route(r)
        icon('#root .desk-launch')
        expect(page.locator('#root .desk-launch [role=status]')).to_have_text('Открываем Okta-Desk…',timeout=20000)
        assert page.evaluate('window.gaps')==0
        stage='normal'
        for r in pending:route(r)
        pending.clear()
        page.locator('.desk-record').first.click()
        dialog=page.get_by_role('dialog')
        expect(dialog.get_by_text(report['author_name'],exact=True)).to_be_visible()
        history=dialog.locator('.desk-conversation ol')
        history.wait_for()
        field=dialog.get_by_label('Ответ сотруднику')
        draft=dialog.get_by_label('Сообщение по обращению')
        for control in (field,draft):
            expect(control).to_have_attribute('maxlength','2000')
            if control is draft:control.fill(reply)
            assert control.evaluate('el=>el.clientHeight>=el.scrollHeight')
            control.fill('Кратко')
            short=control.evaluate('el=>el.clientHeight')
            control.fill(reply)
            assert control.evaluate('el=>el.clientHeight')>short
        for width in (440,300):
            page.set_viewport_size({'width':width,'height':650})
            page.wait_for_function("""() => [...document.querySelectorAll('.report-reply,.desk-conversation ol')]
                .every(el=>el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1)""")
            expect(draft).to_have_value(reply)
        assert not [path for path in writes if path.startswith('/api/support')]
        viewer.update(is_owner=False,role='barista')
        report.update(own_report=True,author_name='Автор')
        page.reload(wait_until='commit')
        page.locator('.desk-record').first.click()
        expect(dialog.get_by_text('Автор',exact=True)).to_be_visible()
        expect(field).to_have_count(0)
        expect(dialog.locator('.desk-response .desk-verbatim')).to_have_text(reply)
        assert not errors,errors
        stage='email'
        page.goto(origin+'/register',wait_until='commit')
        expect(page.locator('#root .desk-launch .launch-name')).to_have_text('Okta-Desk',timeout=20000)
        icon('#root .desk-launch')
        assert not icon_requests
        expect(page.locator('#root .desk-launch [role=status]')).to_have_text('Открываем Okta-Desk…')
        assert page.evaluate('window.gaps')==0
        stage='normal'
        for r in pending:route(r)
        page.locator('.email-screen').wait_for()

with sync_playwright() as pw:
    for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),
                        (pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
        with engine.launch(executable_path=path) as browser:
            for workspace in ('brew','fest'):
                check(browser,workspace)
                print(engine.name,workspace,'passed',flush=True)
