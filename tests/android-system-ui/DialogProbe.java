package ru.oktabrew.desk.mobile;

import android.app.Activity;
import android.app.Dialog;
import android.content.res.Configuration;
import android.os.Bundle;
import android.widget.TextView;

/** Synthetic SDK-only host. It cannot pair, request permission or access a network. */
public final class DialogProbe extends Activity {
    private Dialog dialog;
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView background = new TextView(this);
        background.setText("Synthetic offline Mobile 19 probe");
        setContentView(background);
        String screen = getIntent().getStringExtra("screen");
        if ("error".equals(screen)) {
            dialog = DeskPushDialog.show(this, ProbeStrings.TITLE, ProbeStrings.ERROR,
                    ProbeStrings.DONE, this::finish, null, null);
        } else {
            dialog = DeskPushDialog.show(this, ProbeStrings.TITLE, ProbeStrings.CONSENT,
                    ProbeStrings.CONNECT, this::accepted, ProbeStrings.CANCEL, this::finish);
        }
    }
    private void accepted() {
        dialog = DeskPushDialog.show(this, ProbeStrings.TITLE, ProbeStrings.LOADING,
                ProbeStrings.CLOSE, this::finish, null, null);
    }
    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        if (dialog != null) DeskPushDialog.resize(this, dialog);
    }
    @Override protected void onDestroy() {
        if (dialog != null) dialog.dismiss();
        super.onDestroy();
    }
}
