"""Synthetic JPEG recovery through the real composer and isolated server."""
import base64
import os
from pathlib import Path
import runpy
import shutil
from playwright.sync_api import sync_playwright, expect
ROOT=Path(__file__).resolve().parents[1]
shared=runpy.run_path(str(ROOT/'scripts/check-workspace-ui.py'))

def check(browser,origin):
    page=browser.new_page(viewport={"width":390,"height":844})
    page.goto(origin+'/#topics/handover?region=kmv')
    composer=page.locator('.composer textarea')
    expect(composer).to_be_visible()
    photo=base64.b64decode(page.evaluate('''() => {const c=document.createElement('canvas');c.width=48;c.height=32;const x=c.getContext('2d');x.fillStyle='red';x.fillRect(0,0,48,32);return c.toDataURL('image/jpeg').split(',')[1]}'''))
    source=photo+b'MotionPhoto_Data'+b'\0'*2100000
    picker=page.get_by_label('Файл для чата',exact=True)
    picker.set_input_files({"name":"synthetic-samsung.jpg","mimeType":"image/jpeg","buffer":source})
    composer.fill('Синтетический кадр с текстом')
    with page.expect_response('**/api/chat-file-message?*') as response:
        page.get_by_role('button',name='Отправить сообщение',exact=True).click()
    assert response.value.status==415
    expect(page.get_by_role('button',name='Подготовить JPEG-копию',exact=True)).to_be_visible()
    expect(composer).to_have_value('Синтетический кадр с текстом')
    page.set_viewport_size({"width":320,"height":264})
    for name in ['Подготовить JPEG-копию','Отмена']:
        control=page.get_by_role('button',name=name,exact=True)
        control.scroll_into_view_if_needed()
        bounds=control.bounding_box()
        assert bounds['height']>=44, bounds
        assert bounds['y']>=-1 and bounds['y']+bounds['height']<=265,bounds
    expect(page.locator('.composer .form-error')).to_have_count(0)
    page.get_by_role('button',name='Отмена',exact=True).click()
    page.set_viewport_size({"width":390,"height":844})
    expect(page.get_by_role('button',name='Подготовить JPEG-копию',exact=True)).to_have_count(0)
    expect(composer).to_have_value('Синтетический кадр с текстом')
    with page.expect_response('**/api/chat-file-message?*'):
        page.get_by_role('button',name='Отправить сообщение',exact=True).click()
    page.get_by_role('button',name='Подготовить JPEG-копию',exact=True).click()
    expect(page.get_by_text('JPEG-копия готова. Нажмите «Отправить сообщение».',exact=True)).to_be_visible()
    expect(composer).to_have_value('Синтетический кадр с текстом')
    with page.expect_response('**/api/chat-file-message?*') as sent:
        page.get_by_role('button',name='Отправить сообщение',exact=True).click()
    assert sent.value.status==200, sent.value.text()
    expect(composer).to_have_value('')
    expect(page.locator('.chat-media-download').last).to_be_visible()
    # Ordinary JPEG remains the exact original multipart payload, without recovery.
    picker.set_input_files({"name":"ordinary.jpg","mimeType":"image/jpeg","buffer":photo})
    previous_count=page.locator('.chat-media-download').count()
    with page.expect_response('**/api/chat-file-message?*') as ordinary:
        page.get_by_role('button',name='Отправить сообщение',exact=True).click()
    assert ordinary.value.status==200
    expect(composer).to_have_value('')
    expect(page.locator('.chat-media-download')).to_have_count(previous_count+1)
    link=page.locator('.chat-media-download').last
    expect(link).to_be_visible()
    assert page.request.get(origin+link.get_attribute('href')).body()==photo
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    page.close()

if __name__=='__main__':
    with shared['staff_preview']() as origin,sync_playwright() as pw:
        for name in ('chromium','webkit'):
            kind=getattr(pw,name)
            browser=kind.launch(**({'executable_path':os.getenv('CHROMIUM_PATH') or shutil.which('chromium')} if name=='chromium' else {}))
            check(browser,origin)
            browser.close()
            print(name+': synthetic 2.1 MB rejection, cancel, conversion, upload and original JPEG passed',flush=True)
