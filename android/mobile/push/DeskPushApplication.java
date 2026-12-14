package ru.oktabrew.desk.mobile;

import android.app.Application;

public final class DeskPushApplication extends Application {
    @Override public void onCreate() {
        super.onCreate();
        DeskPushClient.initialize(this);
    }
}
