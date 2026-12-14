package ru.oktabrew.desk.mobile;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.ClipData;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import java.io.*;
import java.security.MessageDigest;
import java.util.Arrays;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;
// Not exported: only the reviewed external confirmation or the guarded WebView can start work.
public final class MobileInstallerActivity extends Activity {
    static final String PATH="/download/android/mobile.apk";
    static final long LIMIT=24L*1024*1024;
    private volatile boolean cancelled;
    private volatile HttpsURLConnection connection;
    private boolean foreground, leaving, permissionReturn, started, awaitingPermission, preserveCheckpoint;
    private volatile boolean working;
    private String checkpoint;
    private int waitingRequest;
    private JSONObject metadata;
    private Runnable pendingScreen;
    private volatile File file;
    private Uri grant;
    private AlertDialog dialog;
    static Intent metadata(Activity app, Class<?> target, JSONObject item) throws Exception {
        return new Intent(app,target).putExtra("versionCode",item.getInt("versionCode"))
        .putExtra("versionName",item.getString("versionName"))
        .putExtra("sha256",item.getString("sha256")).putExtra("size",item.getLong("size"));
    }
    static JSONObject metadata(Intent in) throws Exception {
        JSONObject item=new JSONObject().put("versionCode",in.getIntExtra("versionCode",0))
        .put("versionName",in.getStringExtra("versionName")).put("sha256",in.getStringExtra("sha256"))
        .put("size",in.getLongExtra("size",0));
        if(!item.getString("versionName").matches("[0-9]+\\.[0-9]+\\.[0-9]+") ||
        !item.getString("sha256").matches("[a-f0-9]{64}") || item.getLong("size")<1 || item.getLong("size")>LIMIT || item.getString("versionName").length()>32)
        throw new IOException();
        return item;
    }
    static String hex(byte[] bytes) {
        StringBuilder text=new StringBuilder();
        for(byte b:bytes)text.append(String.format(java.util.Locale.ROOT,"%02x",b&255));
        return text.toString();
    }
    static void currentHead(JSONObject item) throws Exception {
        HttpsURLConnection conn=DeskNet.connect(DeskNet.ORIGIN+PATH,null);
        try {
            conn.setRequestMethod("HEAD");
            conn.setRequestProperty("Accept-Encoding","identity");
            String digest="sha-256=:"+android.util.Base64.encodeToString(unhex(item.getString("sha256")),android.util.Base64.NO_WRAP)+":";
            if(conn.getResponseCode()!=200 || conn.getContentLength()!=item.getLong("size") || !digest.equals(conn.getHeaderField("Content-Digest")))throw new IOException();
        }
        finally {
            conn.disconnect();
        }
    }
    private static byte[] unhex(String value){
        byte[] bytes=new byte[32];
        for(int i=0;i<32;i++)bytes[i]=(byte)Integer.parseInt(value.substring(i*2,i*2+2),16);
        return bytes;
    }
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        try {
            JSONObject item=metadata(getIntent());
            if(item.getInt("versionCode")<=DeskUpdates.installedCode(this))throw new IOException();
            metadata=item;
            if(state!=null){
                if(!state.containsKey("installer-checkpoint"))throw new IOException();
                file=MobileInstallerCheckpoint.take(getCacheDir(),state.getString("installer-checkpoint"),identity(item),android.os.SystemClock.elapsedRealtime());
                started=true;
                permissionReturn=true;
            }
            loading(state==null?"Загружаем обновление…":"Проверяем файл…");
        }
        catch(Exception invalid){
            started=true;
            metadata=null;
            error();
        }
    }
    private void download(JSONObject item){
        try {
            if(cancelled)return;
            File dir=new File(getCacheDir(),"installer");
            if(!dir.exists()&&!dir.mkdir())throw new IOException();
            file=File.createTempFile("update-",".apk",dir);
            HttpsURLConnection conn=DeskNet.connect(DeskNet.ORIGIN+PATH,null);
            connection=conn;
            conn.setRequestProperty("Accept-Encoding","identity");
            MessageDigest digest=MessageDigest.getInstance("SHA-256");
            long count=0;
            try {
                if(conn.getResponseCode()!=200 || conn.getContentLength()!=item.getLong("size") ||
                !("sha-256=:"+android.util.Base64.encodeToString(unhex(item.getString("sha256")),android.util.Base64.NO_WRAP)+":").equals(conn.getHeaderField("Content-Digest")))throw new IOException();
                try(InputStream in=conn.getInputStream();
                FileOutputStream out=new FileOutputStream(file)){
                    byte[] bytes=new byte[32768];
                    int n;
                    while((n=in.read(bytes))!=-1){
                        if(cancelled)throw new IOException();
                        count+=n;
                        if(count>item.getLong("size")||count>LIMIT)throw new IOException();
                        digest.update(bytes,0,n);
                        out.write(bytes,0,n);
                    }
                    out.getFD().sync();
                }
            }
            finally{
                connection=null;
                conn.disconnect();
            }
            if(count!=item.getLong("size")||!hex(digest.digest()).equals(item.getString("sha256")))throw new IOException();
            screen(()->loading("Проверяем файл…"));
            verify(file,item.getInt("versionCode"),item.getString("versionName"));
            screen(this::install);
        }
        catch(Exception invalid){
            screen(this::error);
        }
        finally{
            working=false;
            if(cancelled)cleanup();
        }
    }
    private void verify(File apk,int code,String name) throws Exception {
        PackageManager pm=getPackageManager();
        int flags=android.os.Build.VERSION.SDK_INT>=28?PackageManager.GET_SIGNING_CERTIFICATES:PackageManager.GET_SIGNATURES;
        PackageInfo next=pm.getPackageArchiveInfo(apk.getPath(),flags);
        PackageInfo own=pm.getPackageInfo(getPackageName(),flags);
        long nextCode=next==null?0:android.os.Build.VERSION.SDK_INT>=28?next.getLongVersionCode():next.versionCode;
        long ownCode=android.os.Build.VERSION.SDK_INT>=28?own.getLongVersionCode():own.versionCode;
        if(next==null||!getPackageName().equals(next.packageName)||nextCode!=code||code<=ownCode||!name.equals(next.versionName))throw new IOException();
        Signature[] a,b;
        if(android.os.Build.VERSION.SDK_INT>=28){
            if(next.signingInfo==null||own.signingInfo==null||next.signingInfo.hasMultipleSigners()||own.signingInfo.hasMultipleSigners())throw new IOException();
            a=next.signingInfo.getApkContentsSigners();
            b=own.signingInfo.getApkContentsSigners();
        }
        else{
            a=next.signatures;
            b=own.signatures;
        }
        if(a==null||b==null||a.length!=1||b.length!=1||!Arrays.equals(a[0].toByteArray(),b[0].toByteArray()))throw new IOException();
    }
    private void install(){
        if(cancelled||!foreground)return;
        if(android.os.Build.VERSION.SDK_INT>=26&&!getPackageManager().canRequestPackageInstalls()){
            show(new AlertDialog.Builder(this).setTitle("Разрешите установку обновления")
            .setMessage("В настройках Android разрешите Okta-Desk Mobile устанавливать приложения из этого источника. Файл уже проверен. После возврата откроется системное подтверждение. «Отмена» прекратит обновление.")
            .setPositiveButton("Настройки",(d,w)->{
                try{
                    checkpoint=MobileInstallerCheckpoint.save(getCacheDir(),file,identity(metadata),android.os.SystemClock.elapsedRealtime());
                    awaitingPermission=true;
                    leaving=true;
                    waitingRequest=2801;
                    startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+getPackageName())),2801);
                }
                catch(Exception absent){
                    leaving=false;
                    awaitingPermission=false;
                    waitingRequest=0;
                    discardCheckpoint();
                    error();
                }
            }
            )
            .setNegativeButton("Отмена",(d,w)->finish()));
            return;
        }
        launchInstaller();
    }
    private void recheckSaved() {
        if(metadata==null||file==null){error();return;}
        if(working||cancelled||isFinishing())return;
        working=true;
        loading("Проверяем файл…");
        new Thread(() -> {
            try {
                JSONObject item=metadata(getIntent());
                currentHead(item);
                verify(file,item.getInt("versionCode"),item.getString("versionName"));
                MessageDigest digest=MessageDigest.getInstance("SHA-256");
                long size=0;
                try (InputStream in=new FileInputStream(file)) {
                    byte[] bytes=new byte[32768];
                    int n;
                    while ((n=in.read(bytes))!=-1) {
                        if(cancelled)throw new IOException();
                        size+=n;
                        if(size>LIMIT)throw new IOException();
                        digest.update(bytes,0,n);
                    }
                }
                if(size!=item.getLong("size") || !hex(digest.digest()).equals(item.getString("sha256")))throw new IOException();
                screen(this::install);
            }
            catch(Exception invalid){
                screen(this::error);
            }finally{working=false;}
        }
        ,"mobile-update-recheck").start();
    }
    private void launchInstaller() {
        try {
            if(!foreground||cancelled)return;
            grant=MobileUpdateFiles.offer(this,file);
            Intent intent=new Intent(Intent.ACTION_VIEW).setDataAndType(grant,"application/vnd.android.package-archive");
            android.content.pm.ResolveInfo preferred=getPackageManager().resolveActivity(intent,PackageManager.MATCH_DEFAULT_ONLY);
            java.util.List<android.content.pm.ResolveInfo> handlers=getPackageManager().queryIntentActivities(intent,PackageManager.MATCH_DEFAULT_ONLY);
            String systemPackage=null;
            for(android.content.pm.ResolveInfo handler:handlers) {
                int flags=handler.activityInfo.applicationInfo.flags;
                if((flags&(android.content.pm.ApplicationInfo.FLAG_SYSTEM|android.content.pm.ApplicationInfo.FLAG_UPDATED_SYSTEM_APP))==0)continue;
                if(systemPackage==null)systemPackage=handler.activityInfo.packageName;
                if(preferred!=null&&handler.activityInfo.packageName.equals(preferred.activityInfo.packageName)) {
                    systemPackage=handler.activityInfo.packageName;
                    break;
                }
            }
            if(systemPackage==null)throw new IOException();
            intent.setPackage(systemPackage);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.setClipData(ClipData.newRawUri("Mobile update",grant));
            grantUriPermission(systemPackage,grant,Intent.FLAG_GRANT_READ_URI_PERMISSION);
            leaving=true;
            waitingRequest=2802;
            startActivityForResult(intent,2802);
        }
        catch(Exception invalid){
            leaving=false;
            error();
        }
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request!=waitingRequest||waitingRequest==0)return;
        waitingRequest=0;
        leaving=false;
        if(request==2801){
            awaitingPermission=false;
            discardCheckpoint();
            if(metadata!=null&&file!=null)permissionReturn=true;
        }else finish();
    }
    private void screen(Runnable render) {
        runOnUiThread(() -> {
            if (cancelled || isFinishing() || isDestroyed()) return;
            if (foreground) render.run();
            else pendingScreen = render;
        });
    }
    private void show(AlertDialog.Builder builder){
        if(dialog!=null)dialog.dismiss();
        dialog=builder.setOnCancelListener(d->finish()).show();
    }
    private void loading(String text){
        show(new AlertDialog.Builder(this).setTitle("Обновление Mobile").setMessage(text).setNegativeButton("Отмена",(d,w)->finish()));
    }
    private void error(){
        show(new AlertDialog.Builder(this).setTitle("Обновление не загружено").setMessage("Проверьте интернет и повторите обновление. Неподходящий или изменённый файл не устанавливается.")
        .setPositiveButton("Повторить",(d,w)->{
            Intent copy=new Intent(getIntent());
            finish();
            startActivity(copy);
        }
        ).setNegativeButton("Закрыть",(d,w)->finish()));
    }
    @Override protected void onResume(){
        super.onResume();
        foreground=true;
        Runnable resume = pendingScreen;
        pendingScreen = null;
        if (resume != null) resume.run();
        if(!started&&metadata!=null){
            started=true;
            working=true;
            new Thread(()->download(metadata),"mobile-update").start();
        }
        if(permissionReturn){
            permissionReturn=false;
            if(metadata==null||file==null){error();return;}
            if(android.os.Build.VERSION.SDK_INT<26||getPackageManager().canRequestPackageInstalls())recheckSaved();
            else show(new AlertDialog.Builder(this).setTitle("Установка пока не разрешена").setMessage("Файл сохранён. Разрешите установку из этого источника, чтобы продолжить.").setPositiveButton("Повторить",(d,w)->recheckSaved()).setNegativeButton("Отмена",(d,w)->finish()));
        }
    }
    @Override protected void onStop(){
        foreground=false;
        if(!leaving)finish();
        super.onStop();
    }
    @Override protected void onPause(){
        foreground=false;
        super.onPause();
    }
    private static String identity(JSONObject item) throws Exception {
        return item.getLong("versionCode")+"/"+item.getString("versionName")+"/"+item.getLong("size")+"/"+item.getString("sha256");
    }
    private void discardCheckpoint(){
        if(checkpoint!=null)MobileInstallerCheckpoint.remove(getCacheDir(),checkpoint);
        checkpoint=null;
    }
    @Override protected void onSaveInstanceState(Bundle state){
        state.remove("installer-checkpoint");
        if(awaitingPermission&&waitingRequest==2801&&checkpoint!=null)state.putString("installer-checkpoint",checkpoint);
        super.onSaveInstanceState(state);
    }
    private void cleanup(){
        if(grant!=null){
            revokeUriPermission(grant,Intent.FLAG_GRANT_READ_URI_PERMISSION);
            MobileUpdateFiles.remove(grant);
        }
        if(!preserveCheckpoint){
            discardCheckpoint();
            File current=file;
            if(current!=null)current.delete();
        }
    }
    @Override protected void onDestroy(){
        preserveCheckpoint=awaitingPermission&&checkpoint!=null&&!isFinishing();
        cancelled=true;
        pendingScreen=null;
        if(connection!=null)connection.disconnect();
        if(dialog!=null)dialog.dismiss();
        cleanup();
        super.onDestroy();
    }
}
