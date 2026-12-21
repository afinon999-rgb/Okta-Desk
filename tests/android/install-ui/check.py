"""One disposable Android emulator, synthetic accounts, a loopback server and throwaway signatures."""
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import ssl
import subprocess as sp
import threading
import time
from urllib.parse import parse_qs, urlsplit
import xml.etree.ElementTree as ET

PKG = 'ru.oktabrew.desk.mobile'
OUT = Path(os.environ['RUNNER_TEMP']) / 'installer-ui'
FIXTURE_MARK = 'mobile20-loopback-26a33d5'
PAYLOAD = {name: Path(name+'.apk').read_bytes() for name in ('21','different')}
WEB = b'''<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<h1>Isolated update check</h1>
<a style="display:block;padding:18px" onclick="window.hasDraft=false" href="/android/check-update">Save and retry</a>
<button style="display:block;padding:18px" onclick="fetch('/api/qa/fallback',{credentials:'same-origin'}).then(r=>{if(!r.ok)throw Error();location.reload();})">Use fallback session</button>
<script>window.hasDraft=false;window.qaFixture='mobile20-loopback-26a33d5';
window.oktaMobileUpdateStatus = () => {
    fetch('/guard/'+(window.hasDraft?'draft':'ready'));
    return window.hasDraft?'draft':'ready';
};
const v=Number((/OktaDesk\\/(\\d+)/.exec(navigator.userAgent)||[])[1]);
if(v===19)localStorage.setItem("sample","saved");
fetch('/session-probe');
fetch('/api/state',{credentials:'same-origin'}).then(function(response){
    if(!response.ok)throw new Error('synthetic session unavailable');
    return response.json();
});
fetch('/proof/'+v+'/'+(localStorage.getItem('sample')==='saved'?'yes':'no')+'?fixture='+encodeURIComponent(window.qaFixture));
</script>'''

def record(name):
    raw = PAYLOAD[name]
    return dict(versionCode=21, versionName='2.0.9', size=len(raw), sha256=hashlib.sha256(raw).hexdigest())

def session_cookies(fallback):
    if not fallback:return ['__Host-okta-desk=fixture; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600']
    # __Host cookies cannot be scoped. Use a separate __Secure test cookie at /api
    # and remove the root cookie before the document reload triggers /api/state.
    return ['__Host-okta-desk=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
            '__Secure-qa-session=fixture; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=3600']

def valid_session(server,headers):
    expected='__Secure-qa-session=fixture' if server.fallback else '__Host-okta-desk=fixture'
    return expected in [item.strip() for item in headers.get('Cookie','').split(';')]

class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def reply(self, body, mime='application/json', status=200, headers=None):
        self.send_response(status)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','private, no-store')
        for k,v in (headers or {}).items():
            for value in (v if isinstance(v,list) else [v]):
                self.send_header(k,value)
        self.end_headers()
        if self.command == 'GET':
            self.wfile.write(body)
    def do_HEAD(self):
        self.do_GET()
    def do_GET(self):
        path=urlsplit(self.path).path
        if path=='/':
            match=re.search(r'(?:^|\s)OktaDesk/([0-9]+)(?:\s|$)',self.headers.get('User-Agent',''))
            self.server.web_loads.append({'build':int(match[1]) if match else 0,
                'mobile':'OktaDeskMobile' in self.headers.get('User-Agent',''),
                'host':self.headers.get('Host','')})
            body=WEB.replace(b"<script>window.hasDraft=false",b"<script>window.hasDraft=true") if self.server.draft else WEB
            cookies=session_cookies(self.server.fallback)
            return self.reply(body,'text/html; charset=utf-8',headers={'Set-Cookie':cookies})
        if path=='/api/qa/fallback':
            if not valid_session(self.server,self.headers):return self.reply(b'{}',status=401)
            self.server.fallback=True
            self.server.fallback_native_start=self.server.release_untagged
            return self.reply(b'{}',headers={'Set-Cookie':session_cookies(True)})
        if path=='/api/state':
            self.server.state_requests+=1
            valid=valid_session(self.server,self.headers)
            self.server.state_valid+=int(valid)
            return self.reply(json.dumps({'viewer':{'staff_access':True}}).encode() if valid else b'{}',status=200 if valid else 401)
        if path=='/session-probe':
            self.server.session_probes+=1
            cookie=self.headers.get('Cookie','')
            if self.server.fallback:
                self.server.root_probes+=1
                self.server.root_cookie_leaks+=int(bool(cookie))
            major=re.search(r'Chrome/([0-9]+)',self.headers.get('User-Agent',''))
            if major:self.server.webview_major=int(major[1])
            return self.reply(b'{}')
        if path.startswith('/guard/'):
            self.server.guards.append(path)
            return self.reply(b'{}')
        if path.startswith('/proof/'):
            self.server.proofs.append(path)
            proof=re.fullmatch(r'/proof/([0-9]+)/(yes|no)',path)
            agent=re.search(r'(?:^|\s)OktaDesk/([0-9]+)(?:\s|$)',self.headers.get('User-Agent',''))
            self.server.proof_records.append({'build':int(proof[1]) if proof else 0,
                'retained':bool(proof and proof[2]=='yes'),
                'client_build':int(agent[1]) if agent else 0,
                'fixture':parse_qs(urlsplit(self.path).query).get('fixture',[]),
                'host':self.headers.get('Host','')})
            return self.reply(b'{}')
        if path=='/api/mobile/release/mobile':
            self.server.release_total+=1
            tagged=self.headers.get('X-Okta-Mobile-Session')=='1'
            if not tagged:self.server.release_untagged+=1
            if self.server.fallback and not tagged:
                return self.reply(b'{}',status=401)
            if not valid_session(self.server,self.headers):
                self.server.release_unauthorized+=1
                return self.reply(b'{}',status=401)
            self.server.lookups+=1
            self.server.release_tagged+=int(tagged)
            meta=record('21')
            if self.server.change:
                meta.update(versionCode=22,versionName='2.0.10')
            if not self.server.offer:
                meta.update(versionCode=19,versionName='2.0.7')
            headers={}
            if self.headers.get('X-Okta-Mobile-Session')=='1':
                # Match the production domain separation without exposing a session value.
                changed=getattr(self.server,'session_change',False)
                self.server.session_changed_reads+=int(changed)
                identity=b'fixture-changed' if changed else b'fixture'
                digest=hashlib.sha256(identity).hexdigest().encode()
                headers['X-Okta-Mobile-Session']=hashlib.sha256(b'okta/mobile-webview-release-session/v1\0'+digest).hexdigest()
            return self.reply(json.dumps(meta).encode(),headers=headers)
        if path=='/download/android/mobile.apk':
            if self.headers.get('Cookie') or self.headers.get('Authorization'):
                self.server.bad_headers=True
                return self.reply(b'{}',status=403)
            if self.server.slow and self.command=='HEAD':
                time.sleep(2)
            raw=PAYLOAD[self.server.candidate]
            digest=base64.b64encode(hashlib.sha256(raw).digest()).decode()
            if self.command=='GET':
                self.server.downloads+=1
                if self.server.slow:
                    time.sleep(getattr(self.server,'loading_delay',0) or 2)
                if self.server.break_hash:raw=raw[:-1]+bytes([raw[-1]^1])
            return self.reply(raw,'application/vnd.android.package-archive',headers={
                'Content-Digest':'sha-256=:'+digest+':',
                'Content-Disposition':'attachment; filename="Okta-Desk-2.0.9.apk"'})
        self.reply(b'{}',status=404)

def adb(*args, binary=False):
    data=sp.check_output(['adb','-s','emulator-5554',*map(str,args)],timeout=100)
    return data if binary else data.decode(errors='replace').strip()

def shell(*args):return adb('shell',*args)
def screen(name):
    raw=adb('exec-out','screencap','-p',binary=True)
    if raw.startswith(b'\x89PNG'):
        (OUT/(name+'.png')).write_bytes(raw)
def info():
    data=shell('dumpsys','package',PKG)
    def get(p):
        match=re.search(p,data)
        assert match,p
        return match[1]
    return int(get(r'versionCode=(\d+)')),get(r'\b(?:appId|userId)=(\d+)'),get(r'firstInstallTime=([^\r\n]+)')
def wait_for(predicate, description, timeout=40):
    until=time.monotonic()+timeout
    while time.monotonic()<until:
        if predicate():return
        time.sleep(.4)
    raise RuntimeError(description)
def nodes():
    path='/data/local/tmp/okta-ui.xml'
    try:
        result=shell('uiautomator','dump',path)
    except sp.CalledProcessError as e:
        # Activity transitions on some AVDs can kill a dump, not the app.
        # Read again until the caller's deadline; never replay a tap here.
        if e.returncode!=137:raise
        print('INFO UI hierarchy not available during a transition')
        return []
    if 'dumped to' not in result.lower():
        return []
    raw=adb('exec-out','cat',path)
    if '<?xml' not in raw or '</hierarchy>' not in raw:return []
    data=raw[raw.index('<?xml'):raw.index('</hierarchy>')+len('</hierarchy>')]
    return [n.attrib for n in ET.fromstring(data).iter('node')]
def visible(n):
    return n.get('enabled')=='true' and n.get('bounds') not in ('[0,0][0,0]',None)
def label(n):return (n.get('text') or n.get('content-desc','')).strip()
def button(pattern,package=PKG,timeout=34):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        for n in nodes():
            if visible(n) and re.fullmatch(package,n['package']) and re.fullmatch(pattern,label(n),flags=re.I):
                return n
        time.sleep(.25)
    raise RuntimeError('No control '+pattern+' in '+package)
def tap(n):
    a,b,c,d=map(int,re.findall(r'\d+',n['bounds']))
    assert a<c and b<d
    shell('input','tap',(a+c)//2,(b+d)//2)
def launch_external(name):
    item=record(name)
    result=shell('am','start','-W','-a','android.intent.action.VIEW','-c','android.intent.category.BROWSABLE',
        '-d','oktadeskmobile://update/mobile','-p',PKG,'--ei','versionCode',21,'--es','versionName','2.0.9',
        '--el','size',item['size'],'--es','sha256',item['sha256'])
    assert 'Error:' not in result and 'Status: ok' in result, 'Cannot open test APK link'
def launch_webview():
    shell('am','start','-W','-n',PKG+'/.DeskActivity')
def stop():
    shell('am','force-stop',PKG)
def process_ids():
    try:return [int(value) for value in shell('pidof',PKG).split() if value.isdigit()]
    except sp.CalledProcessError:return []

def diagnostic_counts(server):
    return dict(downloads=server.downloads,state_requests=server.state_requests,state_valid=server.state_valid,release_requests=server.release_total,
                release_unauthorized=server.release_unauthorized,release_valid=server.lookups,
                session_probes=server.session_probes,root_cookie_leaks=server.root_cookie_leaks,
                fallback_reads=server.release_tagged,native_reads=server.release_untagged,changed_session_reads=server.session_changed_reads,webview_major=server.webview_major,
                webview_loads=server.web_loads,proofs=server.proof_records)

def source_settings():
    def settings():
        ui=nodes()
        assert not any(n.get('package')==PKG and label(n)=='Разрешите установку обновления' for n in ui), 'Extra app window before source settings'
        return [n for n in ui if n['package']=='com.android.settings' and n.get('checkable')=='true' and visible(n)]
    wait_for(lambda:len(settings())==1,'Expected immediate source-specific Android setting')
    assert any(n.get('package')=='com.android.settings' and label(n)=='Okta-Desk · Тест' for n in nodes()), 'Settings are not for the synthetic Mobile package'
    return settings

def allow_source():
    settings=source_settings()
    values=settings()
    assert len(values)==1 and values[0]['checked']=='false'
    tap(values[0])
    wait_for(lambda:any(n['checked']=='true' for n in settings()),'Android did not record source consent')
    shell('input','keyevent','KEYCODE_BACK')

OS=r'com\.(?:android|google\.android)\.(?:packageinstaller|permissioncontroller)'

def installer_update_button(timeout=34):
    sdk=int(shell('getprop','ro.build.version.sdk'))
    if sdk != 30:
        return button('Update|Обновить',OS,timeout)
    # Old Android can label an in-place upgrade "Install". Accept that label only
    # from the preinstalled OS package installer, never from our app or a browser.
    assert str(sdk)==os.environ.get('PLATFORM_API')
    packageinstaller=r'com\.(?:android|google\.android)\.packageinstaller'
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        for node in nodes():
            if not visible(node):continue
            package=node.get('package','')
            if re.fullmatch(OS,package) and re.fullmatch('Update|Обновить',label(node),flags=re.I):
                return node
            if re.fullmatch(packageinstaller,package) and re.fullmatch('Install|Установить',label(node),flags=re.I):
                path=shell('pm','path',package)
                assert re.fullmatch(r'package:/(?:system|product|system_ext|apex)/[^\r\n]+',path), 'Installer is not a preinstalled system package'
                return node
        time.sleep(.25)
    raise RuntimeError('No system installer update confirmation')
def focus_component():
    report=shell('dumpsys','window')
    match=re.search(r'mCurrentFocus=Window\{[^\r\n]*?\s([A-Za-z0-9._]+/[A-Za-z0-9._$]+)',report)
    return match[1] if match else ''

def finish_system_install():
    # versionCode can change while InstallSuccess is still in front of our app.
    # Wait for the real OS completion control and dismiss it before any launch.
    button('App installed[.!]?|Приложение установлено[.!]?|Установлено[.!]?',OS,timeout=80)
    done=button('Done|Готово',OS,timeout=80)
    assert info()[0]==21, 'System completion did not install build 21'
    screen('07-system-installed')
    tap(done)
    def closed():
        current=focus_component()
        return bool(current) and not re.fullmatch(OS+r'/.*',current)
    wait_for(closed,'System installer did not close after its Done control',40)

def verify_updated_webview(server):
    first_load=len(server.web_loads)
    first_proof=len(server.proof_records)
    stop()
    result=shell('am','start','-W','-n',PKG+'/.DeskActivity')
    assert 'Error:' not in result and 'Status: ok' in result, 'Updated build launch failed'
    wait_for(lambda:focus_component() in (PKG+'/.DeskWebActivity',PKG+'/'+PKG+'.DeskWebActivity'),
        'Updated build did not put DeskWebActivity in the foreground',65)
    wait_for(lambda:any(row['build']==21 for row in server.web_loads[first_load:]),
        'Updated build 21 did not request the loopback document',65)
    loads=[row for row in server.web_loads[first_load:] if row['build']==21]
    assert all(row['mobile'] and row['host']=='localhost:8443' for row in loads), 'Updated build loaded an unexpected test origin or shell'
    wait_for(lambda:any(row['build']==21 for row in server.proof_records[first_proof:]),
        'Updated build 21 reached loopback but did not call /proof/21',65)
    proofs=[row for row in server.proof_records[first_proof:] if row['build']==21]
    assert all(row['client_build']==21 and row['fixture']==[FIXTURE_MARK] and row['host']=='localhost:8443' for row in proofs), 'Build 21 proof did not come from the expected loopback test page'
    assert all(row['retained'] for row in proofs), 'Updated build 21 called /proof/21/no: synthetic preference was lost'
    version=shell('dumpsys','package',PKG)
    assert re.search(r'\bversionName=2\.0\.9(?:\s|$)',version), 'Updated test package has an unexpected version name'
    screen('08-updated-webview')
    print('PASS build 21 foreground WebView loaded the exact loopback fixture and returned retained preference proof')

def assert_fallback(server):
    assert server.state_valid>0, 'WebView did not request authenticated /api/state'
    assert server.release_tagged>0, 'No MobileWebRelease metadata request with X-Okta-Mobile-Session'
    assert server.release_untagged==server.fallback_native_start, 'Unexpected DeskNet.release() path instead of fallback'
    assert server.root_probes>0, 'No root probe after switching to scoped session'
    assert server.root_cookie_leaks==0, 'Scoped session became visible at the native root URL'

def automatic_offer(server):
    offer=button('Обновить')
    if server.fallback:assert_fallback(server)
    else:assert server.release_untagged>0 and server.release_tagged==0, 'Expected ordinary native metadata path'
    return offer

def test(server):
    assert os.environ.get('GITHUB_REPOSITORY_ID')=='1480515662'
    assert shell('getprop','ro.kernel.qemu')=='1' or shell('getprop','ro.boot.qemu')=='1'
    assert 'package:'+PKG not in shell('pm','list','packages').splitlines()
    adb('reverse','tcp:8443','tcp:'+str(server.server_port))
    assert 'Success' in adb('install','-t','-g','19.apk')
    launch_webview()
    wait_for(lambda:'/proof/19/yes' in server.proofs,'No build 19 seed',65)
    time.sleep(4)
    stop()
    before=info()
    assert before[0]==19
    assert 'Success' in adb('install','-r','-t','-g','20.apk')
    assert info()==(20,*before[1:])
    launch_webview()
    wait_for(lambda:'/proof/20/yes' in server.proofs,'No build 20 preference',65)
    stop()
    print('PASS 19 => 20, UID, first install time and synthetic preference preserved')
    start=server.downloads
    server.slow=True
    launch_external('21')
    time.sleep(.30)
    screen('00-checking')
    button_load=button('Загрузить|Скачать')
    screen('01-review')
    assert server.downloads==start
    tap(button('Отмена|Позже'))
    time.sleep(1)
    assert server.downloads==start
    print('PASS external metadata cannot start a download without consent')
    server.slow=False
    for candidate,damage in [('different',False),('21',True)]:
        server.candidate=candidate
        server.break_hash=damage
        start=server.downloads
        launch_external(candidate)
        tap(button('Загрузить|Скачать'))
        retry=button('Повторить')
        assert server.downloads==start+1 and info()[0]==20
        screen('02-rejected-'+candidate)
        stop()
        print('PASS rejected '+('changed bytes' if damage else 'different certificate'))
    server.break_hash=False
    server.candidate='21'
    start=server.downloads
    launch_external('21')
    server.slow=True
    server.loading_delay=8
    tap(button('Загрузить|Скачать'))
    wait_for(lambda:server.downloads>start,'No download after confirmation')
    button('Загружаем обновление…',timeout=12)
    screen('02-loading')
    server.loading_delay=0
    server.slow=False
    settings=source_settings()
    assert settings()[0]['checked']=='false'
    screen('03-source')
    shell('input','keyevent','KEYCODE_BACK')
    wait_for(lambda:not any(n.get('package')=='com.android.settings' for n in nodes()),'Denied source permission did not return')
    time.sleep(2)
    assert server.downloads==start+1 and info()[0]==20
    assert not any(n.get('package')==PKG and re.fullmatch('Настройки|Повторить',label(n)) for n in nodes()), 'Denied source permission looped into another app prompt'
    screen('03-denied')
    stop()
    print('PASS returning without consent ends the attempt without a loop or another download')
    start=server.downloads
    launch_external('21')
    assert server.downloads==start
    tap(button('Загрузить|Скачать'))
    allow_source()
    installer_update_button()
    screen('04-android-confirm')
    assert server.downloads==start+1 and info()[0]==20
    tap(button('Cancel|Отмена',OS))
    time.sleep(1)
    assert info()==(20,*before[1:])
    stop()
    print('PASS new explicit attempt downloads once, source consent opens Android confirmation directly, cancel kept version 20')
    server.offer=True
    start=server.downloads
    server.draft=True
    launch_webview()
    tap(automatic_offer(server))
    wait_for(lambda:'/guard/draft' in server.guards,'No WebView draft check after tapping update')
    time.sleep(1)
    assert server.downloads==start and info()==(20,*before[1:])
    print('PASS draft present: no APK download')
    server.draft=False
    tap(button('Save and retry'))
    update=button('Обновить')
    server.change=True
    previous=server.release_untagged
    tap(update)
    wait_for(lambda:server.release_untagged>previous,'No ordinary native recheck of release metadata after approval')
    assert server.release_tagged==0, 'Native gate unexpectedly used fallback'
    time.sleep(1)
    assert server.downloads==start and info()==(20,*before[1:])
    print('PASS manual retry in same WebView after draft; changed offer did not download')
    server.change=False
    tap(button('Save and retry'))
    tap(button('Обновить'))
    wait_for(lambda:server.downloads>start,'No ordinary native guarded download',35)
    installer_update_button()
    assert server.downloads==start+1 and info()==(20,*before[1:])
    assert server.release_tagged==0 and server.release_untagged>0
    tap(button('Cancel|Отмена',OS))
    time.sleep(1)
    assert info()==(20,*before[1:])
    print('PASS ordinary native cookie gate opens system confirmation once, cancellation keeps 20')
    start=server.downloads
    server.draft=True
    previous_state=server.state_valid
    previous_fallback=server.release_tagged
    tap(button('Use fallback session'))
    wait_for(lambda:server.fallback and server.state_valid>previous_state and server.release_tagged>previous_fallback and server.root_probes>0,'Automatic fallback did not run after scoped-session reload and /api/state',65)
    assert_fallback(server)
    previous_guards=len(server.guards)
    tap(automatic_offer(server))
    wait_for(lambda:'/guard/draft' in server.guards[previous_guards:],'No fallback draft check')
    time.sleep(1)
    assert server.downloads==start and info()==(20,*before[1:])
    print('PASS proven fallback rejects draft without downloading')
    server.draft=False
    tap(button('Save and retry'))
    update=button('Обновить')
    server.change=True
    previous=server.release_tagged
    tap(update)
    wait_for(lambda:server.release_tagged>previous,'No fallback metadata recheck')
    assert_fallback(server)
    time.sleep(1)
    assert server.downloads==start and info()==(20,*before[1:])
    server.change=False
    print('PASS proven fallback rejects changed release without downloading')
    tap(button('Save and retry'))
    update=button('Обновить')
    server.session_change=True
    previous_changed=server.session_changed_reads
    previous=server.release_tagged
    tap(update)
    wait_for(lambda:server.release_tagged>previous and server.session_changed_reads>previous_changed,'No tagged session recheck after approving fallback offer')
    assert_fallback(server)
    time.sleep(1)
    assert server.downloads==start and info()==(20,*before[1:])
    print('PASS proven fallback X-Okta-Mobile-Session recheck rejects changed session tag without downloading')
    server.session_change=False

    tap(button('Save and retry'))
    update=button('Обновить')
    screen('05-webview')
    tap(update)
    wait_for(lambda:server.downloads>start,'No download from WebView after explicit confirmation',35)
    time.sleep(1.0)
    accept=installer_update_button()
    assert server.downloads==start+1 and info()[0]==20 and '/guard/ready' in server.guards
    assert_fallback(server)
    screen('06-android-confirm')
    print('PASS WebView guarded update opened Android confirmation directly')
    tap(accept)
    wait_for(lambda:info()[0]==21,'Android update did not finish',80)
    assert info()==(21,*before[1:]) and not server.bad_headers
    server.offer=False
    finish_system_install()
    verify_updated_webview(server)
    assert info()==(21,*before[1:]) and server.downloads==start+1 and not server.bad_headers
    assert_fallback(server)
    print('PASS 20 => 21 via Android confirmation, UID, first install time and synthetic preference preserved, cookie-free APK retrieval')

def initialize_fixture(server):
    server.downloads=server.lookups=0
    server.state_requests=server.state_valid=0
    server.release_total=server.release_unauthorized=0
    server.session_probes=server.root_cookie_leaks=server.session_changed_reads=0
    server.release_tagged=server.release_untagged=0
    server.fallback=False
    server.fallback_native_start=server.root_probes=0
    server.webview_major=0
    server.draft=server.slow=False
    server.guards=[]
    server.change=False
    server.proofs=[]
    server.web_loads=[]
    server.proof_records=[]
    server.offer=server.break_hash=server.bad_headers=False
    server.candidate='21'

if __name__=='__main__':
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain('site.pem','site.key')
    with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server:
        server.socket=ctx.wrap_socket(server.socket,server_side=True)
        initialize_fixture(server)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            test(server)
            print('DIAG final counters',diagnostic_counts(server))
        except Exception:
            screen('failure')
            print('WINDOW',[line.strip() for line in shell('dumpsys','window').splitlines() if 'mCurrentFocus=' in line][:1])
            print('DIAG counters',diagnostic_counts(server))
            print('UI',[(n['package'],label(n)[:120]) for n in nodes() if label(n) and (n['package']==PKG or re.fullmatch(OS,n['package']) or n['package']=='com.android.settings')][-12:])
            raise
        finally:server.shutdown()
