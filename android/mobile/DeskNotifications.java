package ru.oktabrew.desk.mobile;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import com.google.androidbrowserhelper.trusted.DelegationService;
import java.util.Locale;

/** AndroidX verifies the calling browser's signing token before dispatching either callback. */
public final class DeskNotifications extends DelegationService {
    private static final String CHAT = "Сообщения Okta-Desk";
    private static final String BANNER = "Всплывающие уведомления Okta-Desk";

    private static String channelId(String name) {
        return name.toLowerCase(Locale.ROOT).replace(' ', '_') + "_channel_id";
    }

    static String prepareChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return CHAT;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        String id = channelId(BANNER);
        if (manager.getNotificationChannel(id) != null) return BANNER;
        NotificationChannel previous = manager.getNotificationChannel(channelId(CHAT));
        if (previous != null && customized(previous)) return CHAT;

        // Android keeps the importance of an existing channel across app updates.
        NotificationChannel next = new NotificationChannel(id, BANNER, NotificationManager.IMPORTANCE_HIGH);
        if (previous != null) {
            next.setSound(previous.getSound(), previous.getAudioAttributes());
            next.setVibrationPattern(previous.getVibrationPattern());
            next.enableVibration(previous.shouldVibrate());
            next.enableLights(previous.shouldShowLights());
            next.setLightColor(previous.getLightColor());
            next.setLockscreenVisibility(previous.getLockscreenVisibility());
            next.setShowBadge(previous.canShowBadge());
        }
        manager.createNotificationChannel(next);
        return BANNER;
    }

    private static boolean customized(NotificationChannel current) {
        return current.getImportance() != NotificationManager.IMPORTANCE_DEFAULT
                || Build.VERSION.SDK_INT >= 29 && current.hasUserSetImportance()
                || Build.VERSION.SDK_INT >= 30 && current.hasUserSetSound()
                || current.getSound() == null && !current.shouldVibrate();
    }

    static boolean openChannelSettings(Activity app) {
        if (!app.getSystemService(NotificationManager.class).areNotificationsEnabled()) return false;
        try {
            app.startActivity(new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, app.getPackageName())
                    .putExtra(Settings.EXTRA_CHANNEL_ID, channelId(prepareChannel(app))));
            return true;
        } catch (ActivityNotFoundException ignored) {
            return false;
        }
    }

    private static boolean isSilent(Notification notice) {
        // Chrome clears the defaults and supplies no sound or vibration for Web Push with silent:true.
        return notice.defaults == 0 && notice.sound == null && (notice.vibrate == null
                || notice.vibrate.length == 0 || notice.vibrate.length == 1 && notice.vibrate[0] == 0);
    }

    private Notification keepSilent(Notification notice) {
        // Android channels supersede per-notification sound settings. Preserve silent delivery
        // even when an older browser did not group the notification to suppress alerts.
        int behavior = (notice.flags & Notification.FLAG_GROUP_SUMMARY) == 0
                ? Notification.GROUP_ALERT_SUMMARY : Notification.GROUP_ALERT_CHILDREN;
        String group = notice.getGroup();
        if (group != null && notice.getGroupAlertBehavior() == behavior) return notice;
        return Notification.Builder.recoverBuilder(this, notice)
                .setGroup(group == null ? "okta_silent" : group)
                .setGroupAlertBehavior(behavior)
                .build();
    }

    @Override public boolean onAreNotificationsEnabled(String channel) {
        return super.onAreNotificationsEnabled(prepareChannel(this));
    }
    @Override public boolean onNotifyNotificationWithChannel(String tag, int id, Notification notice, String channel) {
        String selectedChannel = prepareChannel(this);
        if (BANNER.equals(selectedChannel) && isSilent(notice)) notice = keepSilent(notice);
        return super.onNotifyNotificationWithChannel(tag, id, notice, selectedChannel);
    }
}
