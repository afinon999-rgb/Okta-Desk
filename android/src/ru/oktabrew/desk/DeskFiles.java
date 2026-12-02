package ru.oktabrew.desk;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Objects;
import javax.net.ssl.HttpsURLConnection;

final class DeskFiles {
    private static final int PICK=41, CAMERA=42, SAVE=43;
    private final DeskWebActivity app;
    private ValueCallback<Uri[]> picker;
    private Uri photo;
    private String download,session;

    DeskFiles(DeskWebActivity app){this.app=app;}

    private void finishPick(Uri[] selection){
        ValueCallback<Uri[]> callback=picker;picker=null;
        if(callback!=null) callback.onReceiveValue(selection);
    }
    void close(){
        if(photo!=null)app.revokeUriPermission(photo,Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        photo=null;finishPick(null);download=null;session=null;
    }

    boolean choose(ValueCallback<Uri[]> callback,FileChooserParams params) {
        finishPick(null);picker=callback;
        LinkedHashSet<String> types=new LinkedHashSet<>();
        for(String group:params.getAcceptTypes())for(String raw:group.split(",")){
            String type=raw.trim().toLowerCase(Locale.ROOT);
            if(type.startsWith("."))type=MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1));
            if(type!=null&&type.contains("/"))types.add(type);
        }
        boolean imageOnly=!types.isEmpty();for(String type:types)if(!type.startsWith("image/"))imageOnly=false;
        if(params.isCaptureEnabled()&&imageOnly){
            try {
                photo=CameraFiles.create(app);
                Intent camera=new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT,photo)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_READ_URI_PERMISSION);
                camera.setClipData(ClipData.newRawUri("Фото",photo)); app.startActivityForResult(camera,CAMERA); return true;
            } catch(Exception ignored){discardPhoto();}
        }
        Intent choose=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(types.size()==1?types.iterator().next():"*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
        if(types.size()>1)choose.putExtra(Intent.EXTRA_MIME_TYPES,types.toArray(new String[0]));
        try { app.startActivityForResult(choose,PICK); }
        catch(ActivityNotFoundException unavailable){finishPick(null);app.notice("Выбор файлов недоступен.");}
        return true;
    }

    private void discardPhoto(){
        if(photo==null)return;
        app.revokeUriPermission(photo,Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        CameraFiles.resolve(app,photo).delete();photo=null;
    }
    private static boolean document(Uri uri) {
        return uri!=null&&"content".equals(uri.getScheme())&&uri.getAuthority()!=null&&!CameraFiles.AUTHORITY.equals(uri.getAuthority())
            &&!uri.getAuthority().endsWith("@"+CameraFiles.AUTHORITY);
    }
    static boolean allowed(String url){
        if(!DeskNet.trusted(url))return false;
        String path=Uri.parse(url).getEncodedPath();
        return "/api/attachment".equals(path)||"/api/chat-file".equals(path)||"/api/file".equals(path)||
            "/api/calendar".equals(path)||"/api/invoice-download".equals(path);
    }
    void save(String url,String disposition,String mime){
        if(!allowed(url)){app.notice("Для сохранения откройте файл из рабочего кабинета.");return;}
        if(download!=null){app.notice("Завершите выбор места для файла.");return;}
        download=url;session=DeskNet.session();
        String name=URLUtil.guessFileName(url,disposition,mime);
        if(disposition!=null){
            int pos=disposition.toLowerCase(Locale.ROOT).indexOf("filename*=utf-8''");
            if(pos>=0){String value=disposition.substring(pos+17).split(";",2)[0].trim();if(!value.isEmpty())name=Uri.decode(value);}
        }
        name=name.replaceAll("[\\p{Cntrl}/\\\\]","_");
        if(name.length()>180)name=name.substring(0,180);
        Intent create=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime!=null&&mime.contains("/")?mime.split(";",2)[0]:"application/octet-stream").putExtra(Intent.EXTRA_TITLE,name);
        try{app.startActivityForResult(create,SAVE);}catch(ActivityNotFoundException unavailable){download=null;session=null;app.notice("Выбор места для файла недоступен.");}
    }
    void result(int request,int result,Intent data){
        boolean ok=result==Activity.RESULT_OK;
        if(request==CAMERA&&photo!=null){
            if(!ok||!app.trustedPage()||CameraFiles.resolve(app,photo).length()==0){discardPhoto();finishPick(null);return;}
            app.revokeUriPermission(photo,Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            Uri captured=photo;photo=null;finishPick(new Uri[]{captured});return;
        }
        if(request==PICK){
            ArrayList<Uri> picked=new ArrayList<>();
            if(ok&&data!=null&&app.trustedPage()){
                ClipData items=data.getClipData();
                if(items!=null){for(int i=0;i<items.getItemCount();i++){Uri uri=items.getItemAt(i).getUri();if(document(uri))picked.add(uri);}}
                else if(document(data.getData()))picked.add(data.getData());
            }
            finishPick(picked.isEmpty()?null:picked.toArray(new Uri[0]));return;
        }
        if(request!=SAVE)return;
        final String url=download, cookie=session;download=null;session=null;
        if(ok&&url!=null&&data!=null&&document(data.getData())&&app.trustedPage()){
            Uri target=data.getData();app.io.execute(()->copyToDocument(url,cookie,target));app.notice("Сохраняем файл…");
        }
    }
    private void copyToDocument(String url,String cookie,Uri target){
        HttpsURLConnection conn=null;
        try {
            if(!Objects.equals(cookie,DeskNet.session()))throw new SecurityException();
            conn=DeskNet.connect(url,cookie);
            if(conn.getResponseCode()!=200)throw new SecurityException();
            String type=conn.getContentType();
            if(type==null||type.startsWith("text/html")||type.startsWith("application/json"))throw new SecurityException();
            try(InputStream in=conn.getInputStream();OutputStream out=app.getContentResolver().openOutputStream(target,"wt")){
                if(out==null||!Objects.equals(cookie,DeskNet.session()))throw new SecurityException();
                long written=copy(in,out),length=conn.getHeaderFieldInt("Content-Length",-1);
                if(length>=0&&conn.getContentEncoding()==null&&length!=written)throw new java.io.IOException();
            }
            app.runOnUiThread(()->app.notice("Файл сохранён."));
        }catch(Exception e){app.runOnUiThread(()->app.notice("Не удалось сохранить файл. Проверьте вход и соединение."));}
        finally {if(conn!=null)conn.disconnect();}
    }
    private static long copy(InputStream in,OutputStream out)throws java.io.IOException{
        byte[] buffer=new byte[32768];int n;long count=0;while((n=in.read(buffer))!=-1){out.write(buffer,0,n);count+=n;}return count;
    }
}
