package ru.oktabrew.desk.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

public final class DeskPushActivity extends Activity {
    private static final int NOTICE_PERMISSION = 2401;
    private String code;
    private JSONObject application;
    private AlertDialog waiting;

    static void open(Activity app, String code) {
        if (DeskPushClient.pairingCode(code)) app.startActivity(new Intent(app, DeskPushActivity.class)
                .setData(Uri.parse("oktadeskmobile://push/connect")).putExtra("code", code));
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Uri uri = getIntent().getData();
        code = getIntent().getStringExtra("code");
        if (uri == null || !"oktadeskmobile".equals(uri.getScheme()) || !"push".equals(uri.getHost()) ||
                !"/connect".equals(uri.getPath()) || !DeskPushClient.pairingCode(code)) { finish(); return; }
        if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(this) != ConnectionResult.SUCCESS) {
            showError("Для доставки в APK нужны сервисы Google Play. На этом телефоне доступна настройка уведомлений браузера.");
            return;
        }
        loading("Проверяем подключение телефона…");
        DeskPushClient.execute(() -> {
            try {
                JSONObject pair = DeskPushClient.request("review", new JSONObject().put("code", code), null);
                String account = pair.getString("account");
                application = pair.getJSONObject("application");
                onScreen(() -> new AlertDialog.Builder(this).setTitle("Уведомления Okta-Desk")
                        .setMessage("Подключить уведомления на этом телефоне для аккаунта «" + account + "»?")
                        .setPositiveButton("Подключить", (d, w) -> allowNotifications())
                        .setNegativeButton("Отмена", (d, w) -> finish()).setOnCancelListener(d -> finish()).show());
            } catch (Exception error) { onScreen(() -> showError(message(error))); }
        });
    }

    private void allowNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTICE_PERMISSION);
            return;
        }
        connectDevice();
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request == NOTICE_PERMISSION && application != null) connectDevice();
    }

    private void connectDevice() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) {
            new AlertDialog.Builder(this).setTitle("Уведомления отключены Android")
                    .setMessage("Разрешите уведомления для Okta-Desk, затем повторите подключение в приложении.")
                    .setPositiveButton("Настройки", (d, w) -> { DeskPermissionSettings.open(this, true); finish(); })
                    .setNegativeButton("Закрыть", (d, w) -> finish()).setOnCancelListener(d -> finish()).show();
            return;
        }
        Context context = getApplicationContext();
        loading("Подключаем уведомления Android…");
        DeskPushClient.execute(() -> {
            try {
                DeskPushClient.configure(context, application);
                String token = Tasks.await(FirebaseMessaging.getInstance().getToken(), 15, TimeUnit.SECONDS);
                String previous = DeskPushClient.settings(context).getString("device", "");
                JSONObject pending = new JSONObject().put("code", code).put("previous", previous)
                        .put("device", DeskPushClient.newCredential()).put("token", token);
                if (!DeskPushClient.settings(context).edit().putString("application", application.toString())
                        .putString("pending", pending.toString()).commit()) {
                    showOnScreen("Не удалось сохранить подключение на телефоне.");
                    return;
                }
                DeskPushClient.complete(context);
                onScreen(() -> new AlertDialog.Builder(this).setTitle("Уведомления подключены")
                        .setMessage("Вернитесь в Okta-Desk и нажмите «Проверить доставку».")
                        .setPositiveButton("Готово", (d, w) -> finish()).setOnCancelListener(d -> finish()).show());
            } catch (Exception error) { showOnScreen(message(error)); }
        });
    }

    private void loading(String message) {
        waiting = new AlertDialog.Builder(this).setTitle("Уведомления Okta-Desk").setMessage(message)
                .setOnCancelListener(d -> finish()).show();
    }

    private void onScreen(Runnable render) {
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (waiting != null) { waiting.dismiss(); waiting = null; }
            render.run();
        });
    }

    private void showOnScreen(String message) { onScreen(() -> showError(message)); }

    private void showError(String message) {
        new AlertDialog.Builder(this).setTitle("Уведомления Okta-Desk").setMessage(message)
                .setPositiveButton("Закрыть", (d, w) -> finish()).setOnCancelListener(d -> finish()).show();
    }

    private static String message(Exception error) {
        return error instanceof DeskPushClient.ReplyError ? error.getMessage()
                : "Телефон пока не подключился. Проверьте интернет и повторите проверку в настройках уведомлений.";
    }

    @Override protected void onDestroy() {
        if (waiting != null) waiting.dismiss();
        super.onDestroy();
    }
}
