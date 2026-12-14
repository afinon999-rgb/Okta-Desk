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
  results=[];completed=threading.Event()
  firefox_landing='''<meta charset=utf-8><body>Web push stand<script>
  (async()=>{
    let step='register',raised=false;
    const lab=async (action,data={})=>{const r=await fetch('/lab',{method:'POST',body:JSON.stringify({action,...data})});if(!r.ok)throw Error('lab')};
    try {
      await lab('progress',{step});
      navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.kind==='okta-push-test')raised=true});
      await navigator.serviceWorker.register('/sw.js');const reg=await navigator.serviceWorker.ready;
      step='permission';await lab('progress',{step});if(Notification.permission!=='granted')throw Error('permission');
      step='subscribe';await lab('progress',{step});
      const key='VAPID_KEY';
      const {enableDevice}=await import('/subscribe.js');
      let subscription;
      const start=performance.now();
      try{
        subscription=await enableDevice(reg,{publicKey:key},'all',async (path,body)=>{
          if(path!=='push/device'||body.mode!=='enable')throw Error('unexpected endpoint');
          return body.subscription;
        },()=>true);
      }catch(e){
        if(e.message.includes('Попробуйте включить их ещё раз.')){
          await lab('recovered',{duration:Math.round(performance.now()-start),timeout:e.name==='TimeoutError'});
        }
        throw e
      }
      step='provider';await lab('subscribe',{subscription});
      step='receive';
      for(let i=0;i<120&&!raised;i++){
        raised=(await reg.getNotifications()).some(n=>n.tag==='okta-push-test'&&n.title==='Проверка уведомлений Okta-Desk');
        if(!raised)await new Promise(r=>setTimeout(r,250))
      }
      if(!raised)throw Error('timeout');
      await lab('received',{subscription});step='cleanup';
      for(const n of await reg.getNotifications())n.close();
      await (await reg.pushManager.getSubscription())?.unsubscribe();await reg.unregister();await lab('done')
    }catch(e){await lab('error',{step,error:e.name})}
  })()</script>'''.replace('VAPID_KEY',vapid[0]).encode()
  class Test(http.server.BaseHTTPRequestHandler):
   def do_POST(self):
    if self.path!='/lab' or self.headers.get('Origin')!=origin or browser!='firefox':
     self.send_error(404);return
    size=int(self.headers.get('Content-Length',0))
    assert 0<size<=8192
    event=json.loads(self.rfile.read(size))
    if event['action']=='progress' and event['step'] in ['permission','register','subscribe']:
     print('Browser registration',browser,event['step'],flush=True)
    if event['action']=='recovered':
     assert type(event['duration'])==int and 0<=event['duration']<=27000
     print('REAL_FIREFOX_RETRY_AVAILABLE_MS',event['duration'],'timeout' if event['timeout'] else 'abort',flush=True)
    if event['action']=='subscribe':
     sub=event['subscription']
     print('REAL_BROWSER_SUBSCRIPTION',browser,flush=True)
     status,active,_=api('/api/push/device',dict(mode='enable',subscription=sub,scope='all'),cookie)
     assert status==200 and active['enabled'],('enable',status)
     status,ack,_=api('/api/push/test',dict(subscription=sub),cookie)
     print('REAL_WEB_PROVIDER_RESPONSE',browser,status,ack.get('accepted'),flush=True)
     assert status==200 and ack['accepted']
     results.append('accepted')
    elif event['action']=='received':
     assert results==['accepted']
     print('REAL_BROWSER_SHOW_NOTIFICATION_OK',browser,flush=True)
     api('/api/push/device',dict(mode='remove',subscription=event['subscription']),cookie)
     results.append('received')
    elif event['action'] in ('error','done'):
     if event['action']=='error':
      print('Failed at stage',event.get('step') if event.get('step') in ['register','permission','subscribe','provider','receive','cleanup'] else '?',str(event.get('error'))[:38] if event.get('error') in ['AbortError','TypeError','SecurityError','NotAllowedError','Error','TimeoutError'] else '?',flush=True)
     results.append(event['action']);completed.set()
    self.send_response(204);self.end_headers()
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
    else:content=firefox_landing if browser=='firefox' else b'<body>Web Push lab</body>';mime='text/html'
    self.send_response(200);self.send_header('Content-type',mime);self.send_header('Content-Length',str(len(content)));self.end_headers()
    self.wfile.write(content)
   def log_message(self,*a):pass
  server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Test)
  threading.Thread(target=server.serve_forever,daemon=True).start()
  origin='http://127.0.0.1:'+str(server.server_port)
  if browser=='firefox':
   profile=Path.cwd()/'stand-browser-profile'
   profile.mkdir()
   prefs={'permissions.default.desktop-notification':1,'dom.push.enabled':True,'dom.push.connection.enabled':True,
          'dom.push.requestTimeout':30000,'dom.push.serverURL':'wss://push.services.mozilla.com/','dom.webnotifications.enabled':True,'dom.serviceWorkers.enabled':True,
          'browser.shell.checkDefaultBrowser':False,'browser.startup.homepage_override.mstone':'ignore',
          'browser.aboutwelcome.enabled':False,'datareporting.policy.dataSubmissionEnabled':False}
   (profile/'user.js').write_text(''.join(f'user_pref("{k}", {json.dumps(v)});\n' for k,v in prefs.items()))
   firefox=subprocess.Popen(['firefox','--no-remote','--profile',str(profile),origin],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
   try:
    for _ in range(82):
     if completed.wait(1):break
     assert firefox.poll() is None,('Browser exit',firefox.returncode)
    assert results==['accepted','received','done'],results
    print('WEB_TEST_CLEANED_UP',browser,flush=True)
   finally:
    firefox.terminate();firefox.wait(timeout=8);shutil.rmtree(profile,ignore_errors=True)
   sys.exit(0)
  with sync_playwright() as pw:
   args={'headless':False,'timeout':16000}
   if browser=='chromium':args.update(executable_path=shutil.which('google-chrome') or shutil.which('chromium'),ignore_default_args=['--disable-background-networking'])
   print("Launch browser",browser,flush=True)
   context=getattr(pw,browser).launch_persistent_context(str(t/'browser'),**args)
   print("Launched",flush=True)
   context.grant_permissions(['notifications'],origin=origin)
   page=context.pages[0] if context.pages else context.new_page()
   page.goto(origin)
   print('Subscribe',flush=True)
   page.evaluate("""()=>{window.ack=false;navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.kind==='okta-push-test')window.ack=true})}""")
   result=page.evaluate("""async key=>{
     try {
       await navigator.serviceWorker.register('/sw.js');const reg=await navigator.serviceWorker.ready;
       const app=Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
       const result=await Promise.race([reg.pushManager.subscribe({applicationServerKey:app,userVisibleOnly:true}),new Promise((res,rej)=>setTimeout(()=>rej(Error('timeout')),49000))]);
       return result.toJSON();
     } catch(e){return {error:e.name,type:String(e.message).split(' ').slice(0,5).join(' ')}}
    }""",vapid[0])
   if 'error' in result:
    print('Browser registration',browser,result['error'],'subscription rejected or timed out',flush=True);sys.exit(2)
   print('REAL_BROWSER_SUBSCRIPTION',browser,flush=True)
   try:
    status,active,_=api('/api/push/device',dict(mode='enable',subscription=result,scope='all'),cookie)
    assert status==200 and active['enabled'],('enable',status)
    status,ack,_=api('/api/push/test',dict(subscription=result),cookie)
    print('REAL_WEB_PROVIDER_RESPONSE',browser,status,ack.get('accepted'),flush=True)
    assert status==200 and ack['accepted']
    for _ in range(80):
     if page.evaluate("""async()=>window.ack || (await (await navigator.serviceWorker.ready).getNotifications()).some(n=>n.tag==='okta-push-test'&&n.title==='Проверка уведомлений Okta-Desk')"""):
      print('REAL_BROWSER_SHOW_NOTIFICATION_OK',browser,flush=True);break
     time.sleep(.25)
    else:raise RuntimeError('No browser notification')
   finally:
    api('/api/push/device',dict(mode='remove',subscription=result),cookie)
    page.evaluate("""async()=>{const reg=await navigator.serviceWorker.ready;for(const n of await reg.getNotifications())n.close();await (await reg.pushManager.getSubscription())?.unsubscribe();await reg.unregister()}""")
    context.close()
    print('WEB_TEST_CLEANED_UP',browser,flush=True)
 finally:
  p.terminate();p.wait(timeout=10)
