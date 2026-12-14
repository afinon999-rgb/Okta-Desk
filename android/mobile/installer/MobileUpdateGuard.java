package ru.oktabrew.desk.mobile;

import android.os.SystemClock;
import android.view.View;
import android.webkit.WebView;

// Only status words cross this boundary. The destination is fixed by the native caller.
final class MobileUpdateGuard {
    private int generation;
    private boolean checking;

    void cancel() {
        generation++;
        checking = false;
    }

    void open(DeskWebActivity activity, WebView web, Runnable openInstaller) {
        open(activity, web, openInstaller, () -> {});
    }

    void open(DeskWebActivity activity, WebView web, Runnable openInstaller, Runnable rejected) {
        if (checking || !activity.trustedPage()) { rejected.run(); return; }
        checking = true;
        poll(activity, web, ++generation, true, SystemClock.uptimeMillis() + 10000L, openInstaller, rejected);
    }

    private boolean active(DeskWebActivity activity, WebView web, int ticket) {
        return checking && ticket == generation && !activity.isFinishing() && !activity.isDestroyed()
            && activity.trustedPage() && web.getWindowVisibility() == View.VISIBLE;
    }

    private void poll(DeskWebActivity activity, WebView web, int ticket, boolean first,
                      long deadline, Runnable openInstaller, Runnable rejected) {
        if (!active(activity, web, ticket)) {
            if (ticket == generation) cancel();
            rejected.run();
            return;
        }
        String script = "typeof window.oktaMobileUpdateStatus === 'function' && window.oktaMobileUpdateStatus(" + first + ")";
        web.evaluateJavascript(script, result -> {
            if (!active(activity, web, ticket)) {
                if (ticket == generation) cancel();
                rejected.run();
                return;
            }
            if ("\"saving\"".equals(result) && SystemClock.uptimeMillis() < deadline) {
                web.postDelayed(() -> poll(activity, web, ticket, false, deadline, openInstaller, rejected), 100L);
                return;
            }
            cancel();
            if ("\"ready\"".equals(result)) openInstaller.run();
            else {
                rejected.run();
                if ("\"draft\"".equals(result)) activity.notice("Сохраните изменения и отправьте или уберите черновик перед обновлением.");
                else activity.notice("Не удалось подтвердить сохранение на телефоне. Проверьте свободное место и повторите обновление.");
            }
        });
    }
}
