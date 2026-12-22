package com.flowread.ai;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(FolderPickerPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        WebView webView = getBridge().getWebView();
        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, windowInsets) -> {
            Insets systemBars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            float density = getResources().getDisplayMetrics().density;
            String top = String.format(java.util.Locale.US, "%.2fpx", systemBars.top / density);
            String bottom = String.format(java.util.Locale.US, "%.2fpx", systemBars.bottom / density);
            webView.evaluateJavascript(
                "document.documentElement.style.setProperty('--android-safe-top','" + top + "');" +
                "document.documentElement.style.setProperty('--android-safe-bottom','" + bottom + "');",
                null
            );
            return windowInsets;
        });
        ViewCompat.requestApplyInsets(webView);
        webView.postDelayed(() -> ViewCompat.requestApplyInsets(webView), 500);
    }
}
