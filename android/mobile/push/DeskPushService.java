package ru.oktabrew.desk.mobile;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

public final class DeskPushService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) {
        DeskPushClient.execute(() -> DeskPushClient.refreshToken(getApplicationContext(), token));
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        if ("1".equals(message.getData().get("reconcile"))) DeskPushClient.sync(this);
        else DeskPushClient.receive(this, message.getData().get("receipt"));
    }
}
