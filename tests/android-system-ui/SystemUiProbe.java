package ru.oktabrew.desk.systemuitest;

import android.app.Instrumentation;
import android.app.NotificationManager;
import android.content.Context;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.SystemClock;
import java.util.concurrent.atomic.AtomicBoolean;
import android.content.pm.PackageInfo;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import java.lang.reflect.Method;
import org.json.JSONObject;

/** Test-only instrumentation: no activity, pairing, credentials or network calls. */
public final class SystemUiProbe extends Instrumentation {
    private String phase, nonce;
    @Override public void onCreate(Bundle args) { super.onCreate(args); phase = args.getString("phase"); nonce = args.getString("nonce"); start(); }
    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            Context target = getTargetContext();
            String pkg = "ru.oktabrew.desk.mobile";
            if (!pkg.equals(target.getPackageName())) throw new AssertionError("Wrong target");
            PackageInfo info = target.getPackageManager().getPackageInfo(pkg, 0);
            if ("seed".equals(phase)) {
                if (info.getLongVersionCode() != 17 || !"2.0.5".equals(info.versionName))
                    throw new AssertionError("Wrong baseline version");
                if (!target.getSharedPreferences("disposable-upgrade-probe", Context.MODE_PRIVATE).edit()
                        .putString("marker", "synthetic-offline-17-to-18").commit())
                    throw new AssertionError("Could not seed the synthetic marker");
                result.putString("ok", "true");
                finish(-1, result);
                return;
            }
            if (!"verify".equals(phase)) throw new AssertionError("Unknown probe phase");
            if (!"synthetic-offline-17-to-18".equals(target.getSharedPreferences("disposable-upgrade-probe", Context.MODE_PRIVATE)
                    .getString("marker", ""))) throw new AssertionError("SharedPreferences did not survive update");
            if (info.getLongVersionCode() != 18 || !"2.0.6".equals(info.versionName))
                throw new AssertionError("Wrong installed version");
            if (!"Okta-Desk".contentEquals(target.getApplicationInfo().loadLabel(target.getPackageManager())))
                throw new AssertionError("Wrong system application label");
            if (target.getPackageManager().getLaunchIntentForPackage(pkg) == null)
                throw new AssertionError("Missing launcher entry");
            Class<?> client = target.getClassLoader().loadClass(pkg + ".DeskPushClient");
            Method show = client.getDeclaredMethod("show", Context.class, String.class, JSONObject.class);
            show.setAccessible(true);
            JSONObject event = new JSONObject().put("path", "/#topics")
                .put("title", "Проверка системного значка")
                .put("body", "Синтетическое уведомление · Android 15")
                .put("preview", true);
            if (nonce == null || nonce.isEmpty()) throw new AssertionError("Missing finish nonce");
            AtomicBoolean done = new AtomicBoolean(false);
            BroadcastReceiver receiver = new BroadcastReceiver() {
                @Override public void onReceive(Context context, Intent intent) {
                    if (nonce.equals(intent.getStringExtra("nonce"))) done.set(true);
                }
            };
            target.registerReceiver(receiver, new IntentFilter("ru.oktabrew.desk.systemuitest.FINISH"), Context.RECEIVER_EXPORTED);
            try {
            if (!Boolean.TRUE.equals(show.invoke(null, target, "disposable-system-ui", event)))
                throw new AssertionError("Notification was not posted");
            NotificationManager manager = target.getSystemService(NotificationManager.class);
            StatusBarNotification[] notices = manager.getActiveNotifications();
            long appearedBy = SystemClock.elapsedRealtime() + 10000;
            while (notices.length == 0 && SystemClock.elapsedRealtime() < appearedBy) {
                Thread.sleep(100);
                notices = manager.getActiveNotifications();
            }
            if (notices.length != 1) throw new AssertionError("Unexpected notification count");
            if (!pkg.equals(notices[0].getNotification().getSmallIcon().getResPackage()))
                throw new AssertionError("Icon does not belong to the target application");
            int resource = notices[0].getNotification().getSmallIcon().getResId();
            if (!"desk_notification".equals(target.getResources().getResourceEntryName(resource)))
                throw new AssertionError("Not the real Mobile 18 small icon");
            long finishBy = SystemClock.elapsedRealtime() + 360000;
            while (!done.get() && SystemClock.elapsedRealtime() < finishBy) Thread.sleep(100);
            if (!done.get()) throw new AssertionError("Timed out waiting for screenshot completion");
            if (manager.getActiveNotifications().length != 1)
                throw new AssertionError("Notification disappeared during screenshots");
            } finally { target.unregisterReceiver(receiver); }
            result.putString("ok", "true");
            finish(-1, result);
        } catch (Throwable error) {
            result.putString("failure", error.toString());
            finish(1, result);
        }
    }
}
