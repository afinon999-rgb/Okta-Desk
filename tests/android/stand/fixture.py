"""Loopback-only REG.RU release with two synthetic members and private TLS."""
from pathlib import Path
from urllib.parse import unquote,parse_qs
import hashlib, http.client, http.server, json, os, re, secrets, sqlite3, ssl, subprocess, sys, tarfile, threading, time, xml.etree.ElementTree as ET
os.umask(0o077)
tmp=Path(os.environ['RUNNER_TEMP'])
app=tmp/'stand-kit'
state=tmp/'stand-db'
here=Path(__file__).parent.resolve()
domain='desk.oktabrew.ru'
package='ru.oktabrew.desk.mobile'
def api(path,data=None,cookie=None,native=False):
    headers={'Host':domain,'Content-Type':'application/json'}
    if not native: headers['Origin']='https://'+domain
    if cookie:headers['Cookie']=cookie
    conn=http.client.HTTPConnection('127.0.0.1',14186,timeout=8)
    conn.request('GET' if data is None else 'POST','/api/'+path,None if data is None else json.dumps(data),headers)
    response=conn.getresponse()
    assert response.status==200,(path,response.status)
    result=json.loads(response.read())
    conn.close()
    return result,(response.getheader('set-cookie') or '').split(';')[0]
def start():
    kit=tmp/'Okta-Desk-REG-RU-web116.tar.gz'
    assert hashlib.sha256(kit.read_bytes()).hexdigest()=='5e5cfbaf3962746c58d30807313d792a638d901763a61efc81f6cab8291ad7fe'
    app.mkdir()
    with tarfile.open(kit) as tar:tar.extractall(app,filter='data')
    android=json.loads((tmp/'android.json').read_text())
    pem=subprocess.check_output(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048'],stderr=subprocess.DEVNULL,text=True)
    env=dict(PATH=os.environ['PATH'],TEAM_OWNER_EMAIL='operator@example.invalid',OKTA_DATA_DIR=str(state),OKTA_PUBLIC_ORIGIN='https://'+domain,PORT='14186',
      STAND_TEMP=str(tmp),OKTA_FIREBASE_MESSAGING=json.dumps(dict(android=android,serviceAccount=dict(type='service_account',project_id=android['projectId'],client_email='synthetic@stand.iam.gserviceaccount.com',private_key=pem))))
    pwd=secrets.token_hex(18)
    subprocess.run(['node','dist/reg-ru/fresh.mjs',str(state)],input=pwd,text=True,env=env,cwd=app,check=True,stdout=subprocess.DEVNULL)
    (state/'restore-complete').write_text('synthetic-local\n')
    with sqlite3.connect(state/'desk.sqlite') as db:
        db.execute('pragma foreign_keys=on')
        db.execute("INSERT INTO members(id,name,role,joined_at,home_format,active_format,dual_access,role_confirmed) VALUES('mail:peer','Стенд','manager',?,'brew','brew',1,1)",(int(time.time()*1000),))
        db.execute("INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,approval_status) VALUES('mail:peer','peer@example.invalid','','','','approved')")
        db.execute("INSERT INTO local_accounts(member_id,email,password_hash) SELECT 'mail:peer','peer@example.invalid',password_hash FROM local_accounts WHERE email='operator@example.invalid'")
        assert not db.execute('pragma foreign_key_check').fetchall()
    proc=subprocess.Popen(['node','--import',str(here/'envelope.mjs'),'deploy/reg-ru/server.mjs'],cwd=app,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    (tmp/'worker-pid').write_text(str(proc.pid))
    for _ in range(40):
        try:
            owner,recipient=api('auth/login',dict(email='operator@example.invalid',password=pwd))
            break
        except ConnectionError:time.sleep(.25)
    else: raise RuntimeError('No fixture service')
    _,peer=api('auth/login',dict(email='peer@example.invalid',password=pwd))
    topic=api('direct',dict(person_id=owner['member_id']),peer)[0]['id']
    code=api('push/android',dict(mode='pair'),recipient)[0]['code']
    (tmp/'local.json').write_text(json.dumps(dict(recipient=recipient,peer=peer,topic=topic,code=code)))
    print('OKTA_FIXTURE_SYNTHETIC_ACCOUNTS_READY',flush=True)
def chat_match(fragment,data):
    name,_,query=fragment.partition('?')
    return unquote(name)=='#topics/'+data['topic'] and parse_qs(query)=={'view':['direct'],'message':[str(data['seq'])]}
def tls():
    class Proxy(http.server.BaseHTTPRequestHandler):
        def log_message(self,*a):pass
        def do_POST(self):
            if self.path=='/lab-click' and self.headers.get('Host')==domain:
                size=int(self.headers.get('Content-Length',0))
                assert 0<size<=2048
                if chat_match(self.rfile.read(size).decode(),json.loads((tmp/'local.json').read_text())):
                    (tmp/'route-ok').touch()
                self.send_response(204);self.end_headers();return
            if self.path!='/api/push/android/app' or self.headers.get('Host')!=domain:
                self.send_error(404);return
            size=int(self.headers.get('Content-Length',0))
            assert 0<size<=16384
            body=self.rfile.read(size)
            conn=http.client.HTTPConnection('127.0.0.1',14186,timeout=8)
            conn.request('POST',self.path,body,{k:v for k,v in self.headers.items() if k.lower() not in ('connection','accept-encoding')})
            reply=conn.getresponse()
            content=reply.read()
            conn.close()
            mode=json.loads(body).get('mode')
            if mode in ['review','activate','deliver','presented','reconcile','token']:print('Native request',mode,reply.status,flush=True)
            self.send_response(reply.status)
            self.send_header('Content-Type','application/json')
            self.send_header('Content-Length',str(len(content)))
            self.end_headers();self.wfile.write(content)
        def do_GET(self):
            if self.headers.get('Host')!=domain or self.path.split('?')[0]!='/':
                self.send_error(404);return
            self.send_response(200);self.send_header('Content-Type','text/html')
            self.end_headers();self.wfile.write(b'''<body>Closed stand<script>fetch('/lab-click',{method:'POST',body:location.hash})</script>''')
    httpd=http.server.ThreadingHTTPServer(('127.0.0.1',14443),Proxy)
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(tmp/'site.pem',tmp/'site.key')
    httpd.socket=ctx.wrap_socket(httpd.socket,server_side=True)
    httpd.serve_forever()
def adb(*args,timeout=16):
    out=subprocess.run(['adb',*args],capture_output=True,timeout=timeout)
    if out.returncode:raise RuntimeError('Device command failed: '+args[0])
    return out.stdout.decode(errors='replace')
def tree():
    try:return ET.fromstring(adb('exec-out','uiautomator','dump','/dev/tty').split('</hierarchy>')[0]+'</hierarchy>')
    except Exception:return ET.Element('empty')
def tap(node):
    x,y,a,b=map(int,re.findall('[0-9]+',node.attrib['bounds']))
    adb('shell','input','tap',str((x+a)//2),str((y+b)//2))
def pair(data):
    adb('shell','am','start','-W','-a','android.intent.action.VIEW','-n',package+'/.DeskPushActivity','-d','oktadeskmobile://push/connect','--es','code',data['code'])
    for _ in range(13):
        ui=tree()
        keys=[n.attrib.get('text','') for n in ui.iter('node')]
        for failure in ('Для доставки в APK нужны','Телефон пока не подключился','Сервис уведомлений Android временно недоступен','Срок подключения истёк','Разрешите уведомления','Повторите подключение'):
            if any(failure in v for v in keys):raise RuntimeError(failure)
        if 'Уведомления подключены' in keys:break
        for n in ui.iter('node'):
            if n.attrib.get('resource-id')=='android:id/button1' and n.attrib['text'].lower()=='подключить':
                print('OKTA_NATIVE_CONFIRMATION_SEEN',flush=True)
                tap(n);break
        time.sleep(.5)
    if not api('push/android',dict(mode='status'),data['recipient'])[0]['enabled']:
        raw=adb('logcat','-d','-t','1500')
        for indicator in ['SERVICE_NOT_AVAILABLE','SSLHandshakeException','UnknownHostException','SSLPeerUnverifiedException','SecurityException','MISSING_INSTANCEID_SERVICE','ClassNotFoundException','FirebaseInstallationsException','FIS_AUTH_ERROR','Connection refused','CertPathValidatorException','Default FirebaseApp','RuntimeException','IllegalStateException','FATAL EXCEPTION','Google Play Store is missing']:
            if indicator in raw:print('Device diagnostic',indicator,flush=True)
        raise RuntimeError('No native registration')
    assert api('push/android',dict(mode='preview',enabled=True),data['recipient'])[0]['preview']
    adb('shell','input','keyevent','3')
    print('OKTA_REAL_TOKEN_BOUND',flush=True)
def action(mode,data):
    if mode=='read':
        assert api('activity',cookie=data['recipient'])[0]['launcher_unread']>0
        api('read',dict(topic_id=data['topic'],seq=data['seq']),data['recipient'])
    else:
        saved=api('message',dict(topic_id=data['topic'],body='Stand '+mode,token=secrets.token_hex(16)),data['peer'])[0]
        data['seq']=saved['seq']
        (tmp/'local.json').write_text(json.dumps(data))
    for _ in range(50):
        if (tmp/(mode+'.json')).exists():break
        time.sleep(.2)
    else:raise RuntimeError('Expected test envelope was not created')
    print('OKTA_FIXTURE_ENVELOPE_READY',mode,flush=True)
def verify(mode,data):
    tag='okta.android.'+str(data['seq'])
    def active():
        return any(('|'+package+'|749|'+tag+'|') in row for row in adb('shell','cmd','notification','list').splitlines())
    end=time.time()+255
    if mode=='read':
        while active() and time.time()<end:time.sleep(.5)
        assert not active(),'Read notification was not cleared'
        assert api('activity',cookie=data['recipient'])[0]['launcher_unread']==0
        assert (tmp/'route-ok').is_file(),'Did not reach the exact conversation and message'
        print('OKTA_ANDROID_CLEARED_AFTER_READ',flush=True)
        return
    receipt=json.loads((tmp/(mode+'.json')).read_text())['data']['receipt']
    with sqlite3.connect(state/'desk.sqlite') as db:
        while time.time()<end:
            row=db.execute('SELECT presented_at FROM android_push_receipts WHERE id=?',(receipt,)).fetchone()
            if row and row[0]:break
            time.sleep(.15)
        else:raise RuntimeError('No confirmation from APK')
    end=time.monotonic()+8
    while not active() and time.monotonic()<end:time.sleep(.12)
    time.sleep(.75)
    assert active(),'OS did not retain notification'
    print('OKTA_ANDROID_POSTED',mode,flush=True)
    if mode=='awake':
        with (tmp/'awake.png').open('wb') as f:subprocess.run(['adb','exec-out','screencap','-p'],stdout=f,check=True)
        # Match the tag on this clean AVD, tap the banner before Android removes it.
        assert '320x640' in adb('shell','wm','size')
        adb('shell','input','tap','135','75')
        for _ in range(60):
            if (tmp/'route-ok').is_file():break
            time.sleep(.25)
        print('CLICK_CHAT_ROUTE',(tmp/'route-ok').is_file(),flush=True)
        adb('shell','input','keyevent','3')
        adb('shell','input','keyevent','223')
        time.sleep(2)
        assert 'mWakefulness=Asleep' in adb('shell','dumpsys','power')
        print('OKTA_SCREEN_OFF',flush=True)
if __name__=='__main__':
    cmd=sys.argv[1]
    if cmd=='tls':tls()
    elif cmd=='start':start()
    else:
        data=json.loads((tmp/'local.json').read_text())
        if cmd=='reissue':
            data['code']=api('push/android',dict(mode='pair'),data['recipient'])[0]['code']
            (tmp/'local.json').write_text(json.dumps(data))
        elif cmd=='pair':pair(data)
        elif cmd=='send':action(sys.argv[2],data)
        elif cmd=='verify':verify(sys.argv[2],data)
