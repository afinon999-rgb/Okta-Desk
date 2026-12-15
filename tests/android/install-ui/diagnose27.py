"""Only after failed API 27 acceptance: separate temporary loopback diagnostic build.
No source checkout changes, cookies, tokens, exception messages or APK content are logged.
"""
from check import *
import shutil
import tempfile

def main():
    assert os.environ.get('PLATFORM_API')=='27'
    assert os.environ.get('GITHUB_REF')=='refs/heads/qa/mobile-install-dialog'
    assert os.environ.get('GITHUB_REPOSITORY_ID')=='1480515662'
    assert int(shell('getprop','ro.build.version.sdk'))==27
    source=Path(os.environ['GITHUB_WORKSPACE'])/'candidate'

    def edit(path,old,new):
        text=path.read_text()
        if text.count(old)!=1:raise RuntimeError('Diagnostic source boundary changed')
        path.write_text(text.replace(old,new))

    with tempfile.TemporaryDirectory(prefix='diagnostic27-',dir=Path.cwd()) as folder:
        work=Path(folder)
        android=work/'source/android'
        shutil.copytree(source/'android',android,ignore=shutil.ignore_patterns('artifacts'))
        java=android/'src/ru/oktabrew/desk'
        edit(java/'DeskUpdates.java','String who = identity();',
             'String who = identity();\n        android.util.Log.i("OktaInstallerQA", "check foreground="+foreground+" manual="+manual+" identity="+(!who.isEmpty()));')
        edit(java/'DeskUpdates.java','} catch (Exception err) {',
             '} catch (Exception err) {\n                android.util.Log.i("OktaInstallerQA", "release_exception="+err.getClass().getName());')
        edit(java/'DeskNet.java','return CookieManager.getInstance().getCookie(ORIGIN + "/");',
             'String value=CookieManager.getInstance().getCookie(ORIGIN + "/");\n        String plain=CookieManager.getInstance().getCookie("https://"+HOST+"/");\n        android.util.Log.i("OktaInstallerQA", "cookie port="+(value!=null&&!value.isEmpty())+" plain="+(plain!=null&&!plain.isEmpty())+" portHost="+ORIGIN.endsWith(":8443"));\n        return value;')
        edit(java/'DeskWebActivity.java','// Email login can complete in the same document without onPageFinished.',
             '// Email login can complete in the same document without onPageFinished.\n                if("/api/state".equals(req.getUrl().getEncodedPath())) android.util.Log.i("OktaInstallerQA", "state_trigger trusted="+DeskNet.trusted(req.getUrl().toString()));')
        edit(java/'DeskWebActivity.java','CookieManager.getInstance().flush();',
             'CookieManager.getInstance().flush();\n                android.util.Log.i("OktaInstallerQA", "page_finished trusted="+DeskNet.trusted(url));')
        for method in ('onPause','onResume','onStop'):
            edit(java/'DeskWebActivity.java','super.'+method+'();',
                 'android.util.Log.i("OktaInstallerQA", "lifecycle='+method+'");\n        super.'+method+'();')
        unsigned=work/'diagnostic-unsigned.apk'
        with (work/'build.log').open('w') as log:
            sp.run(['python3',str(android/'mobile/build.py'),'--version-name','2.0.3','--version-code','15','--test-ca',str(Path('ca.pem').resolve()),str(unsigned)],stdout=log,stderr=sp.STDOUT,check=True)
        password=work/'password';password.write_text(__import__('secrets').token_hex(24))
        store=work/'temporary.p12';signed=work/'diagnostic.apk'
        sp.run(['keytool','-genkeypair','-alias','diagnostic','-keyalg','RSA','-keysize','3072','-validity','1','-storetype','PKCS12','-keystore',str(store),'-storepass:file',str(password),'-dname','CN=Temporary Diagnostic Only','-noprompt'],stdout=sp.DEVNULL,stderr=sp.DEVNULL,check=True)
        sp.run(['apksigner','sign','--ks',str(store),'--ks-pass','file:'+str(password),'--out',str(signed),str(unsigned)],stdout=sp.DEVNULL,stderr=sp.DEVNULL,check=True)
        password.unlink();store.unlink()
        stop();adb('uninstall',PKG);adb('install','-t','-g',signed)
        ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);ctx.load_cert_chain('site.pem','site.key')
        with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server:
            server.socket=ctx.wrap_socket(server.socket,server_side=True)
            for field in ('downloads','lookups','state_requests','state_valid','release_total','release_unauthorized','session_probes','session_valid','strict_probe_valid','webview_major'):setattr(server,field,0)
            server.draft=server.slow=server.change=server.break_hash=server.bad_headers=False
            server.guards=[];server.proofs=[];server.offer=True;server.candidate='16'
            threading.Thread(target=server.serve_forever,daemon=True).start()
            adb('reverse','tcp:8443','tcp:'+str(server.server_port))
            adb('logcat','-c');launch_webview();time.sleep(10)
            print('DIAG separate-build counters',diagnostic_counts(server))
            try:
                tap(button('Save and retry',timeout=8));time.sleep(5)
                print('DIAG separate-build manual counters',diagnostic_counts(server))
            except Exception as invalid:print('DIAG separate-build manual exception',type(invalid).__name__)
            # Only the exact synthetic diagnostic tag, never a general logcat dump.
            raw=adb('logcat','-d','-v','brief','-s','OktaInstallerQA:I','*:S')
            for line in raw.splitlines():
                message=line.split(': ',1)[-1]
                if re.fullmatch(r'(?:check foreground=(?:true|false) manual=(?:true|false) identity=(?:true|false)|cookie port=(?:true|false) plain=(?:true|false) portHost=(?:true|false)|state_trigger trusted=(?:true|false)|page_finished trusted=(?:true|false)|lifecycle=on(?:Pause|Resume|Stop)|release_exception=[A-Za-z0-9_.$]+)',message):
                    print('DIAG native',message)
            server.shutdown()
        stop();adb('uninstall',PKG)
    print('DIAG diagnostic APK discarded; original acceptance failure unchanged')

if __name__=='__main__':
    try:main()
    except Exception as invalid:print('DIAG procedure exception',type(invalid).__name__)
