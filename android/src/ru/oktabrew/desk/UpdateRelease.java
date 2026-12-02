package ru.oktabrew.desk;

import java.io.IOException;
import org.json.JSONException;
import org.json.JSONObject;

/** Only release metadata is read by the native client. The browser handles the download. */
final class UpdateRelease {
    final long code;
    final String name;
    private UpdateRelease(long code, String name) {
        this.code = code;
        this.name = name;
    }
    static UpdateRelease parse(JSONObject data) throws JSONException, IOException {
        Object raw = data.get("versionCode");
        if (!(raw instanceof Integer || raw instanceof Long)) throw new IOException("Некорректный номер версии.");
        long code = ((Number)raw).longValue();
        String name = data.getString("versionName");
        if (code <= 0 || code > 2100000000L || name.length() > 80 || !name.matches("[0-9]+\\.[0-9]+\\.[0-9]+")) {
            throw new IOException("Некорректные данные обновления.");
        }
        return new UpdateRelease(code, name);
    }
}
