package ru.oktabrew.desk;

import android.app.AlertDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class DeskUpdates {
    private static final long CHECK_INTERVAL = 15 * 60000L, LATER = 24 * 3600000L;
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final DeskWebActivity app;
    private final SharedPreferences state;
    private final long installedCode;
    private String lastIdentity = "";
    private long checked;
    private int generation;
    private boolean foreground, checking, explicit;
    private AlertDialog dialog;

    DeskUpdates(DeskWebActivity app) {
        this.app = app;
        state = app.getSharedPreferences("release-notice", Context.MODE_PRIVATE);
        installedCode = installedCode(app);
        if (!state.getBoolean("migrated", false)) network.execute(this::discardLegacyCache);
    }

    // An interrupted update from 1.2.0 can leave a private temporary file after upgrading.
    private void discardLegacyCache() {
        app.getSharedPreferences("private-update", Context.MODE_PRIVATE).edit().clear().apply();
        File dir = new File(app.getNoBackupFilesDir(), "updates");
        File[] files = dir.listFiles();
        if (files != null) {
            for (File file : files) {
                if (file.isFile() && !file.delete()) return;
            }
        }
        if (!dir.exists() || dir.delete()) state.edit().putBoolean("migrated", true).apply();
    }

    static long installedCode(Context app) {
        try {
            PackageInfo info = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (PackageManager.NameNotFoundException invalid) {
            throw new IllegalStateException(invalid);
        }
    }

    // Only a one-way session fingerprint can accompany a "Позже" preference.
    private static String identity() {
        String cookies = DeskNet.session();
        if (cookies == null || cookies.isEmpty()) return "";
        String key = cookies;
        for (String pair : cookies.split(";")) {
            String item = pair.trim();
            if (item.startsWith("__Host-okta-desk=")) {
                key = item.substring("__Host-okta-desk=".length());
                break;
            }
        }
        if (key.isEmpty() || "signed-out".equals(key)) return "";
        try {
            byte[] fingerprint = MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8));
            return android.util.Base64.encodeToString(fingerprint, android.util.Base64.NO_WRAP);
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException(unavailable);
        }
    }

    void resume() { foreground = true; check(false); }
    void pause() {
        foreground = false;
        if (checking || (dialog != null && dialog.isShowing())) checked = 0;
        invalidate();
    }
    void close() { pause(); network.shutdownNow(); }
    private void invalidate() {
        generation++;
        checking = false;
        if (dialog != null) { dialog.dismiss(); dialog = null; }
    }
    private boolean current(String who) {
        return foreground && !app.isFinishing() && who.equals(identity());
    }

    void check(boolean manual) {
        if (!foreground) return;
        String who = identity();
        if (!who.equals(lastIdentity)) {
            invalidate();
            checked = 0;
            lastIdentity = who;
        }
        if (who.isEmpty()) {
            if (manual) app.notice("Войдите в рабочий аккаунт для проверки обновлений.");
            return;
        }
        if (dialog != null && dialog.isShowing()) return;
        if (checking) { explicit |= manual; return; }
        long now = SystemClock.elapsedRealtime();
        if (!manual && checked > 0 && now - checked < CHECK_INTERVAL) return;
        checked = now;
        checking = true;
        explicit = manual;
        int request = ++generation;
        network.execute(() -> {
            try {
                UpdateRelease release = UpdateRelease.parse(DeskNet.release());
                app.runOnUiThread(() -> {
                    if (request != generation) return;
                    checking = false;
                    if (!current(who)) return;
                    if (release.code <= installedCode) {
                        if (explicit) app.notice("Установлена актуальная версия Okta-Desk.");
                        return;
                    }
                    boolean deferred = release.code == state.getLong("later", 0) &&
                        who.equals(state.getString("who", "")) && System.currentTimeMillis() < state.getLong("until", 0);
                    if (explicit || !deferred) offer(release, who);
                });
            } catch (Exception err) {
                app.runOnUiThread(() -> {
                    if (request != generation) return;
                    checking = false;
                    if (!explicit || !current(who)) return;
                    app.notice(err instanceof DeskNet.Failure ? err.getMessage() : "Не удалось проверить обновления. Попробуйте позже.");
                });
            }
        });
    }

    private void offer(UpdateRelease release, String who) {
        Runnable later = () -> {
            if (current(who)) state.edit().putLong("later", release.code).putString("who", who)
                .putLong("until", System.currentTimeMillis() + LATER).apply();
        };
        dialog = new AlertDialog.Builder(app).setTitle("Доступно обновление")
            .setMessage("Okta-Desk " + release.name + ". Открыть страницу загрузки в браузере?")
            .setNegativeButton("Позже", (d, w) -> later.run())
            .setPositiveButton("Обновить", (d, w) -> { if (current(who)) app.openUpdateSite(); })
            .setOnCancelListener(d -> later.run()).show();
    }
}
