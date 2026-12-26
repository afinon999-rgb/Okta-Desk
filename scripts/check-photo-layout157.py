"""Local real-client regression; uses an existing build and never builds or publishes."""
import argparse,base64,mimetypes,os,re,runpy,shutil,uuid
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
shared=runpy.run_path(str(ROOT/'scripts/check-workspace-ui.py'))
expect.set_options(timeout=20000)
KEYBOARD=runpy.run_path(str(ROOT/'scripts/check-keyboard-ui.py'))['KEYBOARD']
def check(browser,origin,client,engine,width,output=None):
 context=browser.new_context(viewport={'width':width,'height':568 if width==320 else 800},has_touch=True,is_mobile=True,locale='ru-RU',service_workers='block')
 page=context.new_page();page.set_default_timeout(12000);errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 def route(request):
  url=urlsplit(request.request.url)
  if request.request.url.startswith('blob:'+origin+'/'):return request.continue_()
  if not request.request.url.startswith(origin+'/'):return request.abort()
  if url.path.startswith('/api/'):return request.continue_()
  target=client/('index.html' if url.path=='/' else url.path.lstrip('/'))
  if target.is_file():return request.fulfill(body=target.read_bytes(),content_type=mimetypes.guess_type(str(target))[0] or 'application/octet-stream')
  return request.abort()
 page.route('**/*',route)
 room=page.request.post(origin+'/api/direct',headers={'Origin':origin},data={'person_id':'chat-alpha'});assert room.ok
 page.goto(origin+'/#topics/'+room.json()['id']+'?view=direct');compose=page.locator('.composer textarea');expect(compose).to_be_visible();send=page.get_by_role('button',name='Отправить сообщение',exact=True)
 compose.fill('Ответ к коллекции');send.tap();message=page.locator('.message').filter(has_text='Ответ к коллекции').last;expect(message).to_be_visible();message.get_by_role('button',name='Действия с сообщением',exact=True).tap();page.get_by_role('button',name='Ответить',exact=True).tap();expect(page.locator('.composer .ops-reply')).to_be_visible()
 jpeg=base64.b64decode(page.evaluate("""()=>{const c=document.createElement('canvas');c.width=160;c.height=200;const x=c.getContext('2d');x.fillStyle='#45789a';x.fillRect(0,0,160,200);return c.toDataURL('image/jpeg').split(',')[1]}"""));picker=page.get_by_label('Файл для чата',exact=True)
 def upload(data):
  picker.set_input_files([{'name':str(i)+'.jpg','mimeType':'image/jpeg','buffer':data} for i in range(10)]);compose.fill('Открытие утром')
  try:expect(send).to_be_enabled(timeout=90000 if len(data)>1024*1024 else 20000)
  except Exception:
   print(engine,'photo preparation state',page.locator('.composer-context').inner_text(),flush=True)
   raise
  expect(page.locator('.chat-album-draft img')).to_have_count(10)
 def geometry(label):
  print(engine,label,'checking',flush=True)
  compose.tap();expect(compose).to_be_focused();page.evaluate(KEYBOARD,[0,294]);expect(page.locator('html')).to_have_attribute('data-compact-viewport','');page.wait_for_timeout(200)
  for item in [compose,send]:
   box=item.bounding_box();assert box['y']>=-1 and box['y']+box['height']<=295,(engine,label,box)
   assert item.evaluate('e=>{const b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));}'),(engine,label,'hit')
  assert send.bounding_box()['height']>=44 and send.bounding_box()['width']>=44
  assert compose.input_value() and compose.evaluate('e=>e===document.activeElement'),(engine,label,page.evaluate('document.activeElement.outerHTML'),compose.input_value())
  assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
  if output:page.screenshot(path=str(output/(engine+'-'+label+'.png')),clip={'x':0,'y':0,'width':width,'height':294})
  page.evaluate('document.activeElement.blur()');page.evaluate(KEYBOARD,[None,None]);page.wait_for_timeout(120)
 upload(jpeg)
 # A two-line caption fits the existing compact row, before and after focus.
 original_size=page.viewport_size
 page.set_viewport_size({'width':320,'height':294})
 expect(page.locator('html')).to_have_attribute('data-compact-viewport','')
 for caption in ['После перерыва','После\nперерыва']:
  compose.fill(caption);compose.blur()
  before=compose.bounding_box()
  assert compose.evaluate('e=>e.scrollHeight<=e.clientHeight+1 && e.scrollTop===0')
  compose.focus();page.keyboard.press('End')
  assert compose.bounding_box()==before and compose.input_value()==caption
  assert compose.evaluate('e=>e.scrollTop===0')
 page.set_viewport_size(original_size)
 compose.fill('Открытие утром')
 for zoom in [100,165]:
  page.evaluate('(z)=>document.documentElement.style.fontSize=z+"%"',zoom);geometry('ten-reply-'+str(zoom))
  picker.set_input_files({'name':'eleven.jpg','mimeType':'image/jpeg','buffer':jpeg});expect(page.locator('.composer .form-error')).to_contain_text('до 10');compose.fill('Многострочная подпись к фотографиям с открытия смены. '*4);geometry('eleven-error-long-'+str(zoom))
 page.evaluate('document.documentElement.style.fontSize="100%"')
 # The centre of a thumbnail opens it and cannot hit the independent remove target.
 for viewport in [{'width':width,'height':568},{'width':width,'height':294}]:
  page.set_viewport_size(viewport);thumb=page.locator('.chat-album-draft .photo-preview').first;thumb.scroll_into_view_if_needed();box=thumb.bounding_box();page.touchscreen.tap(box['x']+box['width']/2,box['y']+box['height']/2);expect(page.locator('.photo-viewer-host[open]')).to_be_visible();expect(page.locator('.chat-album-draft img')).to_have_count(10);page.keyboard.press('Escape');expect(page.locator('.photo-viewer-host')).to_have_count(0)
  cross=page.get_by_role('button',name='Убрать фото 1',exact=True);a=thumb.bounding_box();b=cross.bounding_box();assert a['x']+a['width']<=b['x']+1,(a,b);assert b['height']>=44 and b['width']>=44
 page.set_viewport_size({'width':width,'height':568})
 for remaining in range(10,1,-1):
  page.get_by_role('button',name='Убрать фото 1',exact=True).tap();expect(page.locator('.chat-album-draft img')).to_have_count(remaining-1 if remaining>2 else 0);expect(send).to_be_enabled()
 page.get_by_role('button',name='Убрать файл',exact=True).tap()
 heavy=base64.b64decode(page.evaluate("""()=>{const c=document.createElement('canvas');c.width=2048;c.height=1536;const x=c.getContext('2d'),image=x.createImageData(c.width,c.height),bits=new Uint32Array(image.data.buffer);let state=157;for(let i=0;i<bits.length;i++){state=(Math.imul(state,1664525)+1013904223)|0;bits[i]=0xff000000|(state>>>8);}x.putImageData(image,0,0);return c.toDataURL('image/jpeg',.94).split(',')[1]}"""))
 assert 15*1024*1024<len(heavy)*10<200*1024*1024
 upload(heavy);expect(page.get_by_text('Размер уменьшен:',exact=False)).to_be_visible();geometry('ten-large-reduced')
 # Profile photo action remains below the wrapped name/role/email.
 page.goto(origin+'/#support');menu=page.get_by_role('button',name=re.compile('^Профиль ·')).first;expect(menu).to_be_visible();menu.tap();dialog=page.get_by_role('dialog',name='Профиль',exact=True);dialog.get_by_role('button',name=re.compile('^(Добавить|Изменить) фотографию$')).tap();form=dialog.locator('form[aria-label="Фотография профиля"]');form.get_by_label('Выбрать фотографию профиля',exact=True).set_input_files({'name':'profile.jpg','mimeType':'image/jpeg','buffer':jpeg});form.get_by_role('button',name='Сохранить фотографию',exact=True).tap();identity=dialog.locator('.profile-line');expect(identity.locator('.photo-preview')).to_be_visible()
 for zoom in [100,165]:
  page.evaluate('(z)=>document.documentElement.style.fontSize=z+"%"',zoom);action=identity.locator('.photo-preview');action.scroll_into_view_if_needed();box=action.bounding_box();assert box['height']>=44;assert identity.evaluate("e=>{const a=e.querySelector('.photo-preview').getBoundingClientRect();return [...e.querySelectorAll('strong,small')].every(t=>t.getBoundingClientRect().bottom<=a.top+1)&&e.scrollWidth<=e.clientWidth+1;}")
 if output:page.screenshot(path=str(output/(engine+'-profile-wrap.png')))
 action.tap();expect(page.locator('.photo-viewer-host[open]')).to_be_visible();page.keyboard.press('Escape');expect(dialog).to_be_visible();assert action.evaluate('e=>e===document.activeElement');assert not errors,errors
 context.close();print(engine,width,'real composer keyboard294, reply/error/165%, ten heavy photos, thumbnail centre and profile wrap PASS',flush=True)
def main():
 parser=argparse.ArgumentParser();parser.add_argument('--client',type=Path,default=ROOT/'dist/client');parser.add_argument('--output',type=Path);args=parser.parse_args();client=args.client.resolve();
 if args.output:args.output.mkdir(parents=True,exist_ok=True)
 assert (client/'index.html').is_file()
 with shared['staff_preview'](chat_colleagues=True) as origin,sync_playwright() as pw:
  for engine,width in [('chromium',360),('webkit',320)]:
   browser=getattr(pw,engine).launch(**({'executable_path':os.getenv('CHROMIUM_PATH') or shutil.which('chromium')} if engine=='chromium' else {}))
   try:check(browser,origin,client,engine,width,args.output)
   finally:browser.close()
if __name__=='__main__':main()
