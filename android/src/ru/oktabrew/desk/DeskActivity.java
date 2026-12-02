package ru.oktabrew.desk;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.CookieManager;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;
import androidx.browser.trusted.Token;
import com.google.androidbrowserhelper.trusted.SharedPreferencesTokenStore;
import com.google.androidbrowserhelper.trusted.SessionStore;
import com.google.androidbrowserhelper.trusted.TwaLauncher;
import com.google.androidbrowserhelper.trusted.TwaProviderPicker;

public final class DeskActivity extends Activity {
    private static final int ASK_NOTICES = 1801;
    private TwaLauncher launcher;
    private boolean opening, trustedSession;
    private SharedPreferences device;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        device = getSharedPreferences("desk-device", MODE_PRIVATE);
        DeskNotifications.prepareChannel(this);
        if (Build.VERSION.SDK_INT >= 33 && !device.getBoolean("asked-notifications", false)) {
            device.edit().putBoolean("asked-notifications", true).apply();
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTICES);
                return;
            }
        }
        openWorkspace();
    }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] result) {
        super.onRequestPermissionsResult(request, permissions, result);
        if (request == ASK_NOTICES) openWorkspace();
    }

    private void openWorkspace() {
        if (opening || isFinishing()) return;
        opening = true;
        Uri input = getIntent().getData();
        Uri url = input != null && DeskNet.trusted(input.toString()) ? input : Uri.parse(DeskNet.ORIGIN + "/");
        if ("/android/notification-settings".equals(url.getPath()) || "/android/app-settings".equals(url.getPath())) {
            DeskPermissionSettings.open(this, "/android/notification-settings".equals(url.getPath()));
            finish(); return;
        }
        final Uri page;
        String path = url.getEncodedPath();
        if ("/register".equals(path) || "/register/".equals(path) || "/recover".equals(path) ||
                "/recover/".equals(path) || "/".equals(path) || path == null || path.isEmpty()) page = url;
        else if ("/api/install/android".equals(path) || path.startsWith("/android/Okta-Desk-"))
            page = Uri.parse(DeskNet.ORIGIN + "/?install=android");
        else page = Uri.parse(DeskNet.ORIGIN + "/");
        PackageManager pm = getPackageManager();
        TwaProviderPicker.Action choice = TwaProviderPicker.pickProvider(pm);
        if (choice.launchMode != TwaProviderPicker.LaunchMode.TRUSTED_WEB_ACTIVITY || !trustedBrowser(pm, choice.provider)) {
            fallback(page); return;
        }
        // Only the selected browser and our canonical HTTPS origin receive a trusted session.
        // ABH 2.7.3 stores a token as soon as it tries to bind. Persist it only after a browser session exists.
        SharedPreferencesTokenStore verified = new SharedPreferencesTokenStore(this) {
            @Override public void store(Token token) {
                if (trustedSession || token == null) super.store(token);
            }
        };
        // The TokenStore overload takes a resolved session ID. ABH unboxes this value.
        launcher = new TwaLauncher(this, choice.provider, SessionStore.makeSessionId(getTaskId()), verified);
        Uri entry = page.buildUpon().appendQueryParameter("desk_android", String.valueOf(DeskUpdates.installedCode(this))).build();
        launcher.launch(new TrustedWebActivityIntentBuilder(entry), null, null,
            () -> {
                trustedSession = true;
                verified.setVerifiedProvider(choice.provider, pm);
                device.edit().putBoolean("browser-session", true).apply();
            },
            (context, builder, provider, done) -> fallback(page));
    }
    private boolean trustedBrowser(PackageManager pm, String provider) {
        if (provider == null) return false;
        Intent generic = new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.example.com/")).addCategory(Intent.CATEGORY_BROWSABLE);
        ResolveInfo preferred = pm.resolveActivity(generic, PackageManager.MATCH_DEFAULT_ONLY);
        if (preferred != null && provider.equals(preferred.activityInfo.packageName)) return true;
        try {
            ApplicationInfo app = pm.getApplicationInfo(provider, 0);
            return (app.flags & ApplicationInfo.FLAG_SYSTEM) != 0 ||
                    ("com.android.chrome".equals(provider) && "com.android.vending".equals(pm.getInstallerPackageName(provider)));
        } catch (PackageManager.NameNotFoundException ignored) { return false; }
    }
    private void fallback(Uri url) {
        trustedSession = false;
        new SharedPreferencesTokenStore(this).store(null);
        Runnable enter = () -> {
            if (isDestroyed() || isFinishing()) return;
            device.edit().putBoolean("browser-session", false).apply();
            startActivity(new Intent(this, DeskWebActivity.class).putExtra("page", url.toString()));
            finish();
        };
        // A browser sign-out must never resurrect a different, old WebView login.
        if (device.getBoolean("browser-session", false)) {
            CookieManager cookies = CookieManager.getInstance();
            cookies.removeAllCookies(ignored -> { cookies.flush(); enter.run(); });
        } else enter.run();
    }
    @Override public void onRestart() {
        super.onRestart();
        if (opening) finish();
    }
    @Override public void onDestroy() {
        if (launcher != null) launcher.destroy();
        super.onDestroy();
    }
}
