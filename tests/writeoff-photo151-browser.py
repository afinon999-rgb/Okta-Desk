import sys,json,os,shutil,struct,zlib
def png(width,height):
 def chunk(kind,data):return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)&0xffffffff)
 return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',width,height,8,2,0,0,0))+chunk(b'IDAT',zlib.compress((b'\x00'+b'\x22\x66\xaa'*width)*height))+chunk(b'IEND',b'')
from playwright.sync_api import sync_playwright
fixture=json.load(sys.stdin)
with sync_playwright() as pw:
 for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),(pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
  browser=engine.launch(executable_path=path)
  for owner in [False,True]:
   page=browser.new_page(viewport={'width':320,'height':700});page.set_default_timeout(5000);errors=[];page.on('pageerror',lambda error:errors.append(str(error)));requests=[];fail=[False]
   def route(r):
    if '/api/' in r.request.url:
     requests.append(r.request.url)
     if fail[0]:
      fail[0]=False;r.fulfill(status=503,body='',headers={'Cache-Control':'no-store'});return
     r.fulfill(body=png(*( (120,240) if 'portrait' in r.request.url else (300,120))),content_type='image/png',headers={'Cache-Control':'no-store'})
    elif r.request.resource_type=='document':r.fulfill(body='<style>'+fixture['css']+'</style><div id="root"></div><script>'+fixture['js']+'</script>',content_type='text/html')
    else:r.abort()
   page.route('**/*',route);page.goto('https://fixture.test/'+('?owner' if owner else '')+'#writeoffs/one')
   page.locator('#open').wait_for();assert not requests
   page.locator('#open').scroll_into_view_if_needed();initial=page.evaluate('scrollY');original_url=page.url
   for mode in ['close','escape','back','landscape']:
    if mode=='landscape':page.locator('#kind').click()
    count=len(requests);page.locator('#open').click();dialog=page.get_by_role('dialog',name='Фото списания',exact=True);img=dialog.locator('img');img.wait_for();assert img.evaluate('(i)=>i.decode().then(()=>i.naturalWidth>0)')
    assert count<=len(requests)<=count+1,(mode,count,len(requests))
    assert len(requests)>=1
    assert ('/api/attachment?' if owner else '/api/media-preview?') in requests[-1]
    assert dialog.get_by_role('link',name='Скачать фото').count()==int(owner)
    assert img.evaluate('(i)=>getComputedStyle(i).objectFit')=='contain'
    assert page.evaluate("matchMedia('(pointer: fine)').matches"),engine.name
    restrictions=img.evaluate("i=>{const event=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});const dispatched=i.dispatchEvent(event);return {draggable:i.draggable,prevented:event.defaultPrevented,dispatched};}")
    assert restrictions=={'draggable':owner,'prevented':not owner,'dispatched':owner},(engine.name,owner,restrictions)
    loaded_count=len(requests)
    assert dialog.locator('img').count()==1
    img.click();assert page.url==original_url and dialog.is_visible();assert len(requests)==loaded_count
    dialog.get_by_role('button',name='Увеличить',exact=True).click();assert len(requests)==loaded_count
    if mode=='escape':page.keyboard.press('Escape')
    elif mode=='back':page.evaluate('history.back()')
    else:dialog.get_by_role('button',name='Закрыть',exact=True).click()
    dialog.wait_for(state='detached');page.wait_for_timeout(100)
    assert page.url==original_url and page.evaluate('document.activeElement.id')=='open'
    assert abs(page.evaluate('scrollY')-initial)<3
   page.locator('#failure').click();fail[0]=True;page.locator('#open').click();dialog=page.get_by_role('dialog',name='Фото списания',exact=True)
   retry=dialog.get_by_role('button',name='Повторить загрузку фото');retry.wait_for();before_retry=len(requests);page.wait_for_timeout(100);assert len(requests)==before_retry
   retry.click();dialog.locator('img').wait_for();assert dialog.locator('img').evaluate('(i)=>i.decode().then(()=>i.naturalWidth>0)');assert len(requests)==before_retry+1
   dialog.get_by_role('button',name='Закрыть',exact=True).click();dialog.wait_for(state='detached')
   for size in [{'width':320,'height':700},{'width':640,'height':280}]:
    page.set_viewport_size(size);page.evaluate("document.documentElement.style.fontSize='175%'")
    for _ in range(2):
     page.locator('#kind').click();page.locator('#open').click();dialog=page.get_by_role('dialog',name='Фото списания',exact=True);img=dialog.locator('img');img.wait_for();assert img.evaluate('(i)=>i.decode().then(()=>i.naturalWidth>0)')
     box=img.bounding_box();assert box['height']>=30 and box['y']+box['height']<=size['height']+1,(size,box)
     assert img.evaluate('(i)=>getComputedStyle(i).objectFit')=='contain'
     dialog.get_by_role('button',name='Закрыть',exact=True).click();dialog.wait_for(state='detached');page.wait_for_timeout(100)
   assert not errors,errors
   page.close()
  browser.close();print(engine.name+' actual PhotoImage/Dialog portrait, landscape, roles, fine-pointer drag/contextmenu, idle, tap, zoom, close, Escape, Back, focus and scroll passed')
