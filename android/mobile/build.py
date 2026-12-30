"""Build the separate Okta-Desk Mobile unsigned APK, using the existing Android toolchain."""

import argparse
import os
from pathlib import Path
import re
import shutil
import ssl
import subprocess
import tempfile
import xml.etree.ElementTree as ET


ANDROID = Path(__file__).resolve().parents[1]
LEGACY = "ru.oktabrew.desk"
MOBILE = "ru.oktabrew.desk.mobile"
XMLNS = "http://schemas.android.com/apk/res/android"
ATTR = "{" + XMLNS + "}"
SITE = "https://desk.oktabrew.ru"
TEST_SITE = "https://localhost:8443"
ET.register_namespace("android", XMLNS)


def edit_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Android source changed. Review the mobile variant at {old!r}.")
    return text.replace(old, new)


def prepare(source, version_name, version_code, test_ca):
    for name in ("res", "twa"):
        shutil.copytree(ANDROID / name, source / name)
    shutil.copyfile(ANDROID / "build-unsigned.sh", source / "build-unsigned.sh")
    manifest = ET.parse(ANDROID / "AndroidManifest.xml")
    root = manifest.getroot()
    if root.get("package") != LEGACY:
        raise ValueError("Unexpected legacy package")
    root.set("package", MOBILE)
    root.set(ATTR + "versionCode", str(version_code))
    root.set(ATTR + "versionName", version_name)
    app = root.find("application")
    provider = app.find("provider")
    if provider.get(ATTR + "authorities") != LEGACY + ".capture":
        raise ValueError("Review the Android content provider before building")
    provider.set(ATTR + "authorities", MOBILE + ".capture")
    for data in app.findall(".//intent-filter/data"):
        if data.get(ATTR + "scheme") == "oktadesk":
            data.set(ATTR + "scheme", "oktadeskmobile")
    if version_code >= 14:
        native_push = ET.parse(ANDROID / "mobile/push/manifest.xml").getroot()
        for permission in native_push.findall("uses-permission"):
            root.insert(1, permission)
        root.find("queries").extend(native_push.find("queries"))
        app.set(ATTR + "name", native_push.find("application").get(ATTR + "name"))
        app.extend(native_push.find("application"))
    if version_code >= 15:
        ET.SubElement(root, "uses-permission", {ATTR+"name":"android.permission.REQUEST_INSTALL_PACKAGES"})
        ET.SubElement(app,"activity",{ATTR+"name":".MobileInstallerActivity",ATTR+"exported":"false",ATTR+"configChanges":"orientation|screenSize|keyboardHidden|uiMode"})
        entry=ET.SubElement(app,"activity",{ATTR+"name":".MobileUpdateActivity",ATTR+"exported":"true",ATTR+"configChanges":"orientation|screenSize|keyboardHidden|uiMode"})
        intent=ET.SubElement(entry,"intent-filter")
        ET.SubElement(intent,"action",{ATTR+"name":"android.intent.action.VIEW"})
        for category in ("android.intent.category.DEFAULT","android.intent.category.BROWSABLE"):
            ET.SubElement(intent,"category",{ATTR+"name":category})
        ET.SubElement(intent,"data",{ATTR+"scheme":"oktadeskmobile",ATTR+"host":"update",ATTR+"path":"/mobile"})
        query = ET.SubElement(root.find("queries"), "intent")
        ET.SubElement(query,"action",{ATTR+"name":"android.intent.action.VIEW"})
        ET.SubElement(query,"data",{ATTR+"mimeType":"application/vnd.android.package-archive"})
        ET.SubElement(app,"provider",{ATTR+"name":".MobileUpdateFiles",ATTR+"authorities":MOBILE+".update",ATTR+"exported":"false",ATTR+"grantUriPermissions":"true"})
    if test_ca:
        # A rehearsal has no production link handlers, account or trust anchor.
        activity = app.find("activity")
        for intent in activity.findall("intent-filter"):
            if intent.find("data") is not None:
                activity.remove(intent)
        app.set(ATTR + "testOnly", "true")
        app.set(ATTR + "networkSecurityConfig", "@xml/pilot_network")
        pem = test_ca.read_text(encoding="ascii").strip()
        if not re.fullmatch(r"-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----", pem):
            raise ValueError("Expected one public test CA certificate")
        ssl.PEM_cert_to_DER_cert(pem)
        raw = source / "res/raw"
        raw.mkdir(exist_ok=True)
        (raw / "pilot_ca.pem").write_text(pem + "\n", encoding="ascii")
        xml = source / "res/xml"
        xml.mkdir(exist_ok=True)
        (xml / "pilot_network.xml").write_text(
            '<network-security-config><domain-config cleartextTrafficPermitted="false">'
            '<domain includeSubdomains="false">localhost</domain><trust-anchors>'
            '<certificates src="@raw/pilot_ca"/></trust-anchors></domain-config></network-security-config>\n')
    if version_code >= 21:
        ET.SubElement(app,"service",{ATTR+"name":".DeskPushRetryJob",ATTR+"exported":"false",ATTR+"permission":"android.permission.BIND_JOB_SERVICE"})
    if version_code >= 17:
        icon = app.find("service[@" + ATTR + "name='.DeskNotifications']/meta-data")
        if icon is None or icon.get(ATTR + "resource") != "@drawable/desk_mark":
            raise ValueError("Unexpected delegated notification icon")
        icon.set(ATTR + "resource", "@drawable/desk_notification")
    manifest.write(source / "AndroidManifest.xml", encoding="utf-8", xml_declaration=True)

    values = source / "res/values/app.xml"
    text = edit_once(values.read_text(), '>Okta-Desk<', '>Okta-Desk · Тест<' if test_ca else '>Okta-Desk<' if version_code >= 17 else '>Okta-Desk Mobile<')
    values.write_text(text.replace(SITE, TEST_SITE) if test_ca else text)
    if version_code >= 16:
        # Preserve every generated legacy input; only future Mobile variants pin
        # the dark shell used by the web client.
        palette_edits = {
            "values": [("#E5D5B8", "#101B35"), ("#172D40", "#F6F1E4"),
                       ("#003B82", "#AFC5FF"),
                       ("Theme.Material.Light.NoActionBar", "Theme.Material.NoActionBar"),
                       ('windowLightStatusBar">true', 'windowLightStatusBar">false'),
                       ('navigationBarColor">#172128', 'navigationBarColor">@color/desk_canvas')],
            "values-night": [("#172128", "#101B35"), ("#ECE4D5", "#F6F1E4"),
                             ("#9FC5E5", "#AFC5FF")],
        }
        for directory, edits in palette_edits.items():
            palette = source / "res" / directory / "app.xml"
            text = palette.read_text()
            for old, new in edits:
                text = edit_once(text, old, new)
            text = edit_once(text, 'statusBarColor">@color/desk_canvas', 'statusBarColor">@color/desk_status')
            text = edit_once(text, 'navigationBarColor">@color/desk_canvas', 'navigationBarColor">@color/desk_navigation')
            text = edit_once(text, '</resources>', '    <color name="desk_status">#1D3793</color>\n    <color name="desk_navigation">#192849</color>\n</resources>')
            palette.write_text(text)
    rules = source / "twa/keep-rules.pro"
    rules.write_text(edit_once(rules.read_text(), LEGACY + ".**", MOBILE + ".**"))
    java = source / "src" / Path(*MOBILE.split("."))
    java.mkdir(parents=True)
    shutil.copyfile(ANDROID / "mobile/MobileUpdateGuard.java", java / "MobileUpdateGuard.java")
    if version_code >= 15:
        shutil.copyfile(ANDROID / "mobile/installer/MobileUpdateGuard.java", java / "MobileUpdateGuard.java")
    if version_code >= 15:
        for name in ("MobileInstallerActivity","MobileUpdateActivity","MobileUpdateFiles","MobileInstallerGate","MobileInstallerCheckpoint","MobileWebRelease"):
            shutil.copyfile(ANDROID / "mobile" / (name+".java"),java / (name+".java"))
    replacements = {
        "CameraFiles": [(LEGACY + ".capture", MOBILE + ".capture")],
        "DeskPermissionSettings": [('"oktadesk".equals', '"oktadeskmobile".equals')],
        "DeskNet": [('"/api/mobile/release"', '"/api/mobile/release/mobile"')],
        "DeskActivity": [('"/?install=android"', '"/android-mobile/install"'),
                         ('.appendQueryParameter("desk_android"', '.appendQueryParameter("desk_package", "mobile").appendQueryParameter("desk_android"')],
        "DeskWebActivity": [('private WebView web;', 'private WebView web;\n    private final MobileUpdateGuard installerGuard = new MobileUpdateGuard();'),
                            ('super.onDestroy();', 'installerGuard.cancel();\n        super.onDestroy();'),
                            ('onPageStarted(WebView view, String url, Bitmap icon) {', 'onPageStarted(WebView view, String url, Bitmap icon) {\n                installerGuard.cancel();'),
                            ('openBrowserPage(DeskNet.ORIGIN + "/?install=android");', 'installerGuard.open(this, web, () -> openBrowserPage(DeskNet.ORIGIN + "/?install=android"));'),
                            ('"/?install=android"', '"/android-mobile/install"'),
                            ('return "/api/install/android".equals(path)', 'return "/android-mobile/install".equals(path) || "/download/android/mobile.apk".equals(path) || "/api/install/android".equals(path)'),
                            ('+ " OktaDesk/"', '+ " OktaDeskMobile OktaDesk/"')],
    }
    if version_code >= 13:
        # ZIP stores local time and filesystem timestamps unless the dex entry is normalized.
        script = source / "build-unsigned.sh"
        script.write_text(edit_once(script.read_text(), 'zip -q -0 "$project_tmp/base.apk" classes.dex',
                                    'export TZ=UTC && touch -t 200001010000 classes.dex && zip -X -q -0 "$project_tmp/base.apk" classes.dex'))
        shutil.copyfile(ANDROID / "mobile/VideoCapture.java", java / "VideoCapture.java")
        shutil.copyfile(ANDROID / "mobile/DeskNotifications.java", java / "DeskNotifications.java")
        replacements["DeskPermissionSettings"].append((
            "if (notifications && Build.VERSION.SDK_INT >= 26) {",
            "if (notifications && Build.VERSION.SDK_INT >= 26) {\n"
            "            if (DeskNotifications.openChannelSettings(app)) return;",
        ))
        replacements["DeskWebActivity"].extend([
            ("private WebView web;", "private WebView web;\n    private final VideoCapture videoCapture = new VideoCapture();"),
            ("return files.choose(result, params);",
             "return videoCapture.start(DeskWebActivity.this, view, params, result) || files.choose(result, params);"),
            ("files.result(request, code, data);", "if (!videoCapture.result(request, code, data, web)) files.result(request, code, data);"),
            ("installerGuard.cancel();\n        super.onDestroy();", "videoCapture.cancel();\n        installerGuard.cancel();\n        super.onDestroy();"),
            ("onPageStarted(WebView view, String url, Bitmap icon) {\n                installerGuard.cancel();",
             "onPageStarted(WebView view, String url, Bitmap icon) {\n                videoCapture.cancel();\n                installerGuard.cancel();"),
        ])
    if version_code >= 14:
        push = ANDROID / "mobile/push"
        for item in push.glob("*.java"):
            shutil.copyfile(item, java / item.name)
        shutil.copyfile(push / "libraries.lock.json", source / "twa/firebase-libraries.lock.json")
        rules.write_text(rules.read_text() + (push / "keep-rules.pro").read_text())
        notices = java / "DeskNotifications.java"
        notices.write_text(edit_once(notices.read_text(), "private static String channelId", "static String channelId"))
        replacements["DeskActivity"].append(("DeskNotifications.prepareChannel(this);",
            "DeskNotifications.prepareChannel(this);\n        DeskPushClient.refresh(getApplicationContext());"))
        replacements["DeskWebActivity"].append(("private boolean navigate(String address) {\n        Uri uri = Uri.parse(address);",
            "private boolean navigate(String address) {\n        Uri uri = Uri.parse(address);\n"
            "        if (DeskNet.trusted(address) && \"/android/connect-notifications\".equals(uri.getPath())) {\n"
            "            if (trustedPage()) DeskPushActivity.open(this, uri.getFragment());\n"
            "            return true;\n        }"))
    if version_code >= 15:
        replacements["DeskUpdates"]=[('"Okta-Desk " + release.name + ". Открыть страницу загрузки в браузере?"',
            '"Okta-Desk Mobile " + release.name + ". После загрузки Android попросит подтвердить обновление."')]
        replacements["UpdateRelease"]=[
            ('final long code;', 'final org.json.JSONObject metadata;\n    final long code;'),
            ('private UpdateRelease(long code, String name)', 'private UpdateRelease(long code, String name, org.json.JSONObject metadata)'),
            ('this.code = code;', 'this.metadata=metadata;\n        this.code = code;'),
            ('new UpdateRelease(code, name)', 'new UpdateRelease(code, name, new org.json.JSONObject(data.toString()))')]
        replacements["DeskUpdates"].append(('app.openUpdateSite();','app.openConfirmedUpdate(release.metadata);'))
        replacements["DeskUpdates"].append(('if (who.isEmpty()) {\n            if (manual) app.notice("Войдите в рабочий аккаунт для проверки обновлений.");\n            return;\n        }',
            'if (who.isEmpty()) {\n            if(android.text.TextUtils.isEmpty(DeskNet.session()))app.checkWebInstaller(manual);\n            else if(manual)app.notice("Войдите в рабочий аккаунт для проверки обновлений.");\n            return;\n        }'))
        replacements["DeskWebActivity"].extend([
            ('web = new WebView(this);', 'if(webRelease!=null)webRelease.cancel();\n        webRelease=null;\n        installerStateSeen=false;\n        web = new WebView(this);'),
            ('private WebView web;', 'private WebView web;\n    private MobileWebRelease webRelease;\n    private boolean installerStateSeen;\n    void checkWebInstaller(boolean manual){if(web!=null&&(manual||installerStateSeen)){if(webRelease==null)webRelease=new MobileWebRelease(this,web,installerGuard);webRelease.check(manual);}}'),
            ('view.post(() -> { if (!isDestroyed() && !isFinishing()) updates.check(false); });', 'view.post(() -> { if (!isDestroyed() && !isFinishing()){installerStateSeen=true;updates.check(false);} });'),
            ('super.onStop();', 'if(webRelease!=null)webRelease.cancel();\n        super.onStop();'),
            ('super.onDestroy();', 'if(webRelease!=null)webRelease.cancel();\n        super.onDestroy();'),
            ('if (view != web) return;\n                finishMicrophone(false);', 'if (view != web) return;\n                installerStateSeen=false;\n                if(webRelease!=null)webRelease.cancel();\n                finishMicrophone(false);')])

        replacements["DeskWebActivity"].extend([
            ('private WebView web;', 'private WebView web;\n    private final MobileInstallerGate installerGate=new MobileInstallerGate();\n    private boolean installerResumed;\n    boolean installerForeground(){return installerResumed;}\n    void openConfirmedUpdate(org.json.JSONObject item){installerGate.open(this,web,installerGuard,item);}'),
            ('super.onResume();', 'super.onResume();\n        installerResumed=true;\n        installerGate.resume(this);'),
            ('super.onPause();', 'installerResumed=false;\n        super.onPause();'),
            ('super.onStop();', 'installerGate.cancel();\n        super.onStop();'),
            ('super.onDestroy();', 'installerGate.cancel();\n        super.onDestroy();'),
            ('onPageStarted(WebView view, String url, Bitmap icon) {', 'onPageStarted(WebView view, String url, Bitmap icon) {\n                installerGate.cancel();')])
        replacements["DeskWebActivity"].append((
            'installerGuard.open(this, web, () -> openBrowserPage(DeskNet.ORIGIN + "/android-mobile/install"));',
            'installerGuard.open(this, web, () -> installerGate.open(this, web, installerGuard, null));'))
    if version_code >= 16:
        replacements["DeskWebActivity"].extend([
            ('        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;\n', ''),
            ('!night && Build.VERSION.SDK_INT < 26 ? 0xff172128 : canvas', 'canvas'),
            ('night ? flags & ~light : flags | light', 'flags & ~light'),
            ('private FrameLayout root;', 'private FrameLayout root;\n    private int statusInset, navigationInset;'),
            ('            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);',
             '            android.graphics.Insets systemBars = insets.getInsets(WindowInsets.Type.systemBars());\n'
             '            statusInset = systemBars.top; navigationInset = systemBars.bottom;\n'
             '            root.invalidate();\n'
             '            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);'),
            ('root.setBackgroundColor(canvas);', '''root.setBackground(new android.graphics.drawable.Drawable() {
            private final android.graphics.Paint paint = new android.graphics.Paint();
            @Override public void draw(android.graphics.Canvas target) {
                android.graphics.Rect bounds = getBounds();
                target.drawColor(canvas);
                paint.setColor(0xff1d3793);
                target.drawRect(bounds.left, bounds.top, bounds.right, bounds.top + statusInset, paint);
                paint.setColor(0xff192849);
                target.drawRect(bounds.left, bounds.bottom - navigationInset, bounds.right, bounds.bottom, paint);
            }
            @Override public void setAlpha(int alpha) {}
            @Override public void setColorFilter(android.graphics.ColorFilter filter) {}
            @Override public int getOpacity() { return android.graphics.PixelFormat.OPAQUE; }
        });'''),
            ('getWindow().setStatusBarColor(canvas);', 'getWindow().setStatusBarColor(0xff1d3793);'),
            ('getWindow().setNavigationBarColor(canvas);', '''getWindow().setNavigationBarColor(0xff192849);
        if (Build.VERSION.SDK_INT >= 29) {
            getWindow().setStatusBarContrastEnforced(false);
            getWindow().setNavigationBarContrastEnforced(false);
        }'''),
        ])
    if not test_ca:
        # External links can reach the verified native activity on an installed phone.
        old = '"/api/install/android".equals(path) || path.startsWith("/android/Okta-Desk-")'
        new = ('"/android-mobile/install".equals(path) || "/download/android/mobile.apk".equals(path) || '
               '"/download/android/latest.apk".equals(path) || ' + old)
        replacements["DeskActivity"].append((old, new))
        replacements["DeskWebActivity"].append(('return "/android-mobile/install".equals(path)',
            'return "/download/android/latest.apk".equals(path) || "/android-mobile/install".equals(path)'))
    if test_ca:
        replacements["DeskNet"] += [('"desk.oktabrew.ru"', '"localhost"'),
                                    ('"https://" + HOST', '"https://" + HOST + ":8443"'),
                                    ('(uri.getPort() == -1 || uri.getPort() == 443)', 'uri.getPort() == 8443')]
    for path in (ANDROID / "src" / Path(*LEGACY.split("."))).glob("*.java"):
        if version_code >= 13 and path.stem == "DeskNotifications":
            continue
        text = edit_once(path.read_text(), "package " + LEGACY + ";", "package " + MOBILE + ";")
        for old, new in replacements.pop(path.stem, []):
            text = edit_once(text, old, new)
        (java / path.name).write_text(text)
    if version_code >= 17:
        shutil.copyfile(ANDROID / "mobile/desk_notification.xml", source / "res/drawable/desk_notification.xml")
        push_client = java / "DeskPushClient.java"
        push_client.write_text(edit_once(push_client.read_text(), "setSmallIcon(R.drawable.desk_mark)",
                                         "setSmallIcon(R.drawable.desk_notification)"))
        label = "Okta-Desk · Тест" if test_ca else "Okta-Desk"
        for name in ("DeskUpdates", "MobileInstallerActivity", "MobileWebRelease"):
            path = java / (name + ".java")
            path.write_text(path.read_text().replace("Okta-Desk Mobile", label))
    if version_code >= 18:
        # Overlay only the new generation; 12–17 and legacy retain frozen input bytes.
        (source / "res/drawable/desk_notification.xml").unlink()
        shutil.copytree(ANDROID / "mobile/icon18/res", source / "res", dirs_exist_ok=True)
    if version_code >= 19:
        # Native notification cards only. Archive inputs through Mobile18 stay frozen.
        for path in (ANDROID / "mobile/push19").glob("*.java"):
            shutil.copyfile(path, java / path.name)
    if version_code >= 20:
        # Installation handoff only. Archive inputs through Mobile19 stay frozen.
        installer = (ANDROID / "mobile/installer20/MobileInstallerActivity.java").read_text()
        label = "Okta-Desk · Тест" if test_ca else "Okta-Desk"
        (java / "MobileInstallerActivity.java").write_text(installer.replace("Okta-Desk Mobile", label))
    if version_code >= 21:
        for path in (ANDROID / "mobile/push21").glob("*.java"):
            shutil.copyfile(path, java / path.name)
        client = java / "DeskPushClient.java"
        client.write_text(edit_once(client.read_text(), "setSmallIcon(R.drawable.desk_mark)", "setSmallIcon(R.drawable.desk_notification)"))
        for name in ("DeskActivity", "DeskWebActivity"):
            path = java / (name+".java")
            text = path.read_text()
            if name == "DeskActivity":
                text = edit_once(text, "    private void openWorkspace() {", "    @Override public void onResume() { super.onResume(); DeskPushClient.refresh(getApplicationContext()); }\n    private void openWorkspace() {")
            else:
                text = edit_once(text, "super.onResume();", "super.onResume();\n        DeskPushClient.refresh(getApplicationContext());")
            path.write_text(text)
    if version_code >= 22:
        # Keep the generated input for Mobile 21 and earlier byte-identical.
        refresh_token_registration(java)
    if replacements:
        raise ValueError(f"Missing Android components: {', '.join(replacements)}")


def refresh_token_registration(java):
    client = java / "DeskPushClient.java"
    client.write_text(edit_once(client.read_text(),
        "String ignored) { DeskPushRetry.wake(context); }",
        "String ignored) { DeskPushRetry.tokenChanged(context); }"))
    target = java / "DeskPushRetry.java"
    text = edit_once(target.read_text(), "    static void wake(Context context) {", """    // One worker owns the queue. A rotation keeps the existing durable token
    // request pending until the server confirms the latest Firebase value.
    // No token, counter or new identifier is added to SharedPreferences.
    private static volatile boolean newerToken;
    static void tokenChanged(Context context) {
        synchronized (lock) {
            newerToken = true;
            wake(context);
        }
    }
    // A new registration must not inherit the last milliseconds of the old one.
    // Keep both the service's minimum delay and the initial privacy limit.
    private static boolean deferCurrent(Context context, ArrayList<JSONObject> rows, int i, long retryAt) {
        JSONObject row = rows.get(i);
        long due = Math.max(retryAt, row.optLong("retryAt"));
        long keep = row.optLong("remember");
        try {
            if (due >= keep) rows.remove(i);
            else row.put("retryAt", due).put("attempt", 0)
                    .put("deadline", Math.min(keep, due + LIFE));
            return write(context, rows);
        } catch (Exception error) { return false; }
    }
    static void wake(Context context) {""")
    text = edit_once(text,
        '            for (JSONObject row : rows) if (receipt.equals(row.optString("receipt"))) return true;',
        """            for (int i = 0; i < rows.size(); i++) {
                JSONObject row = rows.get(i);
                if (!receipt.equals(row.optString("receipt"))) continue;
                if (!"token".equals(stage)) return true;
                if (row.optLong("deadline") > clock.now())
                    return !newerToken || deferCurrent(context, rows, i, clock.now());
                rows.remove(i); // The phone slept through the old token request's deadline.
                break;
            }""")
    text = edit_once(text, 'row.optLong("retryAt") <= clock.now()) return row;',
        """row.optLong("retryAt") <= clock.now()) {
                    if ("token".equals(stage)) newerToken = false;
                    return row;
                }""")
    text = edit_once(text, '                    if ("token-done".equals(stage)) rows.remove(i);',
        """                    // A stale completion cannot retire a pending refresh.
                    // Preserve provider backoff on a transient refusal.
                    if ("token".equals(entry.optString("stage"))) {
                        JSONObject pending = rows.get(i);
                        // A rotation can replace an expired marker during the request.
                        // Carry the delay to the current slot, never the old payload.
                        if (newerToken && retryAt > 0) return deferCurrent(context, rows, i, retryAt);
                        if (entry.optLong("deadline") != pending.optLong("deadline") ||
                                newerToken && retryAt == 0) return false;
                    }
                    if ("token-done".equals(stage)) rows.remove(i);""")
    text = edit_once(text, "                    if (status == 401) {",
        """                    if ("token".equals(entry.optString("stage")) && status >= 200 && status < 300) status = 0;
                    if (status == 401) {""")
    text = edit_once(text, '            DeskPushClient.request("token", new JSONObject().put("token", token), identity);',
        """            if (newerToken) return;
            JSONObject reply = DeskPushClient.request("token", new JSONObject().put("token", token), identity);
            if (!Boolean.TRUE.equals(reply.opt("enabled"))) throw new java.io.IOException("Unconfirmed push registration");""")
    target.write_text(text)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version-name", required=True)
    parser.add_argument("--version-code", type=int, required=True)
    parser.add_argument("--test-ca", type=Path, help="Build an adb-only test APK using a public loopback fixture CA")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", args.version_name) or not 1 <= args.version_code <= 2100000000:
        parser.error("Invalid Android version")
    output = args.output.resolve()
    if output.is_relative_to(ANDROID.parents[0]) or output.suffix != ".apk":
        parser.error("Choose a private APK output path outside the repository")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="desk-mobile-") as directory:
        source = Path(directory)
        prepare(source, args.version_name, args.version_code, args.test_ca)
        env = os.environ.copy()
        env.setdefault("DESK_ANDROID_MAVEN_CACHE", str(ANDROID.parent / ".sites-runtime/android-maven"))
        artifact = source / "unsigned.apk"
        subprocess.run(["bash", source / "build-unsigned.sh", artifact], check=True, env=env)
        # An interrupted build must leave a previously complete APK intact.
        with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as target:
            path = Path(target.name)
        try:
            shutil.copyfile(artifact, path)
            os.replace(path, output)
        finally:
            path.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
