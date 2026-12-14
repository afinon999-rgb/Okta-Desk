package ru.oktabrew.desk.mobile;

import android.os.SystemClock;
import android.view.View;
import android.webkit.WebView;
import org.json.JSONObject;

// Owned by one WebView Activity. Stop, navigation and session changes invalidate the tap.
final class MobileInstallerGate {
    private int generation;
    private boolean pending;
    private String resumeNotice;

    void resume(DeskWebActivity app) {
        if(resumeNotice!=null){app.notice(resumeNotice);resumeNotice=null;}
    }

    void cancel() {
        generation++;
        pending = false;
        resumeNotice=null;
    }

    void open(DeskWebActivity app, WebView web, MobileUpdateGuard guard, JSONObject approved) {
        if (pending || !app.trustedPage() || !app.installerForeground()) return;
        String session = DeskNet.session();
        String page = web.getUrl();
        if (session == null || session.isEmpty()) {
            app.notice("Войдите в рабочий аккаунт и повторите обновление.");
            return;
        }
        pending = true;
        int ticket = ++generation;
        app.notice("Проверяем обновление…");
        new Thread(() -> {
            try {
                JSONObject item = DeskNet.release();
                boolean same = approved == null || sameRelease(approved, item);
                app.runOnUiThread(() -> {
                    if (!valid(app, web, ticket, session, page)) return;
                    if (!same) {
                        fail(app, "Версия обновления изменилась. Проверьте обновление ещё раз.");
                        return;
                    }
                    awaitFocus(app, web, guard, item, approved != null, ticket, session, page,
                            SystemClock.uptimeMillis() + 5000);
                });
            } catch (Exception invalid) {
                app.runOnUiThread(() -> {
                    if (valid(app, web, ticket, session, page)) {
                        fail(app, "Не удалось проверить обновление. Проверьте интернет и повторите попытку.");
                    }
                });
            }
        }, "mobile-update-metadata").start();
    }

    static boolean sameRelease(JSONObject first, JSONObject second) throws Exception {
        return first.getLong("versionCode") == second.getLong("versionCode")
                && first.getString("versionName").equals(second.getString("versionName"))
                && first.getLong("size") == second.getLong("size")
                && first.getString("sha256").equals(second.getString("sha256"));
    }

    private boolean valid(DeskWebActivity app, WebView web, int ticket, String session, String page) {
        if (!pending || ticket != generation) return false;
        if (app.isFinishing() || app.isDestroyed() || !app.trustedPage()
                || !session.equals(DeskNet.session()) || !page.equals(web.getUrl())) {
            cancel();
            if (app.installerForeground()) app.notice("Экран или аккаунт изменился. Повторите обновление.");
            return false;
        }
        return true;
    }

    private void awaitFocus(DeskWebActivity app, WebView web, MobileUpdateGuard guard,
                            JSONObject item, boolean confirmed, int ticket, String session, String page, long deadline) {
        if (!valid(app, web, ticket, session, page)) return;
        if (SystemClock.uptimeMillis() >= deadline) {
            fail(app, "Не удалось открыть обновление. Вернитесь в приложение и повторите попытку.");
            return;
        }
        if (!app.installerForeground() || !app.hasWindowFocus() || !web.isShown()
                || web.getWindowVisibility() != View.VISIBLE) {
            web.postDelayed(() -> awaitFocus(app, web, guard, item, confirmed, ticket, session, page, deadline), 100);
            return;
        }
        guard.open(app, web, () -> {
            if (!valid(app, web, ticket, session, page)) return;
            if (!app.installerForeground() || !app.hasWindowFocus()) {
                awaitFocus(app, web, guard, item, confirmed, ticket, session, page, deadline);
                return;
            }
            cancel();
            try {
                android.content.Intent intent=MobileInstallerActivity.metadata(app,
                        confirmed?MobileInstallerActivity.class:MobileUpdateActivity.class,item);
                if(!confirmed)intent.setAction(android.content.Intent.ACTION_VIEW)
                        .setData(android.net.Uri.parse("oktadeskmobile://update/mobile"));
                app.startActivity(intent);
            } catch (Exception invalid) {
                app.notice("Не удалось открыть обновление. Повторите попытку.");
            }
        }, () -> {
            if(ticket==generation)cancel();
        });
    }

    private void fail(DeskWebActivity app, String message) {
        cancel();
        if (app.installerForeground()) app.notice(message);
        else resumeNotice=message;
    }
}
