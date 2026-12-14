"""Run the real Mobile 15 gate/guard against a deterministic synthetic Android surface."""
from pathlib import Path
import subprocess
import tempfile
ROOT=Path(__file__).resolve().parents[1]
FILES={
'android/os/SystemClock.java':'package android.os; public class SystemClock {public static long now; public static long uptimeMillis(){return now;}}',
'android/view/View.java':'package android.view; public class View {public static final int VISIBLE=0;}',
'android/content/Intent.java':'package android.content; public class Intent {public static final String ACTION_VIEW="view"; public Class<?> target; public Intent(Class<?> c){target=c;} public Intent setAction(String s){return this;} public Intent setData(android.net.Uri u){return this;}}',
'android/net/Uri.java':'package android.net; public class Uri {public static Uri parse(String s){return new Uri();}}',
'android/webkit/WebView.java':'''package android.webkit;
public class WebView {public String url="https://desk.test/",response="\\\"ready\\\""; public boolean shown=true;
 public java.util.Queue<Runnable> queue=new java.util.concurrent.ConcurrentLinkedQueue<>();
 public String getUrl(){return url;} public boolean isShown(){return shown;} public int getWindowVisibility(){return shown?0:8;}
 public void postDelayed(Runnable r,long ms){queue.add(r);}
 public void evaluateJavascript(String s,java.util.function.Consumer<String> callback){callback.accept(response);}
}''',
'org/json/JSONObject.java':'''package org.json; public class JSONObject {
 public java.util.Map<String,Object> values=new java.util.HashMap<>();
 public JSONObject put(String k,Object v){values.put(k,v);return this;}
 public long getLong(String k){return ((Number)values.get(k)).longValue();}
 public String getString(String k){return (String)values.get(k);}
}''',
'ru/oktabrew/desk/mobile/DeskNet.java':'''package ru.oktabrew.desk.mobile; import org.json.JSONObject;
class DeskNet {static String session="one";static JSONObject item;static String session(){return session;}static JSONObject release(){return item;}}''',
'ru/oktabrew/desk/mobile/DeskWebActivity.java':'''package ru.oktabrew.desk.mobile;
class DeskWebActivity {boolean foreground=true,focus=true,dead;int started;Class<?> target;String notice="";
 final java.util.Queue<Runnable> ui=new java.util.concurrent.ConcurrentLinkedQueue<>();
 boolean trustedPage(){return true;}boolean installerForeground(){return foreground;}boolean hasWindowFocus(){return focus;}
 boolean isFinishing(){return dead;}boolean isDestroyed(){return dead;}
 void runOnUiThread(Runnable r){ui.add(r);}void notice(String s){notice=s;}
 void startActivity(android.content.Intent i){started++;target=i.target;}
}''',
'ru/oktabrew/desk/mobile/MobileInstallerActivity.java':'''package ru.oktabrew.desk.mobile;class MobileInstallerActivity {
 static android.content.Intent metadata(DeskWebActivity app,Class<?> target,org.json.JSONObject item){return new android.content.Intent(target);}}''',
'ru/oktabrew/desk/mobile/MobileUpdateActivity.java':'package ru.oktabrew.desk.mobile;class MobileUpdateActivity {}',
'ru/oktabrew/desk/mobile/GateTest.java':'''package ru.oktabrew.desk.mobile;
import org.json.JSONObject;import android.webkit.WebView;
public class GateTest {
 static JSONObject item(String hash){return new JSONObject().put("versionCode",16).put("versionName","2.0.4").put("size",100).put("sha256",hash);}
 static void check(boolean test,String message){if(!test)throw new AssertionError(message);}
 static void metadata(DeskWebActivity app)throws Exception {long end=System.currentTimeMillis()+2000;while(app.ui.isEmpty()&&System.currentTimeMillis()<end)Thread.sleep(1);check(!app.ui.isEmpty(),"metadata result missing");app.ui.remove().run();}
 public static void main(String[]args)throws Exception {
  DeskNet.item=item("a");DeskWebActivity app=new DeskWebActivity();WebView web=new WebView();MobileInstallerGate gate=new MobileInstallerGate();MobileUpdateGuard guard=new MobileUpdateGuard();
  app.focus=false;gate.open(app,web,guard,item("a"));metadata(app);check(app.started==0,"launched without focus");
  app.focus=true;web.queue.remove().run();check(app.started==1,"lost tap during focus recovery");
  app=new DeskWebActivity();web=new WebView();gate=new MobileInstallerGate();guard=new MobileUpdateGuard();
  web.response="\\\"draft\\\"";gate.open(app,web,guard,item("a"));metadata(app);check(app.started==0,"draft launched");
  web.response="\\\"ready\\\"";gate.open(app,web,guard,item("a"));metadata(app);check(app.started==1,"draft blocked retry forever");
  app=new DeskWebActivity();web=new WebView();gate=new MobileInstallerGate();guard=new MobileUpdateGuard();
  gate.open(app,web,guard,item("different"));metadata(app);check(app.started==0&&app.notice.contains("изменилась"),"changed offer accepted");
  gate.open(app,web,guard,item("a"));metadata(app);check(app.started==1,"changed offer blocked next approved offer");
  app=new DeskWebActivity();web=new WebView();gate=new MobileInstallerGate();guard=new MobileUpdateGuard();
  gate.open(app,web,guard,null);metadata(app);check(app.target==MobileUpdateActivity.class,"unapproved link bypassed native confirmation");
  app=new DeskWebActivity();web=new WebView();gate=new MobileInstallerGate();guard=new MobileUpdateGuard();
  gate.open(app,web,guard,item("a"));gate.cancel();metadata(app);check(app.started==0,"cancelled request launched");
  app=new DeskWebActivity();web=new WebView();gate=new MobileInstallerGate();guard=new MobileUpdateGuard();
  gate.open(app,web,guard,item("a"));DeskNet.session="two";metadata(app);check(app.started==0,"other session launched");DeskNet.session="one";
  app=new DeskWebActivity();web=new WebView();gate=new MobileInstallerGate();guard=new MobileUpdateGuard();
  app.focus=false;gate.open(app,web,guard,item("a"));metadata(app);android.os.SystemClock.now=6000;web.queue.remove().run();check(app.started==0&&app.notice.contains("повторите"),"focus timeout did not release tap");
 }
}'''
}
with tempfile.TemporaryDirectory() as temp:
 root=Path(temp)
 for name,text in FILES.items():
  file=root/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_text(text)
 for source in ['android/mobile/MobileInstallerGate.java','android/mobile/installer/MobileUpdateGuard.java']:
  (root/'ru/oktabrew/desk/mobile'/Path(source).name).write_text((ROOT/source).read_text())
 subprocess.run(['java','-m','jdk.compiler/com.sun.tools.javac.Main','-d',str(root),*[str(p) for p in root.rglob('*.java')]],check=True)
 subprocess.run(['java','-cp',str(root),'ru.oktabrew.desk.mobile.GateTest'],check=True)
print('Real Mobile 15 gate focus, metadata, cancellation and retry scenarios passed')
