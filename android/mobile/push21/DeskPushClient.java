package ru.oktabrew.desk.mobile;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

final class DeskPushClient {
    private static final String API = DeskNet.ORIGIN + "/api/push/android/app";
    private static final String TAG = "okta.android.";
    private static final String ROOM = "okta.android.room", SEQ = "okta.android.seq";
    private static final int NOTICE_ID = 749;
    static final ThreadLocal<DeskPushRetry.Stop> owner = new ThreadLocal<>();
    private static volatile HttpsURLConnection activeConnection;
    private static volatile DeskPushRetry.Stop activeOwner;
    private static final ExecutorService work = Executors.newSingleThreadExecutor();

    static final class ReplyError extends Exception {
        final int status;final long retryAt;
        ReplyError(int status, String message) { this(status,message,0); }
        ReplyError(int status, String message,long retryAt) { super(message); this.status = status;this.retryAt=retryAt; }
    }

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("desk-android-notifications", Context.MODE_PRIVATE);
    }

    static boolean pairingCode(String code) { return code != null && code.matches("[a-f0-9]{64}"); }

    static String newCredential() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        char[] result = new char[64], alphabet = "0123456789abcdef".toCharArray();
        for (int i = 0; i < bytes.length; i++) {
            result[2 * i] = alphabet[(bytes[i] & 255) >>> 4];
            result[2 * i + 1] = alphabet[bytes[i] & 15];
        }
        return new String(result);
    }

    static void execute(Runnable job) { work.execute(job); }

    static synchronized void initialize(Context context) {
        String config = settings(context).getString("application", "");
        if (config.isEmpty()) { DeskPushRetry.wake(context);return; }
        try {
            configure(context, new JSONObject(config));
            if (settings(context).contains("pending")) execute(() -> {
                try { complete(context); } catch (Exception ignored) { }
            });
        }
        catch (Exception ignored) { }
        DeskPushRetry.wake(context);
    }

    static synchronized void configure(Context context, JSONObject config) throws Exception {
        String identity = config.getString("appId");
        FirebaseApp existing = null;
        for (FirebaseApp app : FirebaseApp.getApps(context)) if ("[DEFAULT]".equals(app.getName())) { existing = app; break; }
        if (existing != null && identity.equals(existing.getOptions().getApplicationId())) return;
        if (existing != null) existing.delete();
        FirebaseApp.initializeApp(context, new FirebaseOptions.Builder().setApplicationId(identity)
                .setProjectId(config.getString("projectId")).setGcmSenderId(config.getString("senderId"))
                .setApiKey(config.getString("apiKey")).build());
    }

    static void complete(Context context) throws Exception {
        SharedPreferences store = settings(context);
        if (!store.contains("pending")) return;
        JSONObject pending = new JSONObject(store.getString("pending", ""));
        try {
            pending.put("token", com.google.android.gms.tasks.Tasks.await(FirebaseMessaging.getInstance().getToken(),15,java.util.concurrent.TimeUnit.SECONDS));
            request("activate", pending, null);
            if (!store.edit().putString("device", pending.getString("device")).remove("pending").commit())
                throw new ReplyError(0, "Не удалось сохранить подключение на телефоне.");
            FirebaseMessaging.getInstance().setAutoInitEnabled(true);
            DeskPushRetry.clear(context);DeskPushRetry.wake(context);
        } catch (ReplyError error) {
            if (error.status == 409 || error.status == 410) store.edit().remove("pending").apply();
            throw error;
        }
    }

    static JSONObject request(String mode, JSONObject data, String credential) throws Exception {
        DeskPushRetry.Stop stop=owner.get();if(stop!=null)stop.check();
        HttpsURLConnection connection = DeskNet.connect(API, null);
        try {
            if(stop!=null){activeOwner=stop;activeConnection=connection;stop.check();}
            connection.setConnectTimeout(3500);
            connection.setReadTimeout(5500);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Accept", "application/json");
            if (credential != null) connection.setRequestProperty("Authorization", "Bearer " + credential);
            byte[] body = data.put("mode", mode).toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) { out.write(body); }
            int status = connection.getResponseCode();
            boolean ok = status >= 200 && status < 300;
            try (InputStream input = ok ? connection.getInputStream() : connection.getErrorStream()) {
                if (input == null || connection.getContentType() == null || !connection.getContentType().startsWith("application/json"))
                    throw new ReplyError(status, "Сервис уведомлений Android временно недоступен.",retryAfter(connection,status));
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] chunk = new byte[4096];
                for (int size; (size = input.read(chunk)) != -1;) {
                    if (bytes.size() + size > 32768) throw new ReplyError(status, "Ответ службы уведомлений слишком велик.");
                    if(stop!=null)stop.check();
                    bytes.write(chunk, 0, size);
                }
                JSONObject reply;
                try { reply = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8)); }
                catch (Exception malformed) {
                    if (!ok) throw new ReplyError(status, "Сервис уведомлений Android временно недоступен.",retryAfter(connection,status));
                    throw malformed;
                }
                if (!ok) throw new ReplyError(status, reply.optString("error", "Повторите подключение в настройках уведомлений."),retryAfter(connection,status));
                return reply;
            }
        } finally { if(activeConnection==connection){activeConnection=null;activeOwner=null;}connection.disconnect(); }
    }

    static void interrupt(DeskPushRetry.Stop stop){
        HttpsURLConnection connection=activeOwner==stop?activeConnection:null;if(connection!=null)connection.disconnect();
    }
    private static long retryAfter(HttpsURLConnection connection,int status){
        long now=DeskPushRetry.clock.now(),floor=status==429?60000:30000;
        String raw=connection.getHeaderField("Retry-After");
        if(raw==null)return now+floor;
        try{
            long delay;
            if(raw.trim().matches("[0-9]+")){
                java.math.BigInteger seconds=new java.math.BigInteger(raw.trim());
                if(seconds.compareTo(java.math.BigInteger.valueOf(86400))>0)return Long.MAX_VALUE;
                delay=seconds.longValue()*1000;
            }else{
                java.text.SimpleDateFormat format=new java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz",java.util.Locale.US);format.setLenient(false);
                delay=format.parse(raw.trim()).getTime()-now;
            }
            return now+Math.max(floor,Math.max(0,delay));
        }catch(Exception invalid){return now+floor;}
    }
    static boolean current(Context context, String identity) {
        return identity.equals(settings(context).getString("device", ""));
    }

    static void forget(Context context, String identity) {
        if (!current(context, identity)) return;
        if(!settings(context).edit().remove("device").commit())return;
        DeskPushRetry.clear(context);
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        for (StatusBarNotification notification : manager.getActiveNotifications()) {
            if (notification.getTag() != null && notification.getTag().startsWith(TAG))
                manager.cancel(notification.getTag(), notification.getId());
        }
    }

    static void refreshToken(Context context, String ignored) { DeskPushRetry.wake(context); }
    static void receive(Context context, String receipt) {
        if(DeskPushRetry.offer(context,receipt))DeskPushRetry.wake(context);
    }
    static void refresh(Context context) { DeskPushRetry.wake(context);execute(() -> sync(context)); }
    static void sync(Context context) {
        String identity=settings(context).getString("device", "");
        if(!pairingCode(identity)){DeskPushRetry.clear(context);return;}
        try{reconcile(context,identity);}
        catch(ReplyError error){if(error.status==401)forget(context,identity);}
        catch(Exception ignored){}
    }
    static boolean notificationsAllowed(Context context){
        NotificationManager manager=context.getSystemService(NotificationManager.class);
        if(manager==null||Build.VERSION.SDK_INT>=24&&!manager.areNotificationsEnabled())return false;
        if(Build.VERSION.SDK_INT>=26){String id=DeskNotifications.channelId(DeskNotifications.prepareChannel(context));return manager.getNotificationChannel(id).getImportance()!=NotificationManager.IMPORTANCE_NONE;}
        return true;
    }
    static boolean active(Context context,String receipt){
        try{for(StatusBarNotification notice:context.getSystemService(NotificationManager.class).getActiveNotifications())if((TAG+receipt).equals(notice.getTag())&&notice.getId()==NOTICE_ID)return true;}
        catch(Exception ignored){}return false;
    }

    private static void reconcile(Context context, String identity) throws Exception {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        ArrayList<StatusBarNotification> shown = new ArrayList<>();
        JSONArray pending = new JSONArray();
        for (StatusBarNotification notice : manager.getActiveNotifications()) {
            if (notice.getTag() == null || !notice.getTag().startsWith(TAG)) continue;
            Bundle extras = notice.getNotification().extras;
            String room = extras.getString(ROOM);
            long seq = extras.getLong(SEQ);
            if (room != null && seq > 0) {
                shown.add(notice); pending.put(new JSONObject().put("room", room).put("seq", seq));
            }
            if (shown.size() == 100) break;
        }
        JSONArray keep = request("reconcile", new JSONObject().put("notifications", pending), identity).optJSONArray("keep");
        if (!current(context, identity) || keep == null) return;
        boolean[] live = new boolean[shown.size()];
        for (int i = 0; i < keep.length(); i++) {
            int index = keep.getInt(i);
            if (index < 0 || index >= live.length) return;
            live[index] = true;
        }
        for (int i = 0; i < live.length; i++) if (!live[i]) manager.cancel(shown.get(i).getTag(), shown.get(i).getId());
    }

    static boolean show(Context context, String receipt, JSONObject event) throws Exception {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) return false;
        String path = event.getString("path");
        if (!path.startsWith("/#") || path.length() > 400) return false;
        Uri target = Uri.parse(DeskNet.ORIGIN + path);
        if (!DeskNet.trusted(target.toString())) return false;
        Intent launch = new Intent(context, DeskActivity.class).setAction(Intent.ACTION_VIEW).setData(target)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent open = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            String id = DeskNotifications.channelId(DeskNotifications.prepareChannel(context));
            if (manager.getNotificationChannel(id).getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
            builder = new Notification.Builder(context, id);
        } else {
            builder = new Notification.Builder(context).setPriority(Notification.PRIORITY_HIGH)
                    .setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE);
        }
        Bundle extras = new Bundle();
        JSONObject chat = event.optJSONObject("chat");
        if (chat != null) {
            extras.putString(ROOM, chat.getString("room"));
            extras.putLong(SEQ, chat.getLong("seq"));
        }
        Notification notice = builder.setSmallIcon(R.drawable.desk_mark).setContentTitle(event.getString("title"))
                .setContentText(event.getString("body")).setStyle(new Notification.BigTextStyle().bigText(event.getString("body")))
                .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true).addExtras(extras)
                .setVisibility(event.optBoolean("preview") ? Notification.VISIBILITY_PUBLIC : Notification.VISIBILITY_PRIVATE).build();
        manager.notify(TAG + receipt, NOTICE_ID, notice);
        return true;
    }

    private DeskPushClient() { }
}
