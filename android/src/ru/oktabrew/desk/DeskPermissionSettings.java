package ru.oktabrew.desk;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.Toast;

public final class DeskPermissionSettings extends Activity {
    static void open(Activity app, boolean notifications) {
        Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", app.getPackageName(), null));
        if (notifications && Build.VERSION.SDK_INT >= 26) {
            try {
                app.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, app.getPackageName()));
                return;
            } catch (ActivityNotFoundException ignored) { }
        }
        try { app.startActivity(details); }
        catch (ActivityNotFoundException e) { Toast.makeText(app, "Откройте настройки Okta-Desk в списке приложений телефона.", Toast.LENGTH_LONG).show(); }
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Uri uri = getIntent().getData();
        if (uri != null && "oktadesk".equals(uri.getScheme()) && "permissions".equals(uri.getHost()) &&
                ("/notifications".equals(uri.getPath()) || "/app".equals(uri.getPath()))) {
            open(this, "/notifications".equals(uri.getPath()));
        }
        finish();
    }
}
