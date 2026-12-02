package ru.oktabrew.desk;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class DeskWebActivity extends Activity {
    private static final int ASK_MICROPHONE = 1802;
    final ExecutorService io = Executors.newSingleThreadExecutor();
    private DeskFiles files;
    private DeskUpdates updates;
    private WebView web;
    private FrameLayout root;
    private LinearLayout offline;
    private TextView errorTitle;
    private Button retry;
    private PermissionRequest microphone;
    private String microphonePage;
    private boolean microphoneDialog;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        microphoneDialog = state != null && state.getBoolean("microphone-dialog");
        files = new DeskFiles(this);
        updates = new DeskUpdates(this);
        CookieManager.getInstance().setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        root = new FrameLayout(this);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 35) root.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() |
                WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });

        attachWeb();
        createOfflineView();
        applyPalette();
        // Fresh starts enter the website's own authentication and format selection.
        String target = getIntent().getStringExtra("page");
        web.loadUrl(target != null && DeskNet.trusted(target) ? target : DeskNet.ORIGIN + "/");
    }

    @Override public void onConfigurationChanged(Configuration config) {
        getTheme().applyStyle(getApplicationInfo().theme, true);
        super.onConfigurationChanged(config);
        applyPalette();
    }

    private int themeColor(int attribute) {
        TypedValue value = new TypedValue();
        getTheme().resolveAttribute(attribute, value, true);
        return value.resourceId == 0 ? value.data : getColorStateList(value.resourceId).getDefaultColor();
    }

    private void attachWeb() {
        web = new WebView(this);
        web.setSaveEnabled(false);
        web.setBackgroundColor(themeColor(android.R.attr.colorBackground));
        configureWeb();
        root.addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
    }

    private void applyPalette() {
        int canvas = themeColor(android.R.attr.colorBackground);
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        root.setBackgroundColor(canvas);
        if (web != null) web.setBackgroundColor(canvas);
        offline.setBackgroundColor(canvas);
        errorTitle.setTextColor(themeColor(android.R.attr.textColorPrimary));
        retry.setTextColor(themeColor(android.R.attr.colorAccent));
        getWindow().setStatusBarColor(canvas);
        getWindow().setNavigationBarColor(!night && Build.VERSION.SDK_INT < 26 ? 0xff172128 : canvas);
        View decor = getWindow().getDecorView();
        int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= 26) light |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        int flags = decor.getSystemUiVisibility();
        decor.setSystemUiVisibility(night ? flags & ~light : flags | light);
    }

    private void createOfflineView() {
        offline = new LinearLayout(this);
        offline.setOrientation(LinearLayout.VERTICAL);
        offline.setGravity(Gravity.CENTER);
        int pad = Math.round(20 * getResources().getDisplayMetrics().density);
        offline.setPadding(pad, pad, pad, pad);
        errorTitle = new TextView(this);
        errorTitle.setGravity(Gravity.CENTER);
        errorTitle.setTextSize(18);
        errorTitle.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        offline.addView(errorTitle, -1, -2);
        retry = new Button(this);
        retry.setText("Повторить"); retry.setAllCaps(false);
        retry.setOnClickListener(view -> {
            if (web == null) attachWeb();
            if (trustedPage()) web.reload();
            else web.loadUrl(DeskNet.ORIGIN + "/");
        });
        offline.addView(retry, -2, -2);
        offline.setVisibility(View.GONE);
        root.addView(offline, new FrameLayout.LayoutParams(-1, -1));
    }

    private void showError(String message) {
        finishMicrophone(false);
        if (web != null) web.setVisibility(View.INVISIBLE);
        errorTitle.setText(message);
        offline.setVisibility(View.VISIBLE);
    }

    @Override public void onPause() {
        updates.pause();
        if (web != null) web.onPause();
        super.onPause();
    }
    @Override public void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        updates.resume();
    }
    @Override protected void onStop() {
        finishMicrophone(false);
        super.onStop();
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("microphone-dialog", microphoneDialog);
    }
    @Override public void onBackPressed() {
        String url = web == null ? null : web.getUrl();
        if (url != null && DeskNet.trusted(url)) {
            Uri uri = Uri.parse(url);
            String hash = uri.getFragment();
            boolean atHome = "/".equals(uri.getPath()) &&
                (hash == null || hash.isEmpty() || "overview".equals(hash));
            if (!atHome && web.canGoBack()) {
                web.goBack();
                return;
            }
        }
        finish();
    }
    @Override protected void onActivityResult(int request, int code, Intent data) {
        super.onActivityResult(request, code, data);
        files.result(request, code, data);
    }
    @Override protected void onDestroy() {
        finishMicrophone(false);
        updates.close(); files.close();
        if (web != null) { web.stopLoading(); root.removeView(web); web.destroy(); }
        io.shutdownNow();
        super.onDestroy();
    }
    void notice(String text) {
        if (!isFinishing() && !isDestroyed()) Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }
    boolean trustedPage() { return web != null && DeskNet.trusted(web.getUrl()); }

    private boolean trustedAudioRequest(PermissionRequest request) {
        String[] resources = request.getResources();
        Uri origin = request.getOrigin();
        return !isFinishing() && !isDestroyed() && trustedPage() && web.isShown() &&
                origin != null && DeskNet.trusted(origin.toString()) && resources != null &&
                resources.length == 1 && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0]);
    }

    private void askMicrophone(PermissionRequest request) {
        if (microphoneDialog || !hasWindowFocus() || !trustedAudioRequest(request)) {
            request.deny();
            return;
        }
        microphone = request;
        microphonePage = web.getUrl();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            finishMicrophone(true);
            return;
        }
        microphoneDialog = true;
        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, ASK_MICROPHONE);
    }

    private void finishMicrophone(boolean allowed) {
        PermissionRequest request = microphone;
        if (request == null) return;
        String page = microphonePage;
        microphone = null;
        microphonePage = null;
        if (allowed && TextUtils.equals(page, web.getUrl()) && trustedAudioRequest(request)) {
            request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else request.deny();
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        if (code != ASK_MICROPHONE) return;
        microphoneDialog = false;
        boolean granted = names.length == 1 && results.length == 1 &&
                Manifest.permission.RECORD_AUDIO.equals(names[0]) && results[0] == PackageManager.PERMISSION_GRANTED &&
                checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        finishMicrophone(granted);
    }

    private void external(Uri uri) {
        String scheme = uri.getScheme();
        if (!("https".equals(scheme) || "tel".equals(scheme) || "mailto".equals(scheme))) return;
        String action = "tel".equals(scheme) ? Intent.ACTION_DIAL : "mailto".equals(scheme) ? Intent.ACTION_SENDTO : Intent.ACTION_VIEW;
        try { startActivity(new Intent(action, uri)); }
        catch (ActivityNotFoundException e) { notice("На устройстве нет приложения для этой ссылки."); }
    }
    void openUpdateSite() {
        openBrowserPage(DeskNet.ORIGIN + "/?install=android");
    }
    private void openBrowserPage(String url) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE);
        // Use the browser explicitly so the verified app link does not re-open our own launcher.
        android.content.pm.ResolveInfo match = getPackageManager().resolveActivity(
            new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.example.com/")).addCategory(Intent.CATEGORY_BROWSABLE),
            android.content.pm.PackageManager.MATCH_DEFAULT_ONLY);
        if (match != null && !getPackageName().equals(match.activityInfo.packageName)
            && !"android".equals(match.activityInfo.packageName)) intent.setPackage(match.activityInfo.packageName);
        else { intent.setSelector(Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)); }
        try { startActivity(intent); }
        catch (ActivityNotFoundException e) { notice("Установите браузер, чтобы открыть эту страницу Okta-Desk."); }
    }
    private static boolean installerLink(String address) {
        if (!DeskNet.trusted(address)) return false;
        Uri uri = Uri.parse(address);
        String path = uri.getEncodedPath();
        return "/api/install/android".equals(path) || ("/".equals(path) && "android".equals(uri.getQueryParameter("install"))) ||
            (path != null && path.matches("/android/Okta-Desk-[0-9]+\\.[0-9]+\\.[0-9]+\\.apk"));
    }
    private boolean navigate(String address) {
        Uri uri = Uri.parse(address);
        if ((DeskNet.ORIGIN + "/android/notification-settings").equals(address) ||
            (DeskNet.ORIGIN + "/android/app-settings").equals(address)) {
            if (trustedPage()) DeskPermissionSettings.open(this, address.endsWith("/notification-settings"));
            return true;
        }
        if ((DeskNet.ORIGIN + "/?notifications=android").equals(address)) {
            if (trustedPage()) openBrowserPage(DeskNet.ORIGIN + "/?notifications=android");
            return true;
        }
        if (installerLink(address)) { if (trustedPage()) openUpdateSite(); return true; }
        if (DeskNet.trusted(address) && "/android/check-update".equals(uri.getEncodedPath())) {
            if (trustedPage()) updates.check(true);
            return true;
        }
        if (DeskNet.trusted(address)) {
            if (!"/signin-with-chatgpt".equals(uri.getPath())) return false;
            openBrowserPage(address);
            return true;
        }
        external(uri); return true;
    }

    private void configureWeb() {
        WebSettings prefs = web.getSettings();
        prefs.setJavaScriptEnabled(true); prefs.setDomStorageEnabled(true);
        prefs.setAllowFileAccess(false); prefs.setAllowContentAccess(false);
        prefs.setAllowFileAccessFromFileURLs(false); prefs.setAllowUniversalAccessFromFileURLs(false);
        prefs.setCacheMode(WebSettings.LOAD_DEFAULT);
        prefs.setUserAgentString(prefs.getUserAgentString() + " OktaDesk/" + DeskUpdates.installedCode(this));
        prefs.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        prefs.setJavaScriptCanOpenWindowsAutomatically(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) { return navigate(url); }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return req.isForMainFrame() && ("GET".equals(req.getMethod()) ?
                    navigate(req.getUrl().toString()) : !DeskNet.trusted(req.getUrl().toString()));
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                // Email login can complete in the same document without onPageFinished.
                if ("/api/state".equals(req.getUrl().getEncodedPath()) && DeskNet.trusted(req.getUrl().toString()))
                    view.post(() -> { if (!isDestroyed() && !isFinishing()) updates.check(false); });
                return null;
            }
            @Override public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (view != web) return;
                CookieManager.getInstance().flush();
                if (DeskNet.trusted(url)) updates.check(false);
            }
            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                if (view != web) return;
                finishMicrophone(false);
                offline.setVisibility(View.GONE); view.setVisibility(View.VISIBLE);
            }
            @Override public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
                if (view == web && microphone != null && !TextUtils.equals(url, microphonePage)) finishMicrophone(false);
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (view == web && req.isForMainFrame()) showError("Не удалось подключиться к Okta-Desk. Проверьте интернет.");
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse response) {
                if (view == web && req.isForMainFrame() && response.getStatusCode() >= 500)
                    showError("Okta-Desk временно недоступен. Попробуйте ещё раз.");
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view == web) {
                    // The old renderer can no longer receive a permission result. Retry creates a fresh WebView.
                    microphone = null;
                    microphonePage = null;
                    web = null;
                    root.removeView(view);
                    view.destroy();
                    showError("Android закрыл рабочий экран. Нажмите «Повторить», чтобы открыть его снова.");
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) { askMicrophone(request); }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                // A cancelled WebView request must never receive the pending system answer.
                if (microphone == request) { microphone = null; microphonePage = null; }
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (!trustedPage()) { result.onReceiveValue(null); return true; }
                return files.choose(result, params);
            }
        });
        web.setDownloadListener((url, agent, name, mime, length) -> {
            if (!trustedPage()) return;
            if (installerLink(url)) openUpdateSite();
            else files.save(url, name, mime);
        });
    }
}
