package ru.oktabrew.desk.mobile;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
public final class DeskPushService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) {
        DeskPushClient.refreshToken(getApplicationContext(), token);
    }
    @Override public void onMessageReceived(RemoteMessage message) {
        if ("1".equals(message.getData().get("reconcile"))) DeskPushClient.refresh(getApplicationContext());
        else DeskPushClient.receive(this, message.getData().get("receipt"));
    }
}
