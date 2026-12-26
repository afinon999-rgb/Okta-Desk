"""Execute the real generated Mobile19/20/21 installers with synthetic Android, HTTPS and APK boundaries."""
from pathlib import Path
import runpy
import subprocess
import tempfile
import hashlib
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
# Independently generated from 4ed088a:android/mobile/build.py with name 2.0.8.
PINS = {
(12, False): "70f31fac0d3c9f740d13bd24b7a9a67a5bc47eab993f83ddf5877e814d0c6869",
(12, True): "c50ec8ddafe49bdadd0678da6ad9c327b10e194d757a56411a819a85c530fb43",
(13, False): "50dcc96cc7e05518483b8dc6f5545e3e14d155d79d810aa677569e045f3d3548",
(13, True): "b603658fbdc92247eaf5873107182543fdd0661d5087bcb749d555a7bd8cf3a4",
(14, False): "5d39dd7c71af82b18ee6ad20e733a16b605fbab0d8923508d9690bdd0780e1f2",
(14, True): "9787607d12ca87b06de45a4a55b8f27f347581fc518762c8186c9e71b2d30eeb",
(15, False): "e80b62c68a0886573655251f0083a7d60f7c3bc3c1a694e40891781971ecec6b",
(15, True): "d25f626dad968d518543c070260c54b1b1804aff18f45357d9437fb9dba42d04",
(16, False): "d64723f2e298d042acd26fe7723b265215189ed5827af04a19391fd62bd51637",
(16, True): "48710860fabb0a67757d25a1c3262ccf43e6231a31ed1f40356196efcc1cd0ed",
(17, False): "51d76ba764fe4ebab28f71c44f6bdd75245e1ad32b6b1c14be3aa3e956cb41ce",
(17, True): "9558f6cea73f6ffb4f1f8b09359cecade5d036c7dc1a3298399aaef303217d52",
(18, False): "45e7979af36e7bd41c519ff30c9578b9456aa26a34566c1ba89619ae66229d5e",
(18, True): "bbe89e5b4061b4bb08f9532616c5429b81bca16b88ba66fa8f9e4735ecf3a879",
(19, False): "abdb48d8189384fc6ce48100438bdcb8cbd73b1d624f4b6fc9f4569abedfff81",
(19, True): "1c39ff612a45d9aa291c9808ef6bc41be8283f12a11739bab49c605b4dfbdd0b",
}
FILES = {
'android/os/Bundle.java': '''package android.os; public class Bundle extends java.util.HashMap<String,String> {public boolean containsKey(String k){return super.containsKey(k);}public void putString(String k,String v){put(k,v);}public String getString(String k){return get(k);}}''',
'android/os/Build.java': 'package android.os;public class Build {public static class VERSION {public static int SDK_INT=28;}}',
'android/os/SystemClock.java': 'package android.os;public class SystemClock {public static long elapsedRealtime(){return 100;}}',
'android/util/Base64.java': 'package android.util;public class Base64 {public static final int NO_WRAP=2;public static String encodeToString(byte[] b,int flags){return java.util.Base64.getEncoder().encodeToString(b);}}',
'android/net/Uri.java': 'package android.net;public class Uri {public final String value;private Uri(String s){value=s;}public static Uri parse(String s){return new Uri(s);}}',
'android/provider/Settings.java': 'package android.provider;public class Settings {public static final String ACTION_MANAGE_UNKNOWN_APP_SOURCES="settings";}',
'android/content/ClipData.java': 'package android.content;public class ClipData {public static ClipData newRawUri(String s,android.net.Uri u){return new ClipData();}}',
'android/content/Intent.java': '''package android.content;public class Intent {
 public static final String ACTION_VIEW="view";public static final int FLAG_GRANT_READ_URI_PERMISSION=1;public String action,pkg;public android.net.Uri uri;
 java.util.Map<String,Object> extras=new java.util.HashMap<>();public Intent(){}public Intent(Object app,Class<?> c){}public Intent(Intent i){extras.putAll(i.extras);}
 public Intent(String a){action=a;}public Intent(String a,android.net.Uri u){action=a;uri=u;}
 public Intent putExtra(String k,Object v){extras.put(k,v);return this;}public int getIntExtra(String k,int d){return extras.containsKey(k)?((Number)extras.get(k)).intValue():d;}
 public long getLongExtra(String k,long d){return extras.containsKey(k)?((Number)extras.get(k)).longValue():d;}public String getStringExtra(String k){return (String)extras.get(k);}
 public Intent setDataAndType(android.net.Uri u,String s){uri=u;return this;}public Intent setPackage(String p){pkg=p;return this;}public void addFlags(int f){}public void setClipData(ClipData c){}
}''',
'android/content/pm/ApplicationInfo.java': 'package android.content.pm;public class ApplicationInfo {public static final int FLAG_SYSTEM=1,FLAG_UPDATED_SYSTEM_APP=2;public int flags=1;}',
'android/content/pm/ActivityInfo.java': 'package android.content.pm;public class ActivityInfo {public ApplicationInfo applicationInfo=new ApplicationInfo();public String packageName="system.installer";}',
'android/content/pm/ResolveInfo.java': 'package android.content.pm;public class ResolveInfo {public ActivityInfo activityInfo=new ActivityInfo();}',
'android/content/pm/Signature.java': 'package android.content.pm;public class Signature {public byte[] toByteArray(){return new byte[]{1};}}',
'android/content/pm/SigningInfo.java': 'package android.content.pm;public class SigningInfo {public boolean hasMultipleSigners(){return false;}public Signature[] getApkContentsSigners(){return new Signature[]{new Signature()};}}',
'android/content/pm/PackageInfo.java': 'package android.content.pm;public class PackageInfo {public String packageName="ru.oktabrew.desk.mobile",versionName=ru.oktabrew.desk.mobile.InstallerTest.targetName;public int versionCode=ru.oktabrew.desk.mobile.InstallerTest.targetCode;public SigningInfo signingInfo=new SigningInfo();public Signature[] signatures={new Signature()};public long getLongVersionCode(){return versionCode;}}',
'android/content/pm/PackageManager.java': '''package android.content.pm;public class PackageManager {
 public static final int GET_SIGNING_CERTIFICATES=1,GET_SIGNATURES=2,MATCH_DEFAULT_ONLY=3;public boolean allowed;
 public boolean canRequestPackageInstalls(){return allowed;}public PackageInfo getPackageArchiveInfo(String s,int flags){return new PackageInfo();}public PackageInfo getPackageInfo(String s,int flags){PackageInfo p=new PackageInfo();p.versionCode=ru.oktabrew.desk.mobile.InstallerTest.shellCode;p.versionName=ru.oktabrew.desk.mobile.InstallerTest.shellName;return p;}
 public ResolveInfo resolveActivity(android.content.Intent i,int f){return new ResolveInfo();}public java.util.List<ResolveInfo> queryIntentActivities(android.content.Intent i,int f){return java.util.List.of(new ResolveInfo());}
}''',
'android/app/AlertDialog.java': '''package android.app;public class AlertDialog {
 public static java.util.List<String> titles=new java.util.ArrayList<>();public static java.util.Map<String,Listener> positive=new java.util.HashMap<>();public void dismiss(){}public interface Listener {void call(Object d,int w);}public interface Cancel {void call(Object d);}
 public static class Builder {String title;public Builder(Activity a){}public Builder setTitle(String s){title=s;titles.add(s);return this;}public Builder setMessage(String s){return this;}public Builder setPositiveButton(String s,Listener l){positive.put(title,l);return this;}public Builder setNegativeButton(String s,Listener l){return this;}public Builder setOnCancelListener(Cancel l){return this;}public AlertDialog show(){return new AlertDialog();}}
}''',
'android/app/Activity.java': '''package android.app;public class Activity {
 public static java.io.File cache;public boolean finished,destroyed,fast;public final android.content.pm.PackageManager pm=new android.content.pm.PackageManager();
 public final java.util.List<Integer> requests=new java.util.ArrayList<>();public android.content.Intent intent=new android.content.Intent(),last;
 public final java.util.Queue<Runnable> ui=new java.util.concurrent.ConcurrentLinkedQueue<>();
 public void onCreate(android.os.Bundle b){}protected void onResume(){}protected void onPause(){}protected void onStop(){}protected void onDestroy(){destroyed=true;}protected void onActivityResult(int r,int c,android.content.Intent i){}protected void onSaveInstanceState(android.os.Bundle b){}
 public void runOnUiThread(Runnable r){ui.add(r);}public java.io.File getCacheDir(){return cache;}public String getPackageName(){return "ru.oktabrew.desk.mobile";}public android.content.pm.PackageManager getPackageManager(){return pm;}
 public android.content.Intent getIntent(){return intent;}public boolean isFinishing(){return finished;}public boolean isDestroyed(){return destroyed;}public void finish(){finished=true;}
 public void startActivityForResult(android.content.Intent i,int r){last=i;requests.add(r);if(r==2801&&fast){pm.allowed=true;onActivityResult(r,0,null);onResume();}}
 public void startActivity(android.content.Intent i){}public void grantUriPermission(String s,android.net.Uri u,int f){}public void revokeUriPermission(android.net.Uri u,int f){}
}''',
'org/json/JSONObject.java': '''package org.json;public class JSONObject {
 final java.util.Map<String,Object> values=new java.util.HashMap<>();public JSONObject put(String k,Object v){values.put(k,v);return this;}
 public int getInt(String k){return ((Number)values.get(k)).intValue();}public long getLong(String k){return ((Number)values.get(k)).longValue();}public String getString(String k){return (String)values.get(k);}
}''',
'ru/oktabrew/desk/mobile/DeskUpdates.java': 'package ru.oktabrew.desk.mobile;class DeskUpdates {static int installedCode(Object app){return InstallerTest.shellCode;}}',
'ru/oktabrew/desk/mobile/MobileUpdateFiles.java': 'package ru.oktabrew.desk.mobile;class MobileUpdateFiles {static android.net.Uri offer(Object app,java.io.File f){return android.net.Uri.parse("content://owned/update");}static void remove(android.net.Uri u){}}',
'ru/oktabrew/desk/mobile/DeskNet.java': '''package ru.oktabrew.desk.mobile;
class DeskNet {static final String ORIGIN="https://synthetic.invalid";static int downloads,heads;static boolean badHead;static Runnable revoke;
 static final byte[] bytes={1,2,3,4};static String hash()throws Exception{return MobileInstallerActivity.hex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes));}
 static javax.net.ssl.HttpsURLConnection connect(String u,Object session)throws Exception{return new javax.net.ssl.HttpsURLConnection(new java.net.URL(u)){
 public void disconnect(){}public boolean usingProxy(){return false;}public void connect(){}public String getCipherSuite(){return "synthetic";}public java.security.cert.Certificate[] getLocalCertificates(){return null;}public java.security.cert.Certificate[] getServerCertificates(){return null;}
 public int getResponseCode(){if("HEAD".equals(getRequestMethod())){heads++;if(revoke!=null)revoke.run();return badHead?409:200;}downloads++;return 200;}public int getContentLength(){return bytes.length;}
 public String getHeaderField(String key){try{return "sha-256=:"+java.util.Base64.getEncoder().encodeToString(java.security.MessageDigest.getInstance("SHA-256").digest(bytes))+":";}catch(Exception e){throw new RuntimeException(e);}}
 public java.io.InputStream getInputStream(){return new java.io.ByteArrayInputStream(bytes);}
 };}
}''',
'ru/oktabrew/desk/mobile/InstallerTest.java': '''package ru.oktabrew.desk.mobile;
public class InstallerTest {
 public static int shellCode,targetCode;public static String shellName,targetName;
 static void check(boolean b,String m){if(!b)throw new AssertionError(m);}
 static Object field(Object o,String name)throws Exception{var f=o.getClass().getDeclaredField(name);f.setAccessible(true);return f.get(o);}
 static void drain(MobileInstallerActivity a)throws Exception{long end=System.currentTimeMillis()+3000;do{Runnable r;while((r=a.ui.poll())!=null)r.run();if(!(boolean)field(a,"working")){while((r=a.ui.poll())!=null)r.run();return;}Thread.sleep(1);}while(System.currentTimeMillis()<end);throw new AssertionError("worker stalled");}
 static MobileInstallerActivity fresh()throws Exception{
  DeskNet.downloads=0;DeskNet.heads=0;DeskNet.badHead=false;DeskNet.revoke=null;android.app.AlertDialog.titles.clear();android.app.AlertDialog.positive.clear();
  var a=new MobileInstallerActivity();a.intent=MobileInstallerActivity.metadata(a,MobileInstallerActivity.class,new org.json.JSONObject().put("versionCode",targetCode).put("versionName",targetName).put("sha256",DeskNet.hash()).put("size",4));return a;
 }
 static void start(MobileInstallerActivity a)throws Exception{a.onCreate(null);a.onResume();drain(a);}
 static void settings(MobileInstallerActivity a){check(a.requests.equals(java.util.List.of(2801)),"expected immediate settings once");check(a.last.uri.value.equals("package:ru.oktabrew.desk.mobile"),"wrong settings target");check(!android.app.AlertDialog.titles.contains("Разрешите установку обновления"),"extra settings dialog");}
 public static void main(String[] args)throws Exception{
  android.app.Activity.cache=new java.io.File(args[0]);shellCode=Integer.parseInt(args[1]);shellName=args[2];targetCode=Integer.parseInt(args[3]);targetName=args[4];
  var a=fresh();a.pm.allowed=true;start(a);a.onResume();drain(a);
  check(a.requests.equals(java.util.List.of(2802)),"granted permission must immediately launch exactly one installer");
  check(a.last.pkg.equals("system.installer")&&DeskNet.downloads==1&&DeskNet.heads==0,"granted handoff target/download");a.onDestroy();
  if(shellCode==19){
   a=fresh();start(a);check(a.requests.isEmpty(),"Mobile19 must wait for its separate permission button");
   var button=android.app.AlertDialog.positive.get("Разрешите установку обновления");check(button!=null,"Mobile19 permission button missing");
   button.call(null,0);check(a.requests.equals(java.util.List.of(2801)),"Mobile19 button must open settings once");
   a.onPause();a.pm.allowed=true;a.onActivityResult(2801,0,null);a.onResume();drain(a);
   check(a.requests.equals(java.util.List.of(2801,2802))&&DeskNet.downloads==1&&DeskNet.heads==1,"Mobile19 permission return lost or redownload");a.onDestroy();return;
  }
  a=fresh();start(a);settings(a);check(DeskNet.downloads==1,"initial download count");
  a.onPause();a.onActivityResult(2801,0,null);a.onResume();drain(a);check(a.finished,"denied permission must terminate");check(a.requests.size()==1&&DeskNet.downloads==1,"denial loop/download");a.onDestroy();
  a=fresh();a.fast=true;start(a);drain(a);check(a.requests.equals(java.util.List.of(2801,2802)),"fast permission return lost recheck");check(DeskNet.downloads==1&&DeskNet.heads==1,"fast return repeated download");check(a.last.pkg.equals("system.installer"),"non-system install handler");a.onActivityResult(2802,0,null);check(a.finished,"installer cancel not finished");a.onDestroy();
  a=fresh();start(a);settings(a);a.onPause();a.pm.allowed=true;a.onActivityResult(2801,0,null);a.onResume();drain(a);check(a.requests.equals(java.util.List.of(2801,2802)),"granted permission missing install");check(DeskNet.downloads==1&&DeskNet.heads==1,"permission recheck skipped or redownload");a.onDestroy();
  a=fresh();start(a);var state=new android.os.Bundle();a.onSaveInstanceState(state);a.onDestroy();check(state.containsKey("installer-checkpoint"),"checkpoint missing");var restored=new MobileInstallerActivity();restored.intent=a.intent;restored.pm.allowed=true;restored.onCreate(state);restored.onResume();drain(restored);check(restored.requests.equals(java.util.List.of(2802))&&DeskNet.downloads==1,"recreation redownload or missed install");restored.onDestroy();
  a=fresh();start(a);a.onPause();DeskNet.badHead=true;a.pm.allowed=true;a.onActivityResult(2801,0,null);a.onResume();drain(a);check(a.requests.size()==1,"changed HEAD accepted");a.onDestroy();
  a=fresh();start(a);a.onPause();a.pm.allowed=true;final var revoked=a;DeskNet.revoke=()->revoked.pm.allowed=false;a.onActivityResult(2801,0,null);a.onResume();drain(a);check(a.finished&&a.requests.size()==1&&DeskNet.downloads==1,"revoked permission reopened settings");a.onDestroy();
  android.os.Build.VERSION.SDK_INT=25;a=fresh();start(a);check(a.requests.equals(java.util.List.of(2802))&&DeskNet.downloads==1,"pre26 install required settings");a.onDestroy();
 }
}''',
}

prepare = runpy.run_path(str(ROOT / 'android/mobile/build.py'))['prepare']
with tempfile.TemporaryDirectory() as work:
    root = Path(work)
    ca = root / 'synthetic.pem'
    ca.write_text('-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n')
    for (code, testing), expected in PINS.items():
        source = root / (str(code) + str(testing)); source.mkdir()
        prepare(source, '2.0.8', code, ca if testing else None)
        digest = hashlib.sha256()
        for file in sorted(p for p in source.rglob('*') if p.is_file()):
            digest.update(file.relative_to(source).as_posix().encode() + b'\0' + hashlib.sha256(file.read_bytes()).digest())
        assert digest.hexdigest() == expected, (code, testing, digest.hexdigest())
    source = root / '20'; source.mkdir()
    prepare(source, '2.0.8', 20, None)
    # Only the versioned installer differs from generation 19 when version inputs match.
    old = root / '19same'; old.mkdir(); prepare(old, '2.0.8', 19, None)
    for file in old.rglob('*'):
        name = file.relative_to(old)
        if file.is_file() and str(name) not in ('AndroidManifest.xml', 'src/ru/oktabrew/desk/mobile/MobileInstallerActivity.java'):
            assert file.read_bytes() == (source / name).read_bytes(), name
    # 22 is synthetic offer metadata only: no Mobile22 source or APK is generated.
    for shell_code, shell_name, target_code, target_name in [(20,'2.0.8',21,'2.0.9'), (21,'2.0.9',22,'2.0.10'), (19,'2.0.7',21,'2.0.9')]:
        generated = root / ('shell-' + str(shell_code)); generated.mkdir()
        prepare(generated, shell_name, shell_code, None)
        manifest = ET.parse(generated / 'AndroidManifest.xml').getroot()
        android = '{http://schemas.android.com/apk/res/android}'
        java = generated / 'src/ru/oktabrew/desk/mobile'
        if shell_code == 21:
            # Native insets and the handoff survive the notification overlay.
            assert (java / 'MobileInstallerActivity.java').read_bytes() == (source / 'src/ru/oktabrew/desk/mobile/MobileInstallerActivity.java').read_bytes()
            web = (java / 'DeskWebActivity.java').read_text()
            for inherited in ('statusInset = systemBars.top; navigationInset = systemBars.bottom;',
                              'view.setPadding(bars.left, bars.top, bars.right, bars.bottom);',
                              'bounds.bottom - navigationInset'):
                assert inherited in web, inherited
        harness = root / ('harness-' + str(shell_code))
        for name, text in FILES.items():
            path = harness / name; path.parent.mkdir(parents=True, exist_ok=True); path.write_text(text)
        for name in ('MobileInstallerActivity', 'MobileInstallerCheckpoint'):
            (harness / 'ru/oktabrew/desk/mobile' / (name + '.java')).write_bytes((java / (name + '.java')).read_bytes())
        subprocess.run(['java', '-m', 'jdk.compiler/com.sun.tools.javac.Main', '-d', str(harness), *[str(p) for p in harness.rglob('*.java')]], check=True)
        cache = root / ('cache-' + str(shell_code)); cache.mkdir()
        subprocess.run(['java', '-cp', str(harness), 'ru.oktabrew.desk.mobile.InstallerTest', str(cache), manifest.get(android + 'versionCode'), manifest.get(android + 'versionName'), str(target_code), target_name], check=True)
print('Mobile20/21 real installer handoff, synthetic Mobile19→21, native insets and generated bytes 12–19 passed')
