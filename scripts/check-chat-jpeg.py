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
    page=browser.new_page(viewport={"width":344,"height":882})
    room=page.request.post(origin+'/api/direct',data={'person_id':'chat-alpha'},headers={'Origin':origin})
    assert room.ok
    page.goto(origin+'/#topics/'+room.json()['id']+'?view=direct')
    composer=page.locator('.composer textarea')
    expect(composer).to_be_visible()
    composer.evaluate('el => window.jpegComposer = el')
    composer.fill('Кадр для ответа')
    page.get_by_role('button',name='Отправить сообщение',exact=True).click()
    bubble=page.locator('.bubble').filter(has_text='Кадр для ответа').last
    expect(bubble).to_be_visible()
    bubble.get_by_role('button',name='Действия с сообщением',exact=True).click()
    page.get_by_role('button',name='Ответить',exact=True).click()
    expect(page.locator('.composer .ops-reply')).to_be_visible()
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
    for name in ['Подготовить JPEG-копию','Отмена','Отправить сообщение']:
        bounds=page.get_by_role('button',name=name,exact=True).bounding_box()
        assert bounds['height']>=44 and bounds['y']>=-1 and bounds['y']+bounds['height']<=883,bounds
    page.set_viewport_size({"width":320,"height":264})
    expect(page.locator('html')).to_have_attribute('data-compact-viewport','')
    for name in ['Подготовить JPEG-копию','Отмена']:
        control=page.get_by_role('button',name=name,exact=True)
        bounds=control.bounding_box()
        assert bounds['height']>=44, bounds
        assert bounds['y']>=-1 and bounds['y']+bounds['height']<=265,bounds
    expect(page.locator('.composer .form-error')).to_have_count(0)
    expect(page.locator('.composer .ops-reply')).to_be_visible()
    send_bounds=page.get_by_role('button',name='Отправить сообщение',exact=True).bounding_box()
    assert send_bounds['y']>=-1 and send_bounds['y']+send_bounds['height']<=265,send_bounds
    assert send_bounds['height']>=44,send_bounds
    assert composer.evaluate('el => el === window.jpegComposer')
    assert page.locator('.compose-line').evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    # Invalid selections report their own error and keep the original photograph.
    picker.set_input_files({'name':'replacement.exe','mimeType':'application/octet-stream','buffer':b'no'})
    expect(page.locator('.composer .form-error')).to_contain_text('Выберите фото')
    expect(page.locator('.chat-file-draft')).to_contain_text('synthetic-samsung.jpg')
    picker.set_input_files({'name':'empty.jpg','mimeType':'image/jpeg','buffer':b''})
    expect(page.locator('.composer .form-error')).to_contain_text('Размер файла')
    expect(page.locator('.chat-file-draft')).to_contain_text('synthetic-samsung.jpg')
    picker.evaluate('''input=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(15*1024*1024+1)],'oversized.jpg',{type:'image/jpeg'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));}''')
    expect(page.locator('.composer .form-error')).to_contain_text('Размер файла')
    expect(page.locator('.chat-file-draft')).to_contain_text('synthetic-samsung.jpg')
    expect(page.get_by_role('button',name='Подготовить JPEG-копию',exact=True)).to_have_count(0)
    send_bounds=page.get_by_role('button',name='Отправить сообщение',exact=True).bounding_box()
    assert send_bounds['y']>=-1 and send_bounds['y']+send_bounds['height']<=265,send_bounds
    with page.expect_response('**/api/chat-file-message?*') as retry:
        page.get_by_role('button',name='Отправить сообщение',exact=True).click()
    assert retry.value.status==415
    expect(page.locator('.composer .form-error')).to_have_count(0)
    page.get_by_role('button',name='Отмена',exact=True).click()
    expect(page.locator('.composer .form-error')).to_have_count(0)
    page.set_viewport_size({"width":344,"height":882})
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
    # A header without SOF reaches the structural rejection but cannot be decoded.
    # Its preparation error must be visible immediately, with every draft part intact.
    bubble=page.locator('.bubble').filter(has_text='Кадр для ответа').last
    bubble.get_by_role('button',name='Действия с сообщением',exact=True).click()
    page.get_by_role('button',name='Ответить',exact=True).click()
    truncated=(ROOT/'tests/fixtures/invoice-camera.mpo.jpg').read_bytes()[:16]
    picker.set_input_files({'name':'truncated.jpg','mimeType':'image/jpeg','buffer':truncated})
    composer.fill('Не терять подпись')
    with page.expect_response('**/api/chat-file-message?*') as rejected:
        page.get_by_role('button',name='Отправить сообщение',exact=True).click()
    assert rejected.value.status==415
    expect(page.locator('.composer .form-error')).to_have_count(0)
    page.get_by_role('button',name='Подготовить JPEG-копию',exact=True).click()
    expect(page.locator('.composer .form-error')).to_contain_text('Не удалось прочитать размеры JPEG')
    expect(page.get_by_role('button',name='Подготовить JPEG-копию',exact=True)).to_have_count(0)
    expect(composer).to_have_value('Не терять подпись')
    expect(page.locator('.composer .ops-reply')).to_be_visible()
    expect(page.locator('.chat-file-draft')).to_contain_text('truncated.jpg')
    page.get_by_role('button',name='Убрать файл',exact=True).click()
    expect(page.locator('.composer .form-error')).to_have_count(0)
    expect(composer).to_have_value('Не терять подпись')
    page.set_viewport_size({"width":390,"height":390})
    composer.fill('Три строки\nБез вложения\nШирокий ввод')
    composer.focus()
    field=composer.bounding_box()
    capsule=page.locator('.compose-line').bounding_box()
    assert field['width']>=capsule['width']-40,(field,capsule)
    assert composer.evaluate('el => el === window.jpegComposer && document.activeElement === el')
    for control in page.locator('.compose-line button').all():
        box=control.bounding_box()
        assert box['height']>=44 and box['y']>=field['y']+field['height']-1 and box['y']+box['height']<=391,box
    expect(page.locator('.composer .ops-reply')).to_be_visible()
    page.close()

if __name__=='__main__':
    with shared['staff_preview'](chat_colleagues=True) as origin,sync_playwright() as pw:
        for name in ('chromium','webkit'):
            kind=getattr(pw,name)
            browser=kind.launch(**({'executable_path':os.getenv('CHROMIUM_PATH') or shutil.which('chromium')} if name=='chromium' else {}))
            check(browser,origin)
            browser.close()
            print(name+': synthetic JPEG recovery, direct reply, compact controls and immediate decode error passed',flush=True)
