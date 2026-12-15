package ru.oktabrew.desk.mobile;

import android.app.AlertDialog;
import android.content.Context;
import android.os.SystemClock;
import android.webkit.WebView;
import android.view.View;
import org.json.JSONObject;
import org.json.JSONTokener;
import java.util.UUID;

// Only the fixed same-origin metadata request runs in the WebView. No cookie or account crosses JS.
final class MobileWebRelease {
    private final DeskWebActivity app;
    private final WebView web;
    private final MobileUpdateGuard guard;
    private int generation;
    private boolean pending;
    private long checked;
    private String slot;
    private AlertDialog dialog;

    MobileWebRelease(DeskWebActivity app, WebView web, MobileUpdateGuard guard) {
        this.app=app; this.web=web; this.guard=guard;
    }
    void cancel() {
        generation++; pending=false;
        clearSlot();
        if(dialog!=null){dialog.dismiss();dialog=null;}
        checked=0;
    }
    private boolean active(int ticket,String page) {
        return ticket==generation&&!app.isFinishing()&&!app.isDestroyed()&&app.installerForeground()
                &&app.trustedPage()&&web.isShown()&&web.getWindowVisibility()==View.VISIBLE&&page.equals(web.getUrl());
    }
    void check(boolean manual) {
        if(pending||dialog!=null||!app.installerForeground()||!app.trustedPage())return;
        checked=SystemClock.uptimeMillis(); pending=true;
        int ticket=++generation;String page=web.getUrl();
        read(ticket,page, item -> {
            pending=false;
            try {
                JSONObject meta=item.getJSONObject("metadata");
                if(meta.getLong("versionCode")<=DeskUpdates.installedCode(app)){if(manual)app.notice("Установлена актуальная версия Okta-Desk.");return;}
                String identity=item.getString("session")+"/"+meta.getLong("versionCode");
                long until=app.getSharedPreferences("mobile-web-release",Context.MODE_PRIVATE).getLong(identity,0);
                if(!manual&&until>System.currentTimeMillis())return;
                waitFocus(ticket,page,SystemClock.uptimeMillis()+5000,()->offer(ticket,page,item,identity));
            } catch(Exception invalid){fail(manual);}
        },()->{pending=false;fail(manual);});
    }
    private void offer(int ticket,String page,JSONObject approved,String identity) {
        if(!active(ticket,page))return;
        JSONObject meta=approved.optJSONObject("metadata");
        dialog=new AlertDialog.Builder(app).setTitle("Доступно обновление")
            .setMessage("Okta-Desk Mobile "+meta.optString("versionName")+". После загрузки Android попросит подтвердить обновление.")
            .setNegativeButton("Позже",(d,w)->later(identity))
            .setOnCancelListener(d->later(identity))
            .setPositiveButton("Обновить",(d,w)->{dialog=null;begin(ticket,page,approved);}).show();
    }
    private void later(String identity) {
        app.getSharedPreferences("mobile-web-release",Context.MODE_PRIVATE).edit()
            .putLong(identity,System.currentTimeMillis()+86400000L).apply();
        dialog=null;
    }
    private void begin(int ticket,String page,JSONObject approved) {
        if(pending||!active(ticket,page))return;
        pending=true;
        web.postDelayed(()->{if(pending&&ticket==generation){cancel();fail(true);}},30000);
        read(ticket,page, current -> {
            if(!same(approved,current)){pending=false;fail(true);return;}
            waitFocus(ticket,page,SystemClock.uptimeMillis()+5000,()->guard.open(app,web,()->{
                waitFocus(ticket,page,SystemClock.uptimeMillis()+5000,()->read(ticket,page, last -> {
                    pending=false;
                    if(!same(approved,last)||!app.hasWindowFocus()){fail(true);return;}
                    {
                        try {
                            generation++;
                            app.startActivity(MobileInstallerActivity.metadata(app,MobileInstallerActivity.class,last.getJSONObject("metadata")));
                        } catch(Exception invalid){fail(true);}
                    }
                },()->{pending=false;fail(true);}));
            },()->{if(ticket==generation)pending=false;}));
        },()->{pending=false;fail(true);});
    }
    private boolean same(JSONObject a,JSONObject b) {
        try{return a.getString("session").equals(b.getString("session"))
                &&MobileInstallerGate.sameRelease(a.getJSONObject("metadata"),b.getJSONObject("metadata"));}
        catch(Exception invalid){return false;}
    }
    private interface Result {void receive(JSONObject value);}
    private void read(int ticket,String page,Result result,Runnable failed) {
        if(!active(ticket,page)){if(ticket==generation){pending=false;checked=0;}return;}
        clearSlot();
        String key="__oktaRelease"+UUID.randomUUID().toString().replace("-","");slot=key;
        String script="(function(){var s={value:null};window['"+key+"']=s;var target=location.origin+'/api/mobile/release/mobile';"
            +"fetch(target,{method:'GET',redirect:'error',credentials:'same-origin',cache:'no-store',headers:{'X-Okta-Mobile-Session':'1'}})"
            +".then(function(r){if(!r.ok||r.url!==target||r.type!=='basic')throw Error();var tag=r.headers.get('X-Okta-Mobile-Session');"
            +"return r.json().then(function(b){if(!/^[a-f0-9]{64}$/.test(tag)||!Number.isSafeInteger(b.versionCode)||b.versionCode<1||b.versionCode>2100000000"
            +"||typeof b.versionName!=='string'||b.versionName.length>32||!/^[0-9]+[.][0-9]+[.][0-9]+$/.test(b.versionName)"
            +"||typeof b.sha256!=='string'||!/^[a-f0-9]{64}$/.test(b.sha256)||!Number.isSafeInteger(b.size)||b.size<1||b.size>25165824)throw Error();"
            +"return {metadata:{versionCode:b.versionCode,versionName:b.versionName,sha256:b.sha256,size:b.size},session:tag};});})"
            +".then(function(value){if(window['"+key+"']===s)s.value=JSON.stringify(value);},function(){if(window['"+key+"']===s)s.value='error';});})()";
        web.postDelayed(()->{
            if(ticket==generation&&key.equals(slot)){clearSlot();pending=false;failed.run();}
        },10000);
        web.evaluateJavascript(script,ignored->poll(ticket,page,key,SystemClock.uptimeMillis()+10000,result,failed));
    }
    private void poll(int ticket,String page,String key,long deadline,Result result,Runnable failed) {
        if(ticket!=generation||!key.equals(slot))return;
        if(!active(ticket,page)){clearSlot();pending=false;checked=0;return;}
        if(SystemClock.uptimeMillis()>=deadline){clearSlot();failed.run();return;}
        web.evaluateJavascript("(function(){var s=window['"+key+"'];return s?s.value:null;})()",raw->{
            if(ticket!=generation||!key.equals(slot))return;
            if(!active(ticket,page)){clearSlot();pending=false;checked=0;return;}
            if(raw==null||"null".equals(raw)){
                web.postDelayed(()->poll(ticket,page,key,deadline,result,failed),100);return;
            }
            clearSlot();
            try {
                Object value=new JSONTokener(raw).nextValue();
                if(!(value instanceof String)||"error".equals(value)||((String)value).length()>4096)throw new Exception();
                JSONObject item=new JSONObject((String)value);
                if(!item.getString("session").matches("[a-f0-9]{64}"))throw new Exception();
                MobileInstallerActivity.metadata(MobileInstallerActivity.metadata(app,MobileInstallerActivity.class,item.getJSONObject("metadata")));
                result.receive(item);
            }catch(Exception invalid){failed.run();}
        });
    }
    private void clearSlot(){
        if(slot!=null){web.evaluateJavascript("delete window['"+slot+"']",null);slot=null;}
    }
    private void waitFocus(int ticket,String page,long deadline,Runnable ready){
        if(!active(ticket,page)){if(ticket==generation){pending=false;checked=0;}return;}
        if(SystemClock.uptimeMillis()>=deadline){pending=false;fail(true);return;}
        if(!app.hasWindowFocus()){web.postDelayed(()->waitFocus(ticket,page,deadline,ready),100);return;}
        ready.run();
    }
    private void fail(boolean explicit){
        checked=0;
        if(explicit&&app.installerForeground())app.notice("Не удалось подтвердить сессию или версию обновления. Проверьте вход и повторите попытку.");
    }
}
