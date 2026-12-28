import os,re,shutil
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parents[1]
source=(root/'src/index.html').read_text()
css=re.search(r'<style>(.*?)</style>',source,re.S).group(1)
aside=re.search(r'<aside id="startup-fallback".*?</aside>',source,re.S).group(0)
helper=(root/'src/client/startup-recovery.js').read_text().replace('export ','')
html='<meta charset="utf-8"><style>html{font-size:165%}body{overflow:hidden}#root{height:100vh}'+css+'</style><div id="root"></div><main id="session-check" hidden></main>'+aside+'<script type="module" src="/okta-desk-block.js" async></script><script async src="/okta-launch-block.js"></script>'
with sync_playwright() as pw:
 for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),(pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
  with engine.launch(executable_path=path) as browser,browser.new_context(viewport={'width':280,'height':650}) as context:
   page=context.new_page();page.set_default_timeout(20000);pending=[];documents=[]
   def route(r):
    if r.request.resource_type=='document':documents.append(r.request.url);r.fulfill(body=html,content_type='text/html')
    elif r.request.url.endswith(('/okta-launch-block.js','/okta-desk-block.js')):pending.append(r)
    else:r.abort()
   context.route('**/*',route);page.goto('https://fixture.test/',wait_until='commit')
   fallback=page.locator('#startup-fallback');expect(fallback).to_be_visible();expect(fallback.get_by_role('status')).to_have_text('Открываем Okta-Desk…');assert 'Не удалось' not in fallback.inner_text()
   page.wait_for_function("!performance.getEntriesByType('resource').some(e=>e.initiatorType==='script')")
   assert fallback.locator('img').bounding_box()['width']==80 and fallback.locator('span').bounding_box()['width']==64
   expect(fallback.locator('a')).to_be_hidden()
   fallback.locator('a').evaluate("el=>el.style.animationDelay='-12s'")
   expect(fallback.locator('a')).to_be_visible()
   link=fallback.get_by_role('link',name='Перезапустить приложение');box=link.bounding_box();assert box['height']>=44 and box['x']>=0 and box['x']+box['width']<=280 and box['y']+box['height']<=650
   assert fallback.bounding_box()['y']==0 and page.evaluate('scrollY')==0
   link.click(no_wait_after=True);page.wait_for_function('document.readyState!=="complete"')
   page.wait_for_timeout(100)
   assert len(documents)==2,documents
   expect(fallback).to_be_visible()
   # Release both actual script requests from this second document. The shared
   # real startup helper hides the fallback as the main document starts.
   current=pending[-2:]
   for r in current:
    r.fulfill(body=helper+"\nfinishStartupRecovery();document.getElementById('root').textContent='Проверенный экран';" if 'desk' in r.request.url else '',content_type='text/javascript')
   expect(page.locator('#root')).to_have_text('Проверенный экран');expect(fallback).to_be_hidden()
   # CSS independently preserves the existing launch gate and a populated root.
   page.evaluate("document.documentElement.removeAttribute('data-startup-ready');const f=document.getElementById('startup-fallback');f.hidden=false;document.getElementById('root').textContent='';document.getElementById('session-check').hidden=false")
   expect(fallback).to_be_hidden()
   page.evaluate("document.getElementById('session-check').hidden=true;document.getElementById('root').textContent='Данные'")
   expect(fallback).to_be_hidden()
   print(engine.name+' double blocked scripts: neutral visible, reload, geometry, gate and late-start hiding pass',flush=True)
   for old in pending[:-2]:old.abort()
   with browser.new_context(java_script_enabled=False,reduced_motion="reduce") as disabled:
    view=disabled.new_page()
    disabled.route("**/*",lambda r:r.fulfill(body=html,content_type='text/html') if r.request.resource_type=='document' else r.abort())
    view.goto('https://fixture.test/')
    expect(view.locator('noscript p')).to_be_visible()
    expect(view.get_by_role('link',name='Перезапустить приложение')).to_be_visible()
   # The real script element dispatches a trusted error for failures in
   # both the entry and its static dependency. A second failure stays manual.
   for blocked,failures in [('okta-desk-ABCD1234.js',1),('dependency.js',2)]:
    with browser.new_context() as check:
     view=check.new_page();view.set_default_timeout(20000);requests=[]
     def retry_route(r):
      name=r.request.url.rsplit('/',1)[1]
      requests.append(name)
      if r.request.resource_type=='document':
       return r.fulfill(body=html.replace('/okta-desk-block.js','/assets/okta-desk-ABCD1234.js'),content_type='text/html')
      if name==blocked and requests.count(name)<=failures:return r.abort('internetdisconnected')
      if name=='okta-launch-block.js':body=helper+'\nwatchEntryFailure();watchStartupRecovery();'
      elif name=='okta-desk-ABCD1234.js':body='import "./dependency.js";\n'+helper+'\nfinishStartupRecovery();document.getElementById("root").textContent="ready";fetch("/started");'
      elif name in ['dependency.js','started']:body=''
      else:return r.abort()
      r.fulfill(body=body,content_type='text/javascript')
     check.route('**/*',retry_route)
     view.goto('https://fixture.test/',wait_until='load')
     if failures==2:
      view.wait_for_function("performance.getEntriesByType('navigation')[0].type==='reload'")
      view.wait_for_timeout(800)
      assert requests.count('')==2 and requests.count(blocked)==2 and 'started' not in requests,requests
      view.locator('#startup-fallback a').click()
     expect(view.locator('#root')).to_have_text('ready')
     view.wait_for_load_state('networkidle')
     assert requests.count('')==failures+1 and requests.count(blocked)==failures+1 and requests.count('started')==1,requests
     check.unroute_all(behavior='wait')
     assert not view.evaluate("sessionStorage.getItem('okta-startup-retry')")
