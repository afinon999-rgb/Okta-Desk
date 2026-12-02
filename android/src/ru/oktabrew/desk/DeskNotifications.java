package ru.oktabrew.desk;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;
import com.google.androidbrowserhelper.trusted.DelegationService;
import java.util.Locale;

/** AndroidX verifies the calling browser's signing token before dispatching either callback. */
public final class DeskNotifications extends DelegationService {
    private static final String CHANNEL = "Сообщения Okta-Desk";

    static void prepareChannel(Context context) {
        if (Build.VERSION.SDK_INT >= 26) {
            String id = CHANNEL.toLowerCase(Locale.ROOT).replace(' ', '_') + "_channel_id";
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(id, CHANNEL, NotificationManager.IMPORTANCE_DEFAULT));
        }
    }
    @Override public boolean onAreNotificationsEnabled(String channel) {
        return super.onAreNotificationsEnabled(CHANNEL);
    }
    @Override public boolean onNotifyNotificationWithChannel(String tag, int id, Notification notice, String channel) {
        return super.onNotifyNotificationWithChannel(tag, id, notice, CHANNEL);
    }
}
