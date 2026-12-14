"""Receive the same two synthetic messages in a separate Chrome session."""
import shutil
from pathlib import Path
from playwright.sync_api import sync_playwright
from fixture import api,tmp,threading,os,json,time,http,domain
from urllib.parse import urlsplit
os.umask(0o077)
data=json.loads((tmp/'local.json').read_text())
class Local(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        path=urlsplit(self.path).path
        if path not in ('/','/sw.js','/app-192.png','/desk-badge-96.png','/subscribe.js'):
            self.send_error(404);return
        if path=='/subscribe.js':
            content=Path('candidate/src/client/push-subscription.js').read_bytes(); mime='application/javascript'
        elif path=='/':
            content=b'<body>Web Push</body>';mime='text/html'
        else:
            c=http.client.HTTPConnection('127.0.0.1',14186,timeout=10)
            c.request('GET',path,headers={'Host':domain})
            r=c.getresponse();content=r.read();mime=r.getheader('content-type')
            assert r.status==200
            c.close()
        self.send_response(200);self.send_header('Content-type',mime)
        self.send_header('Content-Length',str(len(content)));self.end_headers();self.wfile.write(content)
    def do_POST(self):
        if self.path!='/api/activity/notifications' or self.headers.get('Origin') not in (origin,None):
            self.send_error(404);return
        size=int(self.headers.get('Content-Length',0));assert 0<size<2048
        response=api('activity/notifications',json.loads(self.rfile.read(size)),data['web'])[0]
        self.send_response(200);self.send_header('Content-type','application/json')
        self.end_headers();self.wfile.write(json.dumps(response).encode())
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Local)
origin='http://127.0.0.1:'+str(server.server_port)
threading.Thread(target=server.serve_forever,daemon=True).start()
with sync_playwright() as pw:
    browser=pw.chromium.launch_persistent_context(str(tmp/'clean-profile'),headless=False,executable_path=shutil.which('google-chrome'),ignore_default_args=['--disable-background-networking'])
    browser.grant_permissions(['notifications'],origin=origin)
    page=browser.pages[0] if browser.pages else browser.new_page()
    page.goto(origin)
    sub=page.evaluate("""async key=>{
      const {notificationWorker,enableDevice}=await import('/subscribe.js');
      const reg=await notificationWorker(navigator.serviceWorker);
      return enableDevice(reg,{publicKey:key},'all',async(path,body)=>{
        if(path!=='push/device'||body.mode!=='enable'||body.scope!=='all')throw Error('Unexpected registration');
        return body.subscription;
      },()=>true)
    }""",data['publicKey'])
    assert urlsplit(sub['endpoint']).hostname=='fcm.googleapis.com' and sub['endpoint'].startswith('https://')
    (tmp/'browser-target').write_text(sub['endpoint'])
    assert api('push/device',dict(mode='enable',subscription=sub,scope='all'),data['web'])[0]['enabled']
    (tmp/'web-ready').touch()
    try:
        for mode in ('awake','asleep'):
            end=time.monotonic()+300
            while time.monotonic()<end:
                notices=page.evaluate("""async()=> (await (await navigator.serviceWorker.ready).getNotifications()).map(n=>({seq:n.data?.seq,title:n.title,body:n.body,tag:n.tag}))""")
                if any(n['title']=='Стенд' and n['body']=='Stand '+mode and n['tag']=='okta-chat-'+str(n['seq']) for n in notices):
                    (tmp/('browser-'+mode)).write_text(str(next(n['seq'] for n in notices if n['body']=='Stand '+mode)))
                    break
                time.sleep(.2)
            else:raise RuntimeError('No verified Web Push received')
    finally:
        api('push/device',dict(mode='remove',subscription=sub),data['web'])
        page.evaluate("""async()=>{const r=await navigator.serviceWorker.ready;for(const n of await r.getNotifications())n.close();await (await r.pushManager.getSubscription())?.unsubscribe();await r.unregister()}""")
        browser.close()
        (tmp/'web-clean').touch()
