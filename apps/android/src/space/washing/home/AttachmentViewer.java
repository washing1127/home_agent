package space.washing.home;

import android.app.*;
import android.content.Intent;
import android.net.Uri;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;

/** The chat stays alive underneath, including unsent files and the composer draft. */
final class AttachmentViewer {
    static final int SAVE = 14;
    private final HomeActivity host;
    private Dialog dialog;
    private String pendingUrl, pendingMime, session;
    private volatile boolean closed;

    AttachmentViewer(HomeActivity host) { this.host = host; }

    void open(String url) {
        if (dialog != null || pendingUrl != null || !Policy.attachment(url)) return;
        Dialog window = new Dialog(host, android.R.style.Theme_Material_Light_NoActionBar);
        dialog = window;
        LinearLayout column = new LinearLayout(host);
        column.setOrientation(LinearLayout.VERTICAL);
        Button back = new Button(host);
        back.setText("返回聊天");
        back.setOnClickListener(v -> window.dismiss());
        column.addView(back);
        WebView preview = new WebView(host);
        WebSettings settings = preview.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        preview.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame() && dialog == window) {
                    window.dismiss();
                    host.hint("打开失败，请检查网络后重试。");
                }
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse res) {
                if (req.isForMainFrame() && dialog == window) {
                    window.dismiss();
                    host.hint("无法查看附件，请检查登录状态。");
                }
            }
        });
        preview.setDownloadListener((location, userAgent, disposition, type, length) -> {
            if (dialog != window || !url.equals(location)) return;
            window.dismiss();
            if (!"application/pdf".equals(type) && (type == null || !type.startsWith("audio/"))) {
                host.hint("暂不支持这个文件格式。");
                return;
            }
            session = CookieManager.getInstance().getCookie(url);
            if (session == null || !host.ready()) { host.hint("请重新登录。"); return; }
            pendingUrl = url;
            pendingMime = type;
            String name = URLUtil.guessFileName(url, disposition, type);
            try {
                host.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE,name), SAVE);
            } catch (RuntimeException unavailable) {
                reset();
                host.hint("无法打开系统文件管理器。");
            }
        });
        column.addView(preview, new LinearLayout.LayoutParams(-1,0,1));
        window.setContentView(column);
        window.setOnDismissListener(d -> {
            column.removeView(preview);
            preview.destroy();
            dialog = null;
        });
        window.show();
        preview.loadUrl(url);
    }

    private void reset() { pendingUrl = pendingMime = session = null; }

    void save(int code, Intent data) {
        String url = pendingUrl, mime = pendingMime, cookie = session;
        reset();
        if (code != Activity.RESULT_OK || data == null || url == null) return;
        Uri target = data.getData();
        if (target == null || !"content".equals(target.getScheme()) ||
                Policy.AUTHORITY.equals(target.getAuthority()) || !host.ready() ||
                !cookie.equals(CookieManager.getInstance().getCookie(url))) {
            host.hint("保存失败，请重新打开附件。");
            return;
        }
        new Thread(() -> {
            HttpsURLConnection connection = null;
            try {
                connection = (HttpsURLConnection)new URL(url).openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setRequestProperty("Cookie", cookie);
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(30000);
                if (connection.getResponseCode() != 200 || !mime.equals(connection.getContentType().split(";")[0]))
                    throw new IOException();
                try (InputStream stream = connection.getInputStream();
                     OutputStream output = host.getContentResolver().openOutputStream(target,"wt")) {
                    if (output == null) throw new IOException();
                    byte[] buffer = new byte[16384];
                    int n;
                    while ((n = stream.read(buffer)) != -1) {
                        if (closed) throw new IOException();
                        output.write(buffer,0,n);
                    }
                }
                message("已保存附件。");
            } catch (IOException | RuntimeException e) {
                message("附件没有保存完整，请重新保存。");
            } finally {
                if (connection != null) connection.disconnect();
            }
        }, "attachment-save").start();
    }

    private void message(String text) { host.runOnUiThread(() -> { if (!closed) host.hint(text); }); }
    void close() {
        closed = true;
        reset();
        if (dialog != null) dialog.dismiss();
    }
}
