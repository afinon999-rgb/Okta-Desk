package ru.oktabrew.desk.mobile;

import android.app.Activity;
import android.app.Dialog;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.util.TypedValue;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

// Only the app-owned pairing screens. Android permission prompts remain system UI.
final class DeskPushDialog {
    private static final int PAPER = Color.rgb(25, 40, 73);
    private static final int INK = Color.rgb(246, 241, 228);
    private static final int MUTED = Color.rgb(191, 202, 224);
    private static final int ACCENT = Color.rgb(175, 197, 255);
    private static final int ON_ACCENT = Color.rgb(20, 36, 67);

    static Dialog show(Activity activity, String title, String message,
                       String action, Runnable confirm, String cancel, Runnable decline) {
        Dialog dialog = new Dialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setTitle(title);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(true);
        dialog.setOnCancelListener(ignored -> activity.finish());

        ScrollView scroll = new ScrollView(activity) {
            @Override protected void onMeasure(int width, int height) {
                Rect visible = new Rect();
                getWindowVisibleDisplayFrame(visible);
                int available = visible.height() > 0 ? visible.height() : getResources().getDisplayMetrics().heightPixels;
                int maximum = Math.max(1, available - dp(activity, 32));
                int mode = View.MeasureSpec.getMode(height);
                if (mode != View.MeasureSpec.UNSPECIFIED) maximum = Math.min(maximum, View.MeasureSpec.getSize(height));
                super.onMeasure(width, View.MeasureSpec.makeMeasureSpec(maximum, View.MeasureSpec.AT_MOST));
            }
        };
        scroll.setBackground(shape(activity, PAPER, 18));
        scroll.setClipToOutline(true);
        scroll.setFillViewport(false);
        scroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        int padding = dp(activity, 20);
        card.setPadding(padding, padding, padding, padding);
        scroll.addView(card, new ScrollView.LayoutParams(-1, -2));

        TextView heading = text(activity, title, 20, INK);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        if (Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
        card.addView(heading, new LinearLayout.LayoutParams(-1, -2));
        TextView body = text(activity, message, 16, MUTED);
        LinearLayout.LayoutParams bodyLayout = new LinearLayout.LayoutParams(-1, -2);
        bodyLayout.topMargin = dp(activity, 12);
        card.addView(body, bodyLayout);
        button(activity, dialog, card, action, confirm, true);
        if (cancel != null) button(activity, dialog, card, cancel, decline, false);

        dialog.setContentView(scroll);
        Window window = dialog.getWindow();
        if (window != null) window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        dialog.show();
        resize(activity, dialog);
        return dialog;
    }

    static void resize(Activity activity, Dialog dialog) {
        Window window = dialog.getWindow();
        if (window != null && dialog.isShowing()) {
            int width = Math.min(dp(activity, 440), activity.getResources().getDisplayMetrics().widthPixels - dp(activity, 32));
            window.setLayout(Math.max(1, width), WindowManager.LayoutParams.WRAP_CONTENT);
            window.getDecorView().requestLayout();
        }
    }

    private static TextView text(Activity activity, String value, int sp, int color) {
        TextView view = new TextView(activity);
        view.setText(value);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        view.setTextColor(color);
        return view;
    }

    private static void button(Activity activity, Dialog dialog, LinearLayout card, String label, Runnable action, boolean primary) {
        Button button = new Button(activity);
        button.setText(label);
        button.setAllCaps(false);
        button.setSingleLine(false);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        button.setTextColor(primary ? ON_ACCENT : INK);
        button.setMinHeight(dp(activity, 48));
        button.setMinimumHeight(dp(activity, 48));
        button.setPadding(dp(activity, 14), dp(activity, 12), dp(activity, 14), dp(activity, 12));
        GradientDrawable background = shape(activity, primary ? ACCENT : PAPER, 10);
        if (!primary) background.setStroke(dp(activity, 1), MUTED);
        button.setBackgroundTintList(null);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(primary ? 0x33142443 : 0x33afc5ff), background, null));
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
        layout.topMargin = dp(activity, primary ? 20 : 12);
        card.addView(button, layout);
        button.setOnClickListener(ignored -> { dialog.dismiss(); action.run(); });
    }

    private static GradientDrawable shape(Activity activity, int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(activity, radius));
        return shape;
    }

    private static int dp(Activity activity, int value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, activity.getResources().getDisplayMetrics()));
    }
}
