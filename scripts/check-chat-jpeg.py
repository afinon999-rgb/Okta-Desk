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
    expect(page.get_by_role('button',name='Отправить сообщение',exact=True)).to_be_enabled()
    expect(page.get_by_role('button',name='Подготовить JPEG-копию',exact=True)).to_have_count(0)
    expect(page.locator('.chat-file-draft')).to_contain_text('synthetic-samsung (копия).jpg')
    expect(composer).to_have_value('Синтетический кадр с текстом')
    for size in [{"width":344,"height":882},{"width":320,"height":264}]:
        page.set_viewport_size(size)
        for name in ['Убрать файл','Отправить сообщение']:
            bounds=page.get_by_role('button',name=name,exact=True).bounding_box()
            assert bounds['height']>=44 and bounds['y']>=-1 and bounds['y']+bounds['height']<=size['height']+1,bounds
        expect(page.locator('.composer .form-error')).to_have_count(0)
        expect(page.locator('.composer .ops-reply')).to_be_visible()
        assert composer.evaluate('el => el === window.jpegComposer')
        assert page.locator('.compose-line').evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    page.set_viewport_size({"width":344,"height":882})
    attempts=[]
    def recorded(request):
        if '/api/chat-file-message?' in request.url: attempts.append(request)
    page.on('request',recorded)
    with page.expect_response('**/api/chat-file-message?*') as sent:
        page.get_by_role('button',name='Отправить сообщение',exact=True).click()
    assert sent.value.status==200, sent.value.text()
    assert len(attempts)==1
    page.remove_listener('request',recorded)
    expect(composer).to_have_value('')
    expect(page.locator('.chat-media-download').last).to_be_visible()
    prepared=page.request.get(origin+page.locator('.chat-media-download').last.get_attribute('href')).body()
    assert prepared!=source and prepared[:2]==bytes.fromhex('ffd8') and prepared[-2:]==bytes.fromhex('ffd9')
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
    # Invalid selections stay visible and removable, never becoming a sendable
    # raw photo; neither the caption nor the existing composer is replaced.
    composer.fill('Не терять подпись')
    attempts=[]
    page.on('request',recorded)
    for selection,message in [
        ({'name':'replacement.exe','mimeType':'application/octet-stream','buffer':b'no'},'Выберите фото'),
        ({'name':'empty.jpg','mimeType':'image/jpeg','buffer':b''},'непустой файл'),
        ({'name':'oversized.jpg','mimeType':'image/jpeg','buffer':b'\xff\xd8'+b'\0'*(21*1024*1024)},'20 МБ'),
    ]:
        picker.set_input_files(selection)
        expect(page.locator('.composer .form-error')).to_contain_text(message)
        expect(page.locator('.chat-file-draft')).to_contain_text(selection['name'])
        expect(page.get_by_role('button',name='Отправить сообщение',exact=True)).to_be_disabled()
        expect(composer).to_have_value('Не терять подпись')
        assert composer.evaluate('el => el === window.jpegComposer')
        page.get_by_role('button',name='Убрать файл',exact=True).click()
        expect(page.locator('.composer .form-error')).to_have_count(0)
        expect(composer).to_have_value('Не терять подпись')
    assert not attempts
    page.remove_listener('request',recorded)
    # A header without SOF fails local structural preparation and cannot decode.
    # Its preparation error must be visible immediately, with every draft part intact.
    bubble=page.locator('.bubble').filter(has_text='Кадр для ответа').last
    bubble.get_by_role('button',name='Действия с сообщением',exact=True).click()
    page.get_by_role('button',name='Ответить',exact=True).click()
    truncated=(ROOT/'tests/fixtures/invoice-camera.mpo.jpg').read_bytes()[:16]
    picker.set_input_files({'name':'truncated.jpg','mimeType':'image/jpeg','buffer':truncated})
    composer.fill('Не терять подпись')
    # Preparation fails locally before any POST; the selected original, caption
    # and reply remain visible, and the sender cannot submit raw rejected bytes.
    expect(page.locator('.composer .form-error')).to_contain_text('Не удалось прочитать размеры JPEG')
    expect(page.get_by_role('button',name='Подготовить JPEG-копию',exact=True)).to_have_count(0)
    expect(page.get_by_role('button',name='Отправить сообщение',exact=True)).to_be_disabled()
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
