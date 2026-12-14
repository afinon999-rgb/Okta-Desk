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
    private static final ExecutorService work = Executors.newSingleThreadExecutor();

    static final class ReplyError extends Exception {
        final int status;
        ReplyError(int status, String message) { super(message); this.status = status; }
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
        if (config.isEmpty()) return;
        try {
            configure(context, new JSONObject(config));
            if (settings(context).contains("pending")) execute(() -> {
                try { complete(context); } catch (Exception ignored) { }
            });
        }
        catch (Exception ignored) { }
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
            request("activate", pending, null);
            if (!store.edit().putString("device", pending.getString("device")).remove("pending").commit())
                throw new ReplyError(0, "Не удалось сохранить подключение на телефоне.");
            FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        } catch (ReplyError error) {
            if (error.status == 409 || error.status == 410) store.edit().remove("pending").apply();
            throw error;
        }
    }

    static JSONObject request(String mode, JSONObject data, String credential) throws Exception {
        HttpsURLConnection connection = DeskNet.connect(API, null);
        try {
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
                    throw new ReplyError(status, "Сервис уведомлений Android временно недоступен.");
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] chunk = new byte[4096];
                for (int size; (size = input.read(chunk)) != -1;) {
                    if (bytes.size() + size > 32768) throw new ReplyError(status, "Ответ службы уведомлений слишком велик.");
                    bytes.write(chunk, 0, size);
                }
                JSONObject reply = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
                if (!ok) throw new ReplyError(status, reply.optString("error", "Повторите подключение в настройках уведомлений."));
                return reply;
            }
        } finally { connection.disconnect(); }
    }

    static boolean current(Context context, String identity) {
        return identity.equals(settings(context).getString("device", ""));
    }

    private static void forget(Context context, String identity) {
        if (!current(context, identity)) return;
        settings(context).edit().remove("device").apply();
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        for (StatusBarNotification notification : manager.getActiveNotifications()) {
            if (notification.getTag() != null && notification.getTag().startsWith(TAG))
                manager.cancel(notification.getTag(), notification.getId());
        }
    }

    static void refreshToken(Context context, String token) {
        String identity = settings(context).getString("device", "");
        if (!pairingCode(identity)) return;
        try { request("token", new JSONObject().put("token", token), identity); }
        catch (ReplyError error) { if (error.status == 401) forget(context, identity); }
        catch (Exception ignored) { }
    }

    static void receive(Context context, String receipt) {
        if (receipt == null || !receipt.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) return;
        String identity = settings(context).getString("device", "");
        if (!pairingCode(identity)) return;
        try {
            JSONObject notice = request("deliver", new JSONObject().put("receipt", receipt), identity).optJSONObject("notice");
            if (notice != null && current(context, identity) && show(context, receipt, notice))
                request("presented", new JSONObject().put("receipt", receipt), identity);
            reconcile(context, identity);
        } catch (ReplyError error) { if (error.status == 401) forget(context, identity); }
        catch (Exception ignored) { }
    }

    static void refresh(Context context) {
        execute(() -> sync(context));
    }

    static void sync(Context context) {
        String identity = settings(context).getString("device", "");
        if (!pairingCode(identity)) return;
        try { reconcile(context, identity); }
        catch (ReplyError error) { if (error.status == 401) forget(context, identity); }
        catch (Exception ignored) { }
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

    private static boolean show(Context context, String receipt, JSONObject event) throws Exception {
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
        manager.notify(TAG + (chat == null ? receipt : chat.getLong("seq")), NOTICE_ID, notice);
        return true;
    }

    private DeskPushClient() { }
}
