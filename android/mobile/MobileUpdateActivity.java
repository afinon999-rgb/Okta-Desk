package ru.oktabrew.desk.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import org.json.JSONObject;

// An exported Intent is never proof of a tap. Review current metadata, then require a native tap.
public final class MobileUpdateActivity extends Activity {
    private boolean foreground, reviewed;
    private JSONObject item;
    private AlertDialog dialog;
    private Runnable pendingScreen;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            Uri uri = getIntent().getData();
            if (!Intent.ACTION_VIEW.equals(getIntent().getAction()) || uri == null ||
                    !"oktadeskmobile://update/mobile".equals(uri.toString())) {
                throw new Exception();
            }
            item = MobileInstallerActivity.metadata(getIntent());
            if (item.getInt("versionCode") <= DeskUpdates.installedCode(this)) throw new Exception();
        } catch (Exception invalid) {
            finish();
        }
    }

    private void review() {
        if (dialog != null) dialog.dismiss();
        dialog = new AlertDialog.Builder(this).setTitle("Обновление Mobile")
                .setMessage("Проверяем обновление…")
                .setNegativeButton("Отмена", (d, w) -> finish()).setOnCancelListener(d -> finish()).show();
        new Thread(() -> {
            try {
                MobileInstallerActivity.currentHead(item);
                screen(() -> {
                    if (dialog != null) dialog.dismiss();
                    dialog = new AlertDialog.Builder(this)
                            .setTitle("Okta-Desk Mobile " + item.optString("versionName"))
                            .setMessage("Загрузить обновление приложения? После загрузки Android попросит подтвердить обновление.")
                            .setPositiveButton("Загрузить", (d, w) -> startDownload())
                            .setNegativeButton("Отмена", (d, w) -> finish())
                            .setOnCancelListener(d -> finish()).show();
                });
            } catch (Exception invalid) {
                screen(() -> {
                    if (dialog != null) dialog.dismiss();
                    dialog = new AlertDialog.Builder(this).setTitle("Не удалось проверить обновление")
                            .setMessage("Проверьте интернет и повторите попытку в Okta-Desk Mobile.")
                            .setPositiveButton("Повторить", (d, w) -> review())
                            .setNegativeButton("Закрыть", (d, w) -> finish())
                            .setOnCancelListener(d -> finish()).show();
                });
            }
        }, "mobile-update-review").start();
    }

    private void screen(Runnable render) {
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (foreground) render.run();
            else pendingScreen = render;
        });
    }

    private void startDownload() {
        if (!foreground || isFinishing()) return;
        try {
            startActivity(MobileInstallerActivity.metadata(this, MobileInstallerActivity.class, item));
            finish();
        } catch (Exception invalid) {
            finish();
        }
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        Runnable resume = pendingScreen;
        pendingScreen = null;
        if (resume != null) resume.run();
        if (!reviewed && item != null && !isFinishing()) {
            reviewed = true;
            review();
        }
    }

    @Override protected void onPause() {
        foreground = false;
        super.onPause();
    }

    @Override protected void onStop() {
        finish();
        super.onStop();
    }

    @Override protected void onDestroy() {
        pendingScreen = null;
        if (dialog != null) dialog.dismiss();
        super.onDestroy();
    }
}
