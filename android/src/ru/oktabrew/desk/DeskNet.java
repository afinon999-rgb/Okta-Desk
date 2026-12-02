package ru.oktabrew.desk;

import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/** Native HTTP shares the WebView's private session only with the canonical HTTPS origin. */
final class DeskNet {
    static final String HOST = "desk.oktabrew.ru";
    static final String ORIGIN = "https://" + HOST;
    static boolean trusted(String url) {
        try {
            URI uri = URI.create(url);
            return "https".equalsIgnoreCase(uri.getScheme()) && HOST.equalsIgnoreCase(uri.getHost())
                && uri.getRawUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
        } catch (IllegalArgumentException | NullPointerException invalid) { return false; }
    }
    static HttpsURLConnection connect(String url, String cookies) throws IOException {
        if (!trusted(url)) throw new IOException("Недоступный адрес.");
        HttpsURLConnection conn = (HttpsURLConnection)new URL(url).openConnection();
        conn.setInstanceFollowRedirects(false); conn.setUseCaches(false);
        conn.setConnectTimeout(13000); conn.setReadTimeout(30000);
        if (cookies != null && !cookies.isEmpty()) conn.setRequestProperty("Cookie",cookies);
        return conn;
    }
    static String session() { return CookieManager.getInstance().getCookie(ORIGIN + "/"); }

    static final class Failure extends IOException {
        Failure(String message) { super(message); }
    }

    static JSONObject release() throws Exception {
        HttpsURLConnection conn = connect(ORIGIN + "/api/mobile/release", session());
        try {
            conn.setRequestProperty("Accept","application/json");
            int status = conn.getResponseCode();
            boolean ok = status >= 200 && status < 300;
            if (conn.getContentType() == null || !conn.getContentType().startsWith("application/json")) {
                throw new Failure("Сервис не ответил. Попробуйте ещё раз или откройте рабочий кабинет.");
            }
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream in = ok ? conn.getInputStream() : conn.getErrorStream()) {
                byte[] chunk = new byte[4096]; int n;
                while (in != null && (n = in.read(chunk)) != -1) {
                    if (bytes.size()+n > 131072) throw new IOException("Слишком большой ответ сервера.");
                    bytes.write(chunk,0,n);
                }
            }
            JSONObject data = new JSONObject(bytes.toString("UTF-8"));
            if (!ok) throw new Failure(data.optString("error","Запрос не выполнен."));
            return data;
        } finally { conn.disconnect(); }
    }

    private DeskNet() {}
}
