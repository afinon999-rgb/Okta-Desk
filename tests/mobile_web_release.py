"""Execute the real fallback controller with synthetic Android surfaces and opaque tags."""
from pathlib import Path
import runpy,tempfile,subprocess
ROOT=Path(__file__).resolve().parents[1]
FILES=runpy.run_path(str(ROOT/'tests/mobile_installer_gate.py'))['FILES'].copy()
FILES['android/content/Context.java']='package android.content;public class Context {public static final int MODE_PRIVATE=0;}'
FILES['android/content/SharedPreferences.java']='''package android.content;public class SharedPreferences {java.util.Map<String,Long> values=new java.util.HashMap<>();public long getLong(String k,long d){return values.getOrDefault(k,d);}public SharedPreferences edit(){return this;}public SharedPreferences putLong(String k,long v){values.put(k,v);return this;}public void apply(){}}'''
FILES['android/app/AlertDialog.java']='''package android.app;public class AlertDialog {public static AlertDialog latest;public interface Click{void click(Object d,int w);}public Click positive,negative;public void dismiss(){}public static class Builder{AlertDialog d=new AlertDialog();public Builder(Object app){}public Builder setTitle(String t){return this;}public Builder setMessage(String s){return this;}public Builder setPositiveButton(String s,Click c){d.positive=c;return this;}public Builder setNegativeButton(String s,Click c){d.negative=c;return this;}public Builder setOnCancelListener(java.util.function.Consumer<Object> c){return this;}public AlertDialog show(){latest=d;return d;}}}'''
FILES['org/json/JSONObject.java']='''package org.json;public class JSONObject {public static java.util.Map<String,JSONObject> registry=new java.util.HashMap<>();public java.util.Map<String,Object> values=new java.util.HashMap<>();public JSONObject(){}public JSONObject(String s){if(!registry.containsKey(s))throw new IllegalArgumentException();values=registry.get(s).values;}public JSONObject put(String k,Object v){values.put(k,v);return this;}public long getLong(String k){return ((Number)values.get(k)).longValue();}public String getString(String k){return (String)values.get(k);}public JSONObject getJSONObject(String k){return (JSONObject)values.get(k);}public JSONObject optJSONObject(String k){return getJSONObject(k);}public String optString(String k){return getString(k);}}'''
FILES['org/json/JSONTokener.java']='package org.json;public class JSONTokener {String raw;public JSONTokener(String s){raw=s;}public Object nextValue(){return raw.substring(1,raw.length()-1);}}'
FILES['android/content/Intent.java']=FILES['android/content/Intent.java'].replace('public Class<?> target;','public Class<?> target;public org.json.JSONObject item;')
FILES['ru/oktabrew/desk/mobile/MobileInstallerActivity.java']='''package ru.oktabrew.desk.mobile;class MobileInstallerActivity {static android.content.Intent metadata(DeskWebActivity app,Class<?> target,org.json.JSONObject item){android.content.Intent i=new android.content.Intent(target);i.item=item;return i;}static org.json.JSONObject metadata(android.content.Intent i){return i.item;}}'''
FILES['ru/oktabrew/desk/mobile/DeskUpdates.java']='package ru.oktabrew.desk.mobile;class DeskUpdates{static long installedCode(DeskWebActivity app){return 15;}}'
FILES['ru/oktabrew/desk/mobile/DeskWebActivity.java']=FILES['ru/oktabrew/desk/mobile/DeskWebActivity.java'].replace('final java.util.Queue', 'android.content.SharedPreferences prefs=new android.content.SharedPreferences();android.content.SharedPreferences getSharedPreferences(String n,int mode){return prefs;}\n final java.util.Queue')
FILES['android/webkit/WebView.java']=FILES['android/webkit/WebView.java'].replace('public void evaluateJavascript(String s,java.util.function.Consumer<String> callback){callback.accept(response);}', '''public java.util.Queue<String> replies=new java.util.LinkedList<>();String current;public void evaluateJavascript(String s,java.util.function.Consumer<String> callback){if(s.startsWith("delete window"))return;if(s.contains("var target=location.origin")){current=replies.isEmpty()?"error":replies.remove();callback.accept("null");}else if(s.contains("return s?s.value"))callback.accept("\\\""+current+"\\\"");else callback.accept(response);}''')
FILES['ru/oktabrew/desk/mobile/WebReleaseTest.java']='''package ru.oktabrew.desk.mobile;import org.json.JSONObject;import android.webkit.WebView;import android.app.AlertDialog;public class WebReleaseTest{
 static JSONObject meta(String hash){return new JSONObject().put("versionCode",16).put("versionName","2.0.4").put("size",100).put("sha256",hash);}
 static void check(boolean value){if(!value)throw new AssertionError();}
 public static void main(String[] args){
 String a="a".repeat(64),b="b".repeat(64);JSONObject.registry.put("one",new JSONObject().put("metadata",meta(a)).put("session",a));JSONObject.registry.put("two",new JSONObject().put("metadata",meta(a)).put("session",b));
 DeskWebActivity app=new DeskWebActivity();WebView web=new WebView();MobileWebRelease flow=new MobileWebRelease(app,web,new MobileUpdateGuard());
 web.replies.add("one");flow.check(false);AlertDialog.latest.negative.click(null,0);web.replies.add("one");AlertDialog old=AlertDialog.latest;flow.check(false);check(AlertDialog.latest==old);
 web.replies.add("one");flow.check(true);web.replies.add("two");AlertDialog.latest.positive.click(null,0);check(app.started==0);
 web.replies.add("one");flow.check(true);web.response="\\\"draft\\\"";web.replies.add("one");AlertDialog.latest.positive.click(null,0);check(app.started==0);
 web.replies.add("one");flow.check(true);web.response="\\\"ready\\\"";web.replies.add("one");web.replies.add("one");AlertDialog.latest.positive.click(null,0);check(app.started==1);
 DeskWebActivity second=new DeskWebActivity();WebView other=new WebView();MobileWebRelease cancelled=new MobileWebRelease(second,other,new MobileUpdateGuard());other.replies.add("one");cancelled.check(true);AlertDialog offer=AlertDialog.latest;cancelled.cancel();other.replies.add("one");offer.positive.click(null,0);check(second.started==0);
 }
}'''
with tempfile.TemporaryDirectory() as temp:
 root=Path(temp)
 for name,text in FILES.items():
  p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text)
 for src in ['android/mobile/MobileWebRelease.java','android/mobile/MobileInstallerGate.java','android/mobile/installer/MobileUpdateGuard.java']:(root/'ru/oktabrew/desk/mobile'/Path(src).name).write_text((ROOT/src).read_text())
 subprocess.run(['java','-m','jdk.compiler/com.sun.tools.javac.Main','-d',str(root),*[str(p) for p in root.rglob('*.java')]],check=True)
 subprocess.run(['java','-cp',str(root),'ru.oktabrew.desk.mobile.WebReleaseTest'],check=True)
print('Real fallback controller deferral, manual retry, session-tag change, draft guard, handoff and cancellation PASS')
