import sys,json,os,shutil,struct,zlib
from playwright.sync_api import sync_playwright,expect
fixture=json.load(sys.stdin)
def png(w,h):
 def chunk(k,d):return struct.pack('>I',len(d))+k+d+struct.pack('>I',zlib.crc32(k+d)&0xffffffff)
 return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress((b'\0'+b'\x33\x66\xaa'*w)*h))+chunk(b'IEND',b'')
with sync_playwright() as pw:
 for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),(pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
  browser=engine.launch(executable_path=path);page=browser.new_page(viewport={'width':320,'height':568});page.set_default_timeout(5000);errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  def route(r):
   if r.request.resource_type=='document':r.fulfill(body='<style>'+fixture['css']+'</style><div id="root"></div><script>'+fixture['js']+'</script>',content_type='text/html')
   else:r.fulfill(body=png(200,600),content_type='image/png')
  page.route('**/*',route);page.goto('https://fixture.test/#topics/fixture');page.locator('.chat-album-grid button').first.wait_for()
  assert page.locator('.chat-album-grid button').count()==4
  assert page.get_by_role('button',name='Открыть все 10 фото').inner_text()=='+6'
  for width,height,zoom in [(320,568,100),(390,844,165),(320,294,100),(900,420,165)]:
   page.set_viewport_size({'width':width,'height':height});page.evaluate('(z)=>document.documentElement.style.fontSize=z+"%"',zoom)
   trigger=page.get_by_role('button',name='Открыть фото 2 из 10',exact=True);trigger.click();dialog=page.locator('.photo-viewer-host');expect(dialog).to_be_visible();img=dialog.locator('img');assert img.evaluate('(i)=>i.decode().then(()=>i.naturalWidth>0)')
   assert dialog.evaluate('d=>d.parentElement===document.body')
   page.evaluate('compact=>document.documentElement.toggleAttribute("data-compact-viewport",compact)',height<=420)
   assert dialog.locator('h2').evaluate('e=>e.scrollHeight<=e.clientHeight+1')
   for control in ['Действия с фото','Закрыть','Следующее фото','Предыдущее фото']:
    box=dialog.get_by_role('button',name=control,exact=True).bounding_box();assert box['width']>=44 and box['height']>=44 and box['y']>=0 and box['y']+box['height']<=height+1,(engine.name,width,height,control,box)
   assert dialog.get_by_role('button',name='Увеличить',exact=True).count()==0
   menu=dialog.get_by_role('button',name='Действия с фото',exact=True);menu.click()
   assert 'album=1' in dialog.get_by_role('link',name='Скачать все фото (10)').get_attribute('href')
   download=dialog.get_by_role('link',name='Скачать фото');box=download.bounding_box();assert box['height']>=44 and box['y']+box['height']<=height+1
   page.keyboard.press('Escape');expect(menu).to_be_focused()
   stage=dialog.locator('.photo-zoom-stage')
   stage.evaluate('e=>{for(const t of ["pointerdown","pointerup"])e.dispatchEvent(new PointerEvent(t,{bubbles:true,pointerType:"touch",pointerId:1,clientX:t==="pointerdown"?80:165,clientY:100}))}')
   expect(dialog.locator('h2')).to_have_text('Фото 1 из 10');page.keyboard.press('ArrowRight');expect(dialog.locator('h2')).to_have_text('Фото 2 из 10')
   if height==294:
    # Browser may drop click after a short swipe. Simulate cancellation, loss,
    # and a delayed compatibility click on exactly the original target.
    pointer="""(button,cancel)=>{
      const r=button.getBoundingClientRect(),data={bubbles:true,cancelable:true,pointerType:'touch',pointerId:6,isPrimary:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2};
      button.dispatchEvent(new PointerEvent('pointerdown',data));
      button.dispatchEvent(new PointerEvent(cancel?'pointercancel':'pointerup',data));
      if(!cancel)setTimeout(()=>button.dispatchEvent(new MouseEvent('click',{...data,detail:1})),550);
    }"""
    menu.evaluate(pointer,True);page.wait_for_timeout(500);expect(dialog.locator('.photo-commands')).to_have_count(0)
    menu.evaluate(pointer,False);page.wait_for_timeout(680);expect(dialog.locator('.photo-commands')).to_be_visible()
    page.keyboard.press('Escape')
    right=dialog.get_by_role('button',name='Следующее фото');right.evaluate(pointer,False)
    page.wait_for_timeout(680);expect(dialog.locator('h2')).to_have_text('Фото 3 из 10')
    page.keyboard.press('ArrowLeft');expect(dialog.locator('h2')).to_have_text('Фото 2 из 10')
   expect(dialog.get_by_role('status')).to_have_count(0)
   before=page.evaluate('bubbleClicks');stage.evaluate('e=>e.click()');expect(stage).to_have_attribute('aria-pressed','true')
   stage.focus();stage.press('Space');expect(stage).to_have_attribute('aria-pressed','false')
   stage.press('Enter');expect(stage).to_have_attribute('aria-pressed','true');assert page.evaluate('bubbleClicks')==before
   stage=dialog.locator('.photo-zoom-stage');stage.evaluate('e=>{e.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerId:1,clientX:150,clientY:100}));e.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerId:1,clientX:60,clientY:30}));e.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,pointerId:1}));}');assert stage.evaluate('e=>e.scrollTop')>0
   img.dispatch_event('contextmenu');assert page.evaluate('bubbleMenus')==0
   for index in range(3,11):
    dialog.get_by_role('button',name='Следующее фото').click();expect(dialog.locator('h2')).to_have_text('Фото '+str(index)+' из 10');expect(stage).to_have_attribute('aria-pressed','false');menu.click();assert 'part='+str(index-1) in dialog.get_by_role('link',name='Скачать фото').get_attribute('href');page.keyboard.press('Escape')
   assert dialog.get_by_role('button',name='Следующее фото').is_disabled()
   for _ in range(8):page.keyboard.press('Tab');assert page.evaluate('!!document.activeElement.closest(".photo-viewer-host")')
   page.keyboard.press('Escape');expect(dialog).to_have_count(0);assert trigger.evaluate('e=>e===document.activeElement')
  page.set_viewport_size({'width':320,'height':568});page.evaluate('document.documentElement.style.fontSize="100%"');page.locator('#profile-open').click();profile=page.locator('#profile');profile.get_by_role('button',name='Посмотреть фото',exact=False).click();dialog=page.locator('.photo-viewer-host');expect(dialog).to_be_visible();assert page.evaluate('document.elementFromPoint(10,10).closest(".photo-viewer-host")!==null');page.keyboard.press('Escape');expect(dialog).to_have_count(0);expect(profile).to_be_visible();assert profile.get_by_role('button',name='Посмотреть фото',exact=False).evaluate('e=>e===document.activeElement');page.keyboard.press('Escape');expect(profile).to_have_count(0)
  page.set_viewport_size({'width':320,'height':294});thumb=page.locator('.chat-album-draft .photo-preview').first;thumb.scroll_into_view_if_needed();box=thumb.bounding_box();page.mouse.click(box['x']+box['width']/2,box['y']+box['height']/2);expect(page.locator('.photo-viewer-host')).to_be_visible();assert page.locator('.chat-album-draft>div>div').count()==10;page.keyboard.press('Escape');expect(page.locator('.photo-viewer-host')).to_have_count(0)
  assert page.locator('.chat-album-draft>div>div').count()==10;remove=page.get_by_role('button',name='Убрать фото 2',exact=True);assert remove.bounding_box()['height']>=44;remove.click();assert page.locator('.chat-album-draft>div>div').count()==9
  assert not errors,errors;browser.close();print(engine.name+' portal, ten frames, zoom/pan, compact controls, 165%, native parent, focus and separate removal passed')
