"""Real deferredPage retry button against synthetic immutable module transport."""
import json,os,subprocess
from playwright.sync_api import sync_playwright,expect
entry="""import React from 'react';import {createRoot} from 'react-dom/client';import {deferredPage} from './src/client/deferred-page.jsx';
window.checks=0;
window.addEventListener('desk-section-load-error',()=>window.checks++);
const Page=deferredPage(()=>import('/assets/demo-ABC12345.js'),window.testCss);
window.prefetch=Page.preload;if(!window.testCss)void Page.preload().catch(()=>{});createRoot(document.getElementById('root')).render(<><input aria-label="Черновик"/><a href="#working">Рабочая ссылка</a><Page/></>);"""
script="import {build} from 'esbuild';const result=await build({stdin:{contents:"+json.dumps(entry)+",resolveDir:process.cwd(),loader:'jsx'},write:false,bundle:true,format:'iife',external:['/assets/*'],define:{'process.env.NODE_ENV':'\"production\"'}});process.stdout.write(result.outputFiles[0].text);"
bundle=subprocess.check_output(['node','--input-type=module','-e',script],text=True)
with sync_playwright() as pw:
 for engine in ['webkit','chromium']:
  with getattr(pw,engine).launch(**({'executable_path':os.getenv('CHROMIUM_PATH','/usr/bin/chromium')} if engine=='chromium' else {})) as browser:
   for scenario in ['network-recovery','program-error','render-error','stalled-import','css-error']:
    with browser.new_context(service_workers='block') as context:
     requests=[];recovered=[False];held=[]
     if scenario=='css-error':
      context.add_init_script("window.testCss='/assets/demo-ABC12345.css'")
     if scenario=='stalled-import':
      context.add_init_script('const later=window.setTimeout;window.setTimeout=(fn,ms,...rest)=>later(fn,ms===12000?300:ms,...rest)')
     def route(r):
      if not r.request.url.startswith('http://127.0.0.1:45555/'):return r.abort()
      path=r.request.url.split('45555')[1]
      if path=='/':return r.fulfill(content_type='text/html',body='<meta name="viewport" content="width=device-width"><script type="application/json" id="desk-lazy-modules">["/assets/demo-ABC12345.js"]</script><div id="root"></div><script src="/entry.js"></script>')
      if path=='/entry.js':return r.fulfill(content_type='text/javascript',body=bundle)
      if path.startswith('/assets/demo-ABC12345.css'):
       requests.append(path)
       if not recovered[0]:return r.abort('internetdisconnected')
       return r.fulfill(content_type='text/css',body='body{}')
      if path.startswith('/assets/demo-ABC12345.js'):
       requests.append(path)
       if scenario=='render-error':return r.fulfill(content_type='text/javascript',body='export default function Page(){throw Error("render failed");}')
       if scenario=='program-error':return r.fulfill(content_type='text/javascript',body='throw new TypeError("program logic failed");')
       if scenario=='stalled-import' and '?' not in path:
        held.append(r);return
       if not recovered[0] and scenario!='css-error':return r.abort('internetdisconnected')
       return r.fulfill(content_type='text/javascript',body='export default function Page(){return "Раздел восстановлен";}')
      return r.abort()
     context.route('**/*',route);page=context.new_page();page.goto('http://127.0.0.1:45555/',wait_until='domcontentloaded')
     page.get_by_role('button',name='Повторить',exact=True).wait_for();page.get_by_role('textbox',name='Черновик').fill('Сохранить текст')
     checks=0 if scenario in ('program-error','render-error') else 1
     assert page.evaluate('window.checks')==checks
     if scenario!='css-error':
      page.evaluate('async()=>{for(let i=0;i<3;i++){try{await window.prefetch();}catch{}}}');assert not any('?retry=' in url for url in requests),requests
     assert page.evaluate('window.checks')==checks
     recovered[0]=True
     page.get_by_role('button',name='Повторить',exact=True).click()
     if scenario in ('program-error','render-error'):
      page.get_by_role('button',name='Перезапустить приложение',exact=True).wait_for();assert requests==['/assets/demo-ABC12345.js'],requests
     else:
      expect(page.locator('#root')).to_contain_text('Раздел восстановлен')
      ext='css' if scenario=='css-error' else 'js'
      assert requests[-1]==f'/assets/demo-ABC12345.{ext}?retry=1' and sum('?retry=' in url for url in requests)==1,requests
     assert page.evaluate('window.checks')==checks
     for pending in held:pending.abort()
     expect(page.get_by_role('textbox',name='Черновик')).to_have_value('Сохранить текст');page.get_by_role('link',name='Рабочая ссылка').click();assert page.url.endswith('#working')
     print(engine,scenario,'PASS',requests,flush=True)
