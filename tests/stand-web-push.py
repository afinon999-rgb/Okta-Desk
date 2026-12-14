from pathlib import Path
import tempfile, http.client, http.server, hashlib, subprocess, json, os, sys, tarfile, threading, time, secrets, shutil
from playwright.sync_api import sync_playwright
browser=sys.argv[1]
here=Path(__file__).parent.resolve()
os.umask(0o077)
kit=Path(os.environ['RUNNER_TEMP'])/'Okta-Desk-REG-RU-web116.tar.gz'
assert hashlib.sha256(kit.read_bytes()).hexdigest()=='5e5cfbaf3962746c58d30807313d792a638d901763a61efc81f6cab8291ad7fe'
host='desk.oktabrew.ru'
with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as tmp:
 t=Path(tmp)
 with tarfile.open(kit) as tar:tar.extractall(t,filter='data')
 state=t/'db'
 email='stand@example.invalid';password=secrets.token_hex(18)
 vapid=json.loads(subprocess.check_output(['node','--input-type=module','-e',"""import {createECDH} from 'node:crypto'; const k=createECDH('prime256v1');k.generateKeys();console.log(JSON.stringify([k.getPublicKey().toString('base64url'),k.getPrivateKey().toString('base64url')]))"""]))
 env={k:v for k,v in os.environ.items() if k in ['NODE_EXTRA_CA_CERTS','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','PATH','http_proxy','https_proxy','no_proxy']}
 env.update(TEAM_OWNER_EMAIL=email,OKTA_PUBLIC_ORIGIN='https://'+host,OKTA_PUSH_PUBLIC_KEY=vapid[0],OKTA_PUSH_PRIVATE_KEY=vapid[1],OKTA_DATA_DIR=str(state),PORT='17282')
 subprocess.run(['node','dist/reg-ru/fresh.mjs',str(state)],input=password,text=True,cwd=t,env=env,stdout=subprocess.DEVNULL,check=True)
 (state/'restore-complete').write_text('local\n')
 p=subprocess.Popen(['node','--use-env-proxy','--use-system-ca','deploy/reg-ru/server.mjs'],cwd=t,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 def api(path,body=None,cookie=None):
  hdr={'Host':host,'Origin':'https://'+host,'Content-Type':'application/json'}
  if cookie:hdr['Cookie']=cookie
  conn=http.client.HTTPConnection('127.0.0.1',17282,timeout=12)
  conn.request('POST' if body else 'GET',path,None if not body else json.dumps(body),hdr)
  r=conn.getresponse();data=json.loads(r.read())
  return r.status,data,(r.getheader('set-cookie') or '').split(';')[0]
 try:
  for i in range(50):
   try:
    status,data,cookie=api('/api/auth/login',dict(email=email,password=password));assert status==200 and cookie;break
   except OSError:time.sleep(.12)
  assert api('/desk-version.json')[1]['build'].startswith('111c67cb')
  class Test(http.server.BaseHTTPRequestHandler):
   def do_GET(self):
    route=self.path.split('?')[0]
    if route in ['/','/sw.js']:print('Browser registration',browser,route,flush=True)
    if route not in ['/sw.js','/desk-version.json','/','/app-192.png','/desk-badge-96.png','/subscribe.js']:self.send_error(404);return
    if route=='/subscribe.js':
     content=Path('candidate/src/client/push-subscription.js').read_bytes();mime='application/javascript'
    elif route!='/':
     conn=http.client.HTTPConnection('127.0.0.1',17282,timeout=5)
     conn.request('GET',route,headers={'Host':host})
     res=conn.getresponse();content=res.read()
     assert res.status==200
     mime=res.getheader('content-type');conn.close()
     if route=='/sw.js':assert content==Path('candidate/public/sw.js').read_bytes()
    else:content=b'<body><button id="enroll">Enable push</button></body>';mime='text/html'
    self.send_response(200);self.send_header('Content-type',mime);self.send_header('Content-Length',str(len(content)));self.end_headers()
    self.wfile.write(content)
   def log_message(self,*a):pass
  server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Test)
  threading.Thread(target=server.serve_forever,daemon=True).start()
  origin='http://127.0.0.1:'+str(server.server_port)
  with sync_playwright() as pw:
   args={'headless':False,'timeout':16000}
   if browser=='chromium':args.update(executable_path=shutil.which('google-chrome') or shutil.which('chromium'),ignore_default_args=['--disable-background-networking'])
   if browser=='firefox':
    args.update(firefox_user_prefs={'dom.push.enabled':True,'dom.push.connection.enabled':True,
          'dom.push.serverURL':'wss://push.services.mozilla.com/','dom.webnotifications.enabled':True,
          'dom.serviceWorkers.enabled':True,'dom.webnotifications.serviceworker.enabled':True})
   print("Launch browser" ,browser,flush=True)
   context=getattr(pw,browser).launch_persistent_context(str(t/'browser'),**args)
   print("Launched",flush=True)
   context.grant_permissions(['notifications'],origin=origin)
   page=context.pages[0] if context.pages else context.new_page()
   page.goto(origin)
   print('Subscribe',flush=True)
   page.evaluate("""()=>{window.ack=false;navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.kind==='okta-push-test')window.ack=true})}""")
   page.evaluate("""async key=>{
     const {enableDevice}=await import('/subscribe.js');
     const reg=await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
     window.stage='start';
     const hooked={pushManager:{
       getSubscription:()=>{window.stage='lookup';return reg.pushManager.getSubscription()},
       subscribe:args=>{window.stage='subscribe';return reg.pushManager.subscribe(args)}
     }};
     document.querySelector('#enroll').onclick=async()=>{
       const started=performance.now();
       try{
         window.delivery=await enableDevice(hooked,{publicKey:key},'all',async (path,body)=>{
           if(path!=='push/device'||body.mode!=='enable')throw Error('unexpected enrollment');
           return body.subscription;
         },()=>true);
       }catch(e){
         window.delivery={error:e.name,retry:e.message.includes('Попробуйте включить их ещё раз.'),ms:Math.round(performance.now()-started)};
       }
     };
   }""",vapid[0])
   page.get_by_role('button',name='Enable push').click()
   for _ in range(150):
    if page.evaluate('()=>Boolean(window.delivery)'):break
    time.sleep(.25)
   stage=page.evaluate('()=>window.stage')
   print('Browser registration stage',stage if stage in ['start','lookup','subscribe'] else 'other',flush=True)
   result=page.evaluate('()=>window.delivery')
   assert result is not None,'No enrollment result'
   if result.get('retry'):
    print('REAL_FIREFOX_RETRY_AVAILABLE_MS',result['ms'],flush=True)
   if 'error' in result:
    print('Browser registration',browser,result['error'],'subscription rejected or timed out',flush=True);sys.exit(2)
   print('REAL_BROWSER_SUBSCRIPTION',browser,flush=True)
   try:
    status,active,_=api('/api/push/device',dict(mode='enable',subscription=result,scope='all'),cookie)
    assert status==200 and active['enabled'],('enable',status)
    local=page.evaluate('''async()=>{
      try{
        const reg=await navigator.serviceWorker.ready;
        await reg.showNotification('Stand local control',{tag:'local-control'});
        return true;
      }catch(e){return false}
    }''')
    print('REAL_LOCAL_SHOW_NOTIFICATION_SUPPORTED',browser,local,flush=True)
    time.sleep(2)
    page.evaluate('''async()=>{const reg=await navigator.serviceWorker.ready;for(const n of await reg.getNotifications())n.close()}''')
    status,ack,_=api('/api/push/test',dict(subscription=result),cookie)
    print('REAL_WEB_PROVIDER_RESPONSE',browser,status,ack.get('accepted'),flush=True)
    assert status==200 and ack['accepted']
    for _ in range(204):
     if page.evaluate("""async()=>window.ack || (await (await navigator.serviceWorker.ready).getNotifications()).some(n=>n.tag==='okta-push-test'&&n.title==='Проверка уведомлений Okta-Desk')"""):
      print('REAL_BROWSER_SHOW_NOTIFICATION_OK',browser,flush=True);break
     time.sleep(.25)
    else:
     history=subprocess.run(['dunstctl','history'],capture_output=True,timeout=4)
     print('REAL_OS_HISTORY_MATCH',browser,'Проверка уведомлений Okta-Desk' in history.stdout.decode(errors='ignore'),flush=True)
     raise RuntimeError('No browser confirmation')
   finally:
    api('/api/push/device',dict(mode='remove',subscription=result),cookie)
    page.evaluate("""async()=>{const reg=await navigator.serviceWorker.ready;for(const n of await reg.getNotifications())n.close();await (await reg.pushManager.getSubscription())?.unsubscribe();await reg.unregister()}""")
    context.close()
    print('WEB_TEST_CLEANED_UP',browser,flush=True)
 finally:
  p.terminate();p.wait(timeout=10)
