"""Local source-component regression: album portal and compact staff directory."""
import functools,http.server,json,os,pathlib,subprocess,tempfile,threading
from playwright.sync_api import sync_playwright,expect
ROOT=pathlib.Path(__file__).resolve().parents[1]
ENTRY=r'''
import React from 'react';import {createRoot} from 'react-dom/client';
import {ChatAlbum} from './src/client/chat-album.jsx';import {FestTeamSettings} from './src/client/role-settings.jsx';
import './src/client/style.css';import './src/client/controls.css';import './src/client/board.css';import './src/client/workspace.css';import './src/client/conversation.css';import './src/client/chat.css';
const q=new URLSearchParams(location.search),embedded=q.get('embedded')==='true';
window.bubbled=0;
const viewer={id:'synthetic',name:'Сотрудник',role:'barista',home_format:q.get('format'),active_format:q.get('format'),staff_access:true};
createRoot(document.getElementById('root')).render(q.has('album')?<div className="app-shell chat-screen"><div className="thread" style={{height:220,overflow:'hidden'}}><div className="bubble" style={{transform:'translateX(0)'}} onPointerDown={()=>bubbled++} onClick={()=>bubbled++} onContextMenu={()=>bubbled++}><ChatAlbum message={{seq:1,album:Array.from({length:5},(_,part)=>({part,name:'Очень длинное название фотографии '.repeat(8)+part+'.png'}))}} region="kmv" canDownload/></div></div></div>:<><main className="page-team main-content">{embedded&&<div className="page-heading"><h1>Сотрудники</h1></div>}<FestTeamSettings viewer={viewer} embedded={embedded}/></main>{embedded&&<nav className="mobile-nav" style={{display:'flex',height:70}}>Нижнее меню</nav>}</>);
'''
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
with tempfile.TemporaryDirectory(prefix='surface156-') as temp:
 folder=pathlib.Path(temp)
 js="import {build} from 'esbuild';await build({stdin:{contents:"+json.dumps(ENTRY)+",resolveDir:process.cwd(),loader:'jsx'},bundle:true,external:['/fonts/*','/app-*','/photos/*','/chat-cobalt.svg'],outfile:"+json.dumps(str(folder/'app.js'))+",loader:{'.woff2':'file'},logLevel:'error'});"
 subprocess.run(['node','--input-type=module','-e',js],cwd=ROOT,check=True)
 (folder/'fonts').symlink_to(ROOT/'public/fonts',target_is_directory=True)
 (folder/'index.html').write_text('<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>')
 server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=temp));threading.Thread(target=server.serve_forever,daemon=True).start()
 try:
  with sync_playwright() as pw:
   for engine in ['chromium','webkit']:
    browser=getattr(pw,engine).launch(**({'executable_path':os.getenv('CHROMIUM_PATH','/usr/bin/chromium')} if engine=='chromium' else {}))
    page=browser.new_page(viewport={'width':320,'height':568},has_touch=True)
    page.set_default_timeout(7000)
    errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    page.route('**/api/**',lambda route:route.fulfill(json={'members':[{'id':'one','name':'Первый сотрудник','workplace_name':'Кирова','workplace':'fixture'}]}))
    for embedded in [False,True]:
     for format in ['brew','fest']:
      page.set_viewport_size({'width':320,'height':294});page.goto(f'http://127.0.0.1:{server.server_port}/?embedded={str(embedded).lower()}&format={format}')
      expect(page.get_by_role('heading',name='Сотрудники',exact=True)).to_have_count(1)
      field=page.get_by_role('searchbox');field.fill('Кирова');row=page.get_by_role('button',name='Первый сотрудник',exact=False);expect(row).to_be_visible()
      box=row.bounding_box();assert box['y']>=0 and box['y']+box['height']<=224,(engine,embedded,format,box)
      assert row.evaluate('(e)=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}')
      print(engine,'directory',embedded,format,'PASS',flush=True)
    # Portrait bitmap gives the image a real intrinsic tall size.
    page.route('**/api/chat-file?**',lambda route:route.fulfill(content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1800"><rect width="600" height="1800" fill="teal"/></svg>'))
    for width in [320,360,390]:
     for font in [100,165]:
      for height in [568,294]:
       page.set_viewport_size({'width':width,'height':height});page.goto(f'http://127.0.0.1:{server.server_port}/?album')
       page.evaluate('(size)=>document.documentElement.style.fontSize=size+"%"',font)
       opener=page.get_by_role('button',name='Открыть фото 2 из 5');opener.focus();opener.click();page.evaluate('bubbled=0')
       dialog=page.get_by_role('dialog');expect(dialog).to_be_visible();assert dialog.evaluate('(e)=>!e.closest(".bubble")');assert page.locator('.chat-album-portal').evaluate('(e)=>getComputedStyle(e).getPropertyValue("--ink")')==page.locator('.chat-album').evaluate('(e)=>getComputedStyle(e).getPropertyValue("--ink")')
       scrim=page.locator('.chat-album-portal .scrim').bounding_box();assert scrim['height']==height and scrim['width']==width
       for label in ['Закрыть','Предыдущее фото','Следующее фото']:
        control=dialog.get_by_role('button',name=label);r=control.bounding_box();assert r['x']>=0 and r['y']>=0 and r['x']+r['width']<=width+1 and r['y']+r['height']<=height+1,(engine,width,font,height,label,r);assert r['width']>=44 and r['height']>=44
       download=dialog.get_by_role('link',name='Скачать фото');r=download.bounding_box();assert r['y']+r['height']<=height
       page.get_by_role('button',name='Следующее фото').click();expect(dialog.get_by_role('heading')).to_have_text('Фото 3 из 5')
       dialog.dispatch_event('contextmenu');dialog.dispatch_event('pointerdown');dialog.dispatch_event('pointerup');assert page.evaluate('bubbled')==0
       page.keyboard.press('Escape');expect(dialog).to_have_count(0);expect(opener).to_be_focused();assert page.evaluate('document.body.style.overflow')==''
       print(engine,'album',width,font,height,'PASS',flush=True)
    assert not errors,errors;browser.close()
 finally:server.shutdown();server.server_close()
