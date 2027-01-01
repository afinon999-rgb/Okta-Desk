import sys,json,os,shutil,struct,zlib
from pathlib import Path
from urllib.parse import urlparse,parse_qs
from playwright.sync_api import sync_playwright,expect
fixture=json.load(sys.stdin)
def png(w,h):
 def chunk(k,d):return struct.pack('>I',len(d))+k+d+struct.pack('>I',zlib.crc32(k+d)&0xffffffff)
 return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress((b'\0'+b'\x33\x66\xaa'*w)*h))+chunk(b'IEND',b'')
with sync_playwright() as pw:
 for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),(pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
  browser=engine.launch(executable_path=path);page=browser.new_page(viewport={'width':320,'height':568});page.set_default_timeout(5000);errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  root=Path(__file__).resolve().parents[1]
  previews=[];denied=[]
  forwarded=[]
  originals=[]
  def route(r):
   if r.request.resource_type=='document':r.fulfill(body='<style>'+fixture['css']+'</style><div id="root"></div><script>'+fixture['js']+'</script>',content_type='text/html')
   elif '/api/chat/forward-targets?' in r.request.url:r.fulfill(json=[])
   elif '/api/chat-file?message=5&' in r.request.url:
    args=parse_qs(urlparse(r.request.url).query)
    assert args['view']==['1'] and args['part']==['1']
    forwarded.append(r.request.resource_type)
    r.fulfill(path=root/'tests/fixtures/avatar-test.heic',content_type='image/heic')
   elif '/photo-decoder/heic-worker.js' in r.request.url:r.fulfill(path=root/'src/client/heic-worker.js',content_type='text/javascript')
   elif '/photo-decoder/libheif-worker-library.js' in r.request.url:r.fulfill(path=root/'node_modules/libheif-js/libheif-wasm/libheif-bundle.mjs',content_type='text/javascript')
   elif '/api/chat-file?' in r.request.url and 'view=1' not in r.request.url:
    args=parse_qs(urlparse(r.request.url).query)
    index=int(args['part'][0]);originals.append(index)
    assert 'album' not in args and args['workspace']==['brew']
    assert r.request.headers['x-okta-account']=='fixture' and r.request.headers['x-okta-format']=='brew'
    r.fulfill(body=bytes([1,index,3]),content_type='application/octet-stream')
   else:
    part=int(parse_qs(urlparse(r.request.url).query).get('part',['1'])[0])
    if '/api/chat-file?' in r.request.url:
     previews.append(part)
     if denied:
      r.fulfill(status=403,body='',headers={'Cache-Control':'private, no-store'})
      return
    r.fulfill(body=png(200,600) if part%2 else png(600,150),content_type='image/png')
  page.route('**/*',route)
  page.add_init_script("""window.steps=[];
    const animate=Element.prototype.animate;
    Element.prototype.animate=function(frames,options){
      if(this.matches('.photo-zoom-stage img'))steps.push([this.complete,frames[0].transform,options.duration]);
      return animate.call(this,frames,options);
    }""")
  for count in (2,3,4):
   page.goto(f'https://fixture.test/?{count}#topics/fixture')
   grid=page.locator('.chat-album-grid')
   expect(grid.locator('button')).to_have_count(count)
   expect(grid.locator('img')).to_have_count(0)
   covers=grid.locator('.media-cover')
   expect(covers).to_have_count(count)
   sizes=covers.evaluate_all("""items=>items.map(cover=>{
     const button=cover.parentElement,s=getComputedStyle(cover),box=button.getBoundingClientRect(),r=cover.getBoundingClientRect();
     return [s.backgroundImage.includes('gradient'),getComputedStyle(button).borderRadius,getComputedStyle(button).overflow,r.width,r.height,box.width,box.height,r.y];
   })""")
   assert not previews and not originals
   assert all(row[:3]==[True,'11px','hidden'] and row[3:5]==row[5:7] and row[4]==sizes[0][4] for row in sizes),sizes
   assert sizes[-2][3]==sizes[-1][3] and sizes[-2][-1]==sizes[-1][-1],sizes
   if count==2:
    # Short incoming album at 320px. Neither tile may shrink to the caption or pass the bubble edge.
    edges=grid.evaluate("""g=>{
      const b=g.closest('.bubble').getBoundingClientRect(),r=g.getBoundingClientRect();
      return [b.left,r.left-b.left,b.right-r.right,innerWidth-b.right];
    }""")
    assert min(edges)>=0 and min(row[3] for row in sizes)>=110,(edges,sizes)
   if count==3:assert sizes[0][3]==sizes[1][3]*2+4 and sizes[0][-1]<sizes[1][-1],sizes
  # A viewed tile must stay sharp after dismissing the viewer. No second
  # file read, no neighbour requests, no photo carried to the next login.
  tile=grid.locator('button').nth(1)
  bounds=tile.bounding_box()
  tile.click()
  page.wait_for_function("document.querySelector('.photo-zoom-stage img')?.naturalWidth===200")
  expect(grid.locator('canvas')).to_have_count(1)
  page.keyboard.press('Escape')
  expect(page.locator('.photo-viewer-host')).to_have_count(0)
  expect(grid.locator('canvas')).to_have_count(1)
  view=tile.locator('canvas')
  expect(view).to_be_visible()
  assert view.evaluate('''c=>c.width<=320 && c.height<=320 && getComputedStyle(c).filter==='none' &&
    [...c.getContext('2d').getImageData(10,10,1,1).data].join(',')==='51,102,170,255' ''')
  assert bounds==tile.bounding_box() and previews==[1] and not originals
  denied.append(True)
  tile.click()
  expect(page.locator('.photo-viewer-host [role=alert]')).to_be_visible()
  expect(grid.locator('canvas')).to_have_count(0)
  assert previews==[1,1] and not originals
  denied.clear()
  page.get_by_role('button',name='Повторить загрузку фото').click()
  expect(grid.locator('canvas')).to_have_count(1)
  page.keyboard.press('Escape')
  expect(page.locator('.photo-viewer-host')).to_have_count(0)
  page.evaluate("setWorkspace('brew','other')")
  expect(grid.locator('canvas')).to_have_count(0)
  page.evaluate("setWorkspace('brew','fixture')")
  expect(grid.locator('canvas')).to_have_count(0)
  assert previews==[1,1,1] and not originals
  previews.clear()
  page.goto('https://fixture.test/#topics/fixture');page.locator('.chat-album-grid button').first.wait_for()
  assert page.locator('.chat-album-grid button').count()==4
  assert not previews and not originals
  assert page.get_by_role('button',name='Открыть все 10 фото').inner_text()=='+6'
  for width,height,zoom in [(320,568,100),(390,844,165),(320,294,100),(900,420,165)]:
   page.set_viewport_size({'width':width,'height':height});page.evaluate('(z)=>document.documentElement.style.fontSize=z+"%"',zoom)
   trigger=page.get_by_role('button',name='Открыть фото 2 из 10',exact=True);trigger.click();dialog=page.locator('.photo-viewer-host');expect(dialog).to_be_visible();img=dialog.locator('img');assert img.evaluate('(i)=>i.decode().then(()=>i.naturalWidth>0)')
   if height==568:assert set(previews)=={1},previews
   assert dialog.evaluate('d=>d.parentElement===document.body')
   page.evaluate('compact=>document.documentElement.toggleAttribute("data-compact-viewport",compact)',height<=420)
   assert dialog.locator('h2').evaluate('e=>e.scrollHeight<=e.clientHeight+1')
   for control in ['Действия с фото','Закрыть','Следующее фото','Предыдущее фото']:
    box=dialog.get_by_role('button',name=control,exact=True).bounding_box();assert box['width']>=44 and box['height']>=44 and box['y']>=0 and box['y']+box['height']<=height+1,(engine.name,width,height,control,box)
   assert dialog.get_by_role('button',name='Увеличить',exact=True).count()==0
   menu=dialog.get_by_role('button',name='Действия с фото',exact=True);menu.click()
   all_photos=dialog.get_by_role('button',name='Скачать все фото (10)')
   download=dialog.get_by_role('link',name='Скачать фото');box=download.bounding_box();assert box['height']>=44 and box['y']+box['height']<=height+1
   all_photos.click()
   links=dialog.get_by_role('link',name='Скачать фото')
   expect(links).to_have_count(10)
   for index in range(10):
    href=links.nth(index).get_attribute('href')
    assert 'part='+str(index) in href and 'album=' not in href and 'view=' not in href
   links.last.scroll_into_view_if_needed();box=links.last.bounding_box()
   assert box['height']>=44 and box['y']+box['height']<=height+1
   assert not originals
   page.keyboard.press('Escape');expect(menu).to_be_focused()
   if width==320 and height==568:
    menu.click();all_photos.click()
    lock="hidden=>{document.getElementById('root').hidden=hidden;document.dispatchEvent(new Event('desk-session-check'))}"
    page.evaluate(lock,True);expect(dialog).to_be_hidden()
    page.evaluate(lock,False);expect(dialog).to_be_visible()
    expect(dialog.locator('h2')).to_have_text('Фото 2 из 10')
    expect(dialog.locator('.photo-commands')).to_have_count(0)
    assert not originals
   stage=dialog.locator('.photo-zoom-stage')
   page.emulate_media(reduced_motion='reduce' if height==294 else 'no-preference')
   page.evaluate('steps.length=0')
   stage.evaluate('e=>{for(const t of ["pointerdown","pointerup"])e.dispatchEvent(new PointerEvent(t,{bubbles:true,pointerType:"touch",pointerId:1,clientX:t==="pointerdown"?80:165,clientY:100}))}')
   expect(dialog.locator('h2')).to_have_text('Фото 1 из 10')
   expect(dialog.get_by_role('status')).to_have_count(0)
   assert img.evaluate("i=>getComputedStyle(i).objectFit==='contain' && i.naturalWidth===600")
   if height==568:
    def touches(*events):
     stage.evaluate("""(stage,events)=>{
      for(const [type,pointerId,clientX,clientY] of events)
       stage.dispatchEvent(new PointerEvent('pointer'+type,{bubbles:true,pointerType:'touch',pointerId:pointerId+10,clientX,clientY}));
     }""",events)
    def double_tap(x,y):
     touches(*[(event,1,x,y) for event in ('down','up','down','up')])
    # Wide photo fits 320x80. The second axis stays centred when it cannot scroll.
    double_tap(210,280)
    expect(stage).to_have_attribute('aria-pressed','true')
    box=img.bounding_box()
    assert abs(box['width']-640)<1 and abs(box['x']+210)<1 and abs(box['y']-204)<1,box
   page.keyboard.press('ArrowRight');expect(dialog.locator('h2')).to_have_text('Фото 2 из 10')
   expect(dialog.get_by_role('status')).to_have_count(0)
   if height==568:
    expect(stage).to_have_attribute('aria-pressed','false')
    assert stage.evaluate('s=>!s.scrollLeft&&!s.scrollTop')
    # The 1:3 portrait fits 568/3 x 568 inside the 320px stage. Spread 3x,
    # translate both fingers, then continue with the remaining finger.
    def anchored(factor,x,y):
     box=img.bounding_box()
     assert abs(box['width']-568/3*factor)<1 and abs(box['height']-568*factor)<1,box
     assert abs(box['x']+(568/6+18)*factor-x)<1.5 and abs(box['y']+212*factor-y)<1.5,box
    touches(('down',1,148,212),('down',2,208,212),('move',1,108,229),('move',2,288,229))
    anchored(3,198,229)
    touches(('move',1,98,244),('move',2,278,244))
    anchored(3,188,244)
    touches(('up',2,278,244),('move',1,78,219),('up',1,78,219))
    anchored(3,168,219)
    double_tap(178,212)
    expect(stage).to_have_attribute('aria-pressed','false')
    assert stage.evaluate('s=>!s.scrollLeft&&!s.scrollTop')
    double_tap(178,212)
    anchored(2,178,212)
    double_tap(178,212)
    expect(stage).to_have_attribute('aria-pressed','false')
    assert not originals
   steps=page.evaluate('steps')
   assert steps==([] if height==294 else [[True,'translateX(-24px)',185],[True,'translateX(24px)',185]]),steps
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
   if height==568:
    # Pull from the outer edge, cancel once and then finish the same drag.
    pull="""(stage,end)=>{
      const target=document.elementFromPoint(2,120);
      if(!stage.contains(target))throw Error('Blocked image edge');
      for(const [type,clientY] of [['pointerdown',120],['pointermove',260],[end,260]])
        target.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerType:'touch',pointerId:1,clientX:2,clientY}));
    }"""
    stage.evaluate(pull,'pointercancel')
    page.wait_for_function("getComputedStyle(document.querySelector('.photo-zoom-stage')).transform==='none'")
    expect(dialog.locator('h2')).to_have_text('Фото 10 из 10')
    stage.evaluate(pull,'pointerup')
   else:page.keyboard.press('Escape')
   expect(dialog).to_have_count(0);assert trigger.evaluate('e=>e===document.activeElement')
  # Stub only the native chooser. The menu still fetches each same-origin original.
  page.evaluate("""()=>{
    window.sent=[];window.saved=[];
    Object.defineProperties(navigator,{
      canShare:{value:data=>data.files.length===10},
      share:{value:async data=>{sent.push(Object.keys(data));for(const f of data.files)sent.push([f.name,...new Uint8Array(await f.arrayBuffer())]);await new Promise(r=>window.finishShare=r);throw new DOMException('Cancel','AbortError');}}
    });
    const missing=()=>{throw new DOMException('Missing','NotFoundError')};
    const directory={getFileHandle:async(name,options)=>{
      if(name==='03-photo.png')return {exists:true};
      if(!options?.create)missing();
      return {createWritable:async()=>({write:async file=>saved.push([name,...new Uint8Array(await file.arrayBuffer())]),close:async()=>{if(saved.length===1)await new Promise(r=>window.finishWrite=r)}})};
    }};
    window.showDirectoryPicker=async()=>({getDirectoryHandle:async(name,options)=>options?.create?directory:missing()});
  }""")
  trigger.click();menu.click();all_photos.click()
  dialog.get_by_role('button',name='Подготовить фото',exact=False).click()
  share=dialog.get_by_role('button',name='Открыть меню «Поделиться»')
  expect(share).to_be_visible();assert page.evaluate('sent')==[] and originals==list(range(10))
  share.click();page.wait_for_function('!!window.finishShare');assert page.evaluate('pending()')
  page.evaluate('finishShare()');expect(dialog.get_by_role('status')).to_have_text('Отменено.')
  assert not page.evaluate('pending()')
  expected=[[f'{i+1:02}-photo.png',1,i,3] for i in range(10)]
  assert page.evaluate('sent')==[['files'],*expected]
  dialog.get_by_role('button',name='Выбрать папку').click()
  page.wait_for_function('!!window.finishWrite');assert page.evaluate('pending()')
  page.evaluate('finishWrite()');expect(dialog.get_by_role('status')).to_contain_text('Сохранено 2 из 10')
  assert not page.evaluate('pending()')
  assert page.evaluate('saved')==expected[:2] and originals[10:]==[0,1,2]
  page.keyboard.press('Escape');expect(dialog.locator('h2')).to_have_text('Фото 2 из 10');page.keyboard.press('Escape')
  page.set_viewport_size({'width':320,'height':568});page.evaluate('document.documentElement.style.fontSize="100%"');page.locator('#profile-open').click();profile=page.locator('#profile');profile.get_by_role('button',name='Посмотреть фото',exact=False).click();dialog=page.locator('.photo-viewer-host');expect(dialog).to_be_visible();assert page.evaluate('document.elementFromPoint(10,10).closest(".photo-viewer-host")!==null');page.keyboard.press('Escape');expect(dialog).to_have_count(0);expect(profile).to_be_visible();assert profile.get_by_role('button',name='Посмотреть фото',exact=False).evaluate('e=>e===document.activeElement');page.keyboard.press('Escape');expect(profile).to_have_count(0)
  page.set_viewport_size({'width':320,'height':294});thumb=page.locator('.chat-album-draft .photo-preview').first;thumb.scroll_into_view_if_needed();box=thumb.bounding_box();page.mouse.click(box['x']+box['width']/2,box['y']+box['height']/2);expect(page.locator('.photo-viewer-host')).to_be_visible();assert page.locator('.chat-album-draft>div>div').count()==10;page.keyboard.press('Escape');expect(page.locator('.photo-viewer-host')).to_have_count(0)
  assert page.locator('.chat-album-draft>div>div').count()==10;remove=page.get_by_role('button',name='Убрать фото 2',exact=True);assert remove.bounding_box()['height']>=44;remove.click();assert page.locator('.chat-album-draft>div>div').count()==9
  if engine.name=='chromium':
   page.goto('https://fixture.test/?forward')
   preview=page.locator('.forward-photo .photo-preview')
   expect(preview).to_be_visible()
   assert not forwarded
   preview.click()
   page.wait_for_function("document.querySelector('.photo-viewer-host img')?.naturalWidth>0",timeout=12000)
   assert forwarded and forwarded[0]=='image'
   expect(preview.locator('canvas')).to_have_count(1)
   count=len(forwarded)
   page.keyboard.press('Escape')
   expect(preview.locator('canvas')).to_be_visible()
   assert len(forwarded)==count
   print('Forwarded HEIC frame decoded after explicit tap',forwarded)
  assert not errors,errors;browser.close();print(engine.name+' portal, ten frames, zoom/pan, compact controls, 165%, native parent, focus and separate removal passed')
