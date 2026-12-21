"""One real, clean Android Chrome navigation with the exact web client module. No Android accounts or keys."""
import json
from check import *
CLIENT=Path(os.environ['GITHUB_WORKSPACE'])/'candidate/src'
class ChromePage(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        path=urlsplit(self.path).path
        if path=='/':
            body=('<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width">'
                  '<title>Mobile QA</title><p>Okta-Desk Mobile</p><a id="open" style="display:block;padding:28px;font-size:26px"></a>'
                  '<script type=module>import {mobileInstallerLink} from "/client/android-client.js";'
                  'const el=document.getElementById("open");el.href=mobileInstallerLink('+json.dumps(record("21"))+');'
                  'el.textContent=el.getAttribute("href")?"Update Mobile":"Unavailable";</script>').encode()
            mime='text/html; charset=utf-8'
        elif path in ['/mobile-install.js','/client/android-client.js']:
            body=(CLIENT/path[1:]).read_bytes()
            mime='application/javascript'
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(body)))
        self.end_headers();self.wfile.write(body)

def drive(server,page):
    assert os.environ.get('GITHUB_REPOSITORY_ID')=='1480515662'
    assert shell('getprop','ro.kernel.qemu')=='1' or shell('getprop','ro.boot.qemu')=='1'
    assert 'package:'+PKG not in shell('pm','list','packages').splitlines()
    adb('reverse','tcp:8443','tcp:'+str(server.server_port))
    adb('reverse','tcp:8765','tcp:'+str(page.server_port))
    assert 'Success' in adb('install','-t','-g','20.apk')
    before=info()
    assert before[0]==20
    assert 'package:com.android.chrome' in shell('pm','list','packages','-e','com.android.chrome')
    def launch():
        shell('am','start','-W','-a','android.intent.action.VIEW','-d',"'http://127.0.0.1:8765/?desk_package=mobile&desk_android=20'",'-p','com.android.chrome')
    launch()
    end=time.monotonic()+80
    clicked=False;reopened=False
    while time.monotonic()<end:
        items=[n for n in nodes() if visible(n) and label(n)]
        def match(pattern, pkg='com.android.chrome'):
            return next((n for n in items if n['package']==pkg and re.fullmatch(pattern,label(n),flags=re.I)),None)
        if match('Загрузить|Скачать',PKG):
            break
        if not clicked and (n:=match('Update Mobile')):
            screen('chrome-01-source')
            tap(n);clicked=True
        elif clicked and (n:=match('Open|Continue|Open app')):
            tap(n)
        elif (n:=match('Use without an account|No thanks|Skip|Not now|Continue without an account|Got it')):
            tap(n)
        elif (n:=match("Don.t allow", "com.google.android.permissioncontroller")):
            tap(n)
        elif not reopened and not clicked and any(n['resource-id'].endswith('/search_box_text') for n in items):
            launch(); reopened=True
        time.sleep(.65)
    assert clicked and server.downloads==0 and info()[0]==20
    consent=button('Загрузить|Скачать',timeout=10)
    screen('chrome-02-app')
    print('PASS real Chrome tap -> native Mobile with matching version, SHA and size, no uncontrolled download')
    tap(consent)
    settings=source_settings()
    assert settings()[0]['checked']=='false'
    screen('chrome-03-source')
    assert server.downloads==1 and not server.bad_headers
    allow_source()
    installer_update_button()
    screen('chrome-04-system-confirm')
    assert server.downloads==1 and info()==before
    tap(button('Cancel|Отмена',OS))
    time.sleep(1)
    assert info()==before
    print('PASS Chrome consent precedes one download, direct source settings then Android confirmation, cancellation kept 20')

ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain('site.pem','site.key')
with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server, ThreadingHTTPServer(('127.0.0.1',0),ChromePage) as page:
    server.socket=ctx.wrap_socket(server.socket,server_side=True)
    server.downloads=server.lookups=0
    server.draft=server.slow=server.offer=server.break_hash=server.bad_headers=False
    server.candidate='21'
    for host in (server,page):threading.Thread(target=host.serve_forever,daemon=True).start()
    try:drive(server,page)
    except Exception:
        screen('failure')
        print('DIAG chrome',server.downloads,server.bad_headers)
        raise
    finally:
        server.shutdown();page.shutdown()
