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
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET

PKG = 'ru.oktabrew.desk.mobile'
OUT = Path(os.environ['RUNNER_TEMP']) / 'installer-ui'
PAYLOAD = {name: Path(name+'.apk').read_bytes() for name in ('16','different')}
WEB = b'''<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<h1>Isolated update check</h1>
<a style="display:block;padding:18px" onclick="window.hasDraft=false" href="/android/check-update">Save and retry</a>
<script>window.hasDraft=false;
window.oktaMobileUpdateStatus = () => {
    fetch('/guard/'+(window.hasDraft?'draft':'ready'));
    return window.hasDraft?'draft':'ready';
};
const v=Number((/OktaDesk\\/(\\d+)/.exec(navigator.userAgent)||[])[1]);
if(v===14)localStorage.setItem("sample","saved");
fetch('/session-probe');
if(window.qaStateProbe)fetch('/api/state',{credentials:'same-origin'}).then(function(response){
    if(!response.ok)throw new Error('synthetic session unavailable');
    return response.json();
});
fetch('/proof/'+v+'/'+(localStorage.getItem('sample')==='saved'?'yes':'no'));
</script>'''

def record(name):
    raw = PAYLOAD[name]
    return dict(versionCode=16, versionName='2.0.4', size=len(raw), sha256=hashlib.sha256(raw).hexdigest())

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
            body=WEB.replace(b"<script>window.hasDraft=false",b"<script>window.hasDraft=true") if self.server.draft else WEB
            if os.environ.get('PLATFORM_API')=='27':
                body=body.replace(b'<script>window.hasDraft=',b'<script>window.qaStateProbe=true;window.hasDraft=')
            cookies=['__Host-okta-desk=fixture; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600']
            if os.environ.get('PLATFORM_API')=='27':
                cookies.append('__Host-qa-strict=fixture; Path=/; Secure; HttpOnly; SameSite=Strict')
            return self.reply(body,'text/html; charset=utf-8',headers={'Set-Cookie':cookies})
        if path=='/api/state':
            self.server.state_requests+=1
            valid='__Host-okta-desk=fixture' in self.headers.get('Cookie','')
            self.server.state_valid+=int(valid)
            return self.reply(json.dumps({'viewer':{'staff_access':True}}).encode() if valid else b'{}',status=200 if valid else 401)
        if path=='/session-probe':
            self.server.session_probes+=1
            cookie=self.headers.get('Cookie','')
            self.server.session_valid+=int('__Host-okta-desk=fixture' in cookie)
            self.server.strict_probe_valid+=int('__Host-qa-strict=fixture' in cookie)
            major=re.search(r'Chrome/([0-9]+)',self.headers.get('User-Agent',''))
            if major:self.server.webview_major=int(major[1])
            return self.reply(b'{}')
        if path.startswith('/guard/'):
            self.server.guards.append(path)
            return self.reply(b'{}')
        if path.startswith('/proof/'):
            self.server.proofs.append(path)
            return self.reply(b'{}')
        if path=='/api/mobile/release/mobile':
            self.server.release_total+=1
            if '__Host-okta-desk=fixture' not in self.headers.get('Cookie',''):
                self.server.release_unauthorized+=1
                return self.reply(b'{}',status=401)
            self.server.lookups+=1
            meta=record('16')
            if self.server.change:
                meta.update(versionCode=17,versionName='2.0.5')
            if not self.server.offer:
                meta.update(versionCode=14,versionName='2.0.2')
            headers={}
            if self.headers.get('X-Okta-Mobile-Session')=='1':
                # Match the production domain separation without exposing a session value.
                identity=b'fixture-changed' if getattr(self.server,'session_change',False) else b'fixture'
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
                'Content-Disposition':'attachment; filename="Okta-Desk-2.0.4.apk"'})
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
        '-d','oktadeskmobile://update/mobile','-p',PKG,'--ei','versionCode',16,'--es','versionName','2.0.4',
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
                session_probes=server.session_probes,session_valid=server.session_valid,
                old_strict_valid=server.strict_probe_valid,webview_major=server.webview_major)

def allow_source():
    print('DIAG permission before PID',process_ids())
    tap(button('Настройки|Открыть настройки|Разрешить'))
    def settings():
        ui=nodes()
        return [n for n in ui if n['package']=='com.android.settings' and n.get('checkable')=='true' and visible(n)]
    wait_for(lambda:len(settings())==1,'Expected source-specific Android setting')
    values=settings()
    assert len(values)==1 and values[0]['checked']=='false'
    tap(values[0])
    wait_for(lambda:any(n['checked']=='true' for n in settings()),'Android did not record source consent')
    shell('input','keyevent','KEYCODE_BACK')
    print('DIAG permission returned PID',process_ids())

OS=r'com\.(?:android|google\.android)\.(?:packageinstaller|permissioncontroller)'

def installer_update_button(timeout=34):
    sdk=int(shell('getprop','ro.build.version.sdk'))
    if sdk not in (27,30):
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
def automatic_offer(server):
    try:return button('Обновить')
    except RuntimeError:
        if os.environ.get('PLATFORM_API')=='27':
            # This diagnostic runs only after automatic acceptance has failed. Never
            # click Update or Later, and never convert a manual success into PASS.
            print('DIAG automatic offer failed',diagnostic_counts(server))
            try:
                tap(button('Save and retry',timeout=8))
                end=time.monotonic()+8
                classes=set()
                while time.monotonic()<end:
                    for node in nodes():
                        if node.get('package')!=PKG:continue
                        value=label(node)
                        if value=='Обновить':classes.add('manual-offer')
                        elif 'Войдите в рабочий аккаунт' in value:classes.add('native-session-unavailable')
                        elif 'Не удалось проверить' in value:classes.add('native-check-error')
                    time.sleep(.3)
                print('DIAG manual check classes',sorted(classes))
                print('DIAG manual counters',diagnostic_counts(server))
            except Exception as invalid:
                print('DIAG manual check exception',type(invalid).__name__)
        raise

def test(server):
    assert os.environ.get('GITHUB_REPOSITORY_ID')=='1480515662'
    assert shell('getprop','ro.kernel.qemu')=='1' or shell('getprop','ro.boot.qemu')=='1'
    assert 'package:'+PKG not in shell('pm','list','packages').splitlines()
    adb('reverse','tcp:8443','tcp:'+str(server.server_port))
    assert 'Success' in adb('install','-t','-g','14.apk')
    launch_webview()
    wait_for(lambda:'/proof/14/yes' in server.proofs,'No build 14 seed',65)
    time.sleep(4)
    stop()
    before=info()
    assert before[0]==14
    assert 'Success' in adb('install','-r','-t','-g','15.apk')
    assert info()==(15,*before[1:])
    launch_webview()
    wait_for(lambda:'/proof/15/yes' in server.proofs,'No build 15 preference',65)
    stop()
    print('PASS 14 => 15, UID, first install time and synthetic preference preserved')
    start=server.downloads
    server.slow=True
    launch_external('16')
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
    for candidate,damage in [('different',False),('16',True)]:
        server.candidate=candidate
        server.break_hash=damage
        start=server.downloads
        launch_external(candidate)
        tap(button('Загрузить|Скачать'))
        retry=button('Повторить')
        assert server.downloads==start+1 and info()[0]==15
        screen('02-rejected-'+candidate)
        stop()
        print('PASS rejected '+('changed bytes' if damage else 'different certificate'))
    server.break_hash=False
    server.candidate='16'
    start=server.downloads
    launch_external('16')
    server.slow=True
    server.loading_delay=8
    tap(button('Загрузить|Скачать'))
    wait_for(lambda:server.downloads>start,'No download after confirmation')
    button('Загружаем обновление…',timeout=12)
    screen('02-loading')
    server.loading_delay=0
    server.slow=False
    button('Настройки|Открыть настройки|Разрешить')
    screen('03-source')
    print('DIAG denied settings before PID',process_ids())
    tap(button('Настройки'))
    wait_for(lambda:any(n['package']=='com.android.settings' and n.get('checkable')=='true' for n in nodes()),'Android source settings not visible')
    shell('input','keyevent','KEYCODE_BACK')
    retry=button('Повторить')
    print('DIAG denied settings returned PID',process_ids())
    assert server.downloads==start+1 and info()[0]==15
    screen('03-denied')
    tap(retry)
    print('PASS returning without consent keeps version 15 and allows retry')
    allow_source()
    installer_update_button()
    screen('04-android-confirm')
    assert server.downloads==start+1 and info()[0]==15
    tap(button('Cancel|Отмена',OS))
    time.sleep(1)
    assert info()==(15,*before[1:])
    stop()
    print('PASS system update opened automatically after source consent, one download; cancel kept version 15')
    server.offer=True
    start=server.downloads
    server.draft=True
    launch_webview()
    tap(automatic_offer(server))
    wait_for(lambda:'/guard/draft' in server.guards,'No WebView draft check after tapping update')
    time.sleep(1)
    assert server.downloads==start and info()==(15,*before[1:])
    print('PASS draft present: no APK download')
    server.draft=False
    tap(button('Save and retry'))
    update=button('Обновить')
    server.change=True
    previous=server.lookups
    tap(update)
    wait_for(lambda:server.lookups>previous,'No second check of release metadata after approval')
    time.sleep(1)
    assert server.downloads==start and info()==(15,*before[1:])
    print('PASS manual retry in same WebView after draft; changed offer did not download')
    server.change=False
    if os.environ.get('PLATFORM_API')=='27':
        tap(button('Save and retry'))
        update=button('Обновить')
        server.session_change=True
        previous=server.lookups
        tap(update)
        wait_for(lambda:server.lookups>previous,'No session recheck after approving fallback offer')
        time.sleep(1)
        assert server.downloads==start and info()==(15,*before[1:])
        print('PASS old WebView changed session tag rejected without downloading')
        server.session_change=False
    tap(button('Save and retry'))
    update=button('Обновить')
    screen('05-webview')
    tap(update)
    wait_for(lambda:server.downloads>start,'No download from WebView after explicit confirmation',35)
    time.sleep(1.0)
    accept=installer_update_button()
    assert server.downloads==start+1 and info()[0]==15 and '/guard/ready' in server.guards
    screen('06-android-confirm')
    print('PASS WebView guarded update opened Android confirmation directly')
    tap(accept)
    wait_for(lambda:info()[0]==16,'Android update did not finish',80)
    assert info()==(16,*before[1:]) and not server.bad_headers
    print('PASS 15 => 16 via Android confirmation, UID and first install time preserved, cookie-free APK retrieval')

if __name__=='__main__':
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain('site.pem','site.key')
    with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server:
        server.socket=ctx.wrap_socket(server.socket,server_side=True)
        server.downloads=server.lookups=0
        server.state_requests=server.state_valid=0
        server.release_total=server.release_unauthorized=0
        server.session_probes=server.session_valid=server.strict_probe_valid=0
        server.webview_major=0
        server.draft=server.slow=False
        server.guards=[]
        server.change=False
        server.proofs=[]
        server.offer=server.break_hash=server.bad_headers=False
        server.candidate='16'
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
