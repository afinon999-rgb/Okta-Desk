package ru.oktabrew.desk.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.provider.MediaStore;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import android.webkit.WebView;
import java.util.Objects;

/** An explicit file capture hands one video to the originating signed-in page. */
final class VideoCapture {
    private static final int REQUEST = 44;
    private ValueCallback<Uri[]> receiver;
    private String page, session;
    private boolean launched;

    boolean start(Activity activity, WebView view, FileChooserParams params, ValueCallback<Uri[]> callback) {
        if (!params.isCaptureEnabled() || params.getMode() != FileChooserParams.MODE_OPEN) return false;
        String[] types = params.getAcceptTypes();
        if (types.length == 0) return false;
        for (String item : types) {
            for (String type : item.split(",")) if (!type.trim().startsWith("video/")) return false;
        }
        if (!DeskNet.trusted(view.getUrl()) || DeskNet.session() == null) {
            callback.onReceiveValue(null);
            return true;
        }
        if (launched) { callback.onReceiveValue(null); return true; }
        Intent intent = new Intent(MediaStore.ACTION_VIDEO_CAPTURE)
            .putExtra(MediaStore.EXTRA_DURATION_LIMIT, 60)
            .putExtra(MediaStore.EXTRA_SIZE_LIMIT, 15L * 1024 * 1024)
            .putExtra(MediaStore.EXTRA_VIDEO_QUALITY, 0);
        page = view.getUrl();
        session = DeskNet.session();
        receiver = callback;
        launched = true;
        try {
            activity.startActivityForResult(intent, REQUEST);
            return true;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            clear();
            return false; // The normal document chooser can still supply an existing video.
        }
    }

    boolean result(int request, int code, Intent data, WebView view) {
        if (request != REQUEST) return false;
        ValueCallback<Uri[]> callback = receiver;
        Uri uri = data == null ? null : data.getData();
        boolean valid = callback != null && code == Activity.RESULT_OK && view != null
            && DeskNet.trusted(view.getUrl()) && Objects.equals(page, view.getUrl())
            && Objects.equals(session, DeskNet.session()) && uri != null && "content".equals(uri.getScheme())
            && uri.getAuthority() != null && !CameraFiles.AUTHORITY.equals(uri.getAuthority())
            && !uri.getAuthority().endsWith("@" + CameraFiles.AUTHORITY);
        clear();
        if (callback != null) callback.onReceiveValue(valid ? new Uri[]{uri} : null);
        return true;
    }

    void cancel() {
        ValueCallback<Uri[]> callback = receiver;
        receiver = null; page = null; session = null;
        if (callback != null) callback.onReceiveValue(null);
        // Keep the request reserved until Android delivers its outstanding activity result.
    }

    private void clear() {
        receiver = null; page = null; session = null; launched = false;
    }
}
