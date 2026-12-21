package space.washing.home;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.net.http.SslError;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import org.json.JSONObject;

public final class HomeActivity extends Activity {
    private WebView web;
    private MediaChrome media;
    private FrameLayout frame;
    private View cover;
    private String applyTheme;
    private boolean loading, active;
    private int generation;
    private long downloadStarted;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final Runnable timeout = () -> fail("连接时间有点长", "请检查网络后再试。");
    private final AttachmentViewer attachments = new AttachmentViewer(this);

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        frame = new FrameLayout(this);
        setContentView(frame);
        PhotoProvider.cleanup(this);
        applyTheme = "(" + asset("apply.js") + ")(" + JSONObject.quote(asset("jade.css"))
                + "," + JSONObject.quote(asset("logo.svg")) + "," + JSONObject.quote(installedVersion()) + ")";
        start();
    }

    private String installedVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(),0).versionName;
        } catch (PackageManager.NameNotFoundException unexpected) {
            throw new IllegalStateException(unexpected);
        }
    }

    private void downloadApp() {
        long now = SystemClock.elapsedRealtime();
        if (downloadStarted != 0 && now - downloadStarted < 3000) return;
        try {
            // This is a public release. Never forward the WebView's session cookies.
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(Policy.APK))
                    .setTitle("家庭助手安装包")
                    .setMimeType("application/vnd.android.package-archive")
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
                            "家庭助手-" + System.currentTimeMillis() + ".apk");
            getSystemService(DownloadManager.class).enqueue(request);
            downloadStarted = now;
            hint("已开始下载，请在手机的下载列表中查看。");
        } catch (RuntimeException unavailable) {
            hint("无法启动下载，请复制链接到浏览器打开。");
        }
    }

    private String asset(String path) {
        try (InputStream input = getAssets().open(path); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int n;
            while ((n = input.read(buffer)) != -1) out.write(buffer, 0, n);
            return out.toString("UTF-8");
        } catch (IOException e) { throw new IllegalStateException("Missing app resource", e); }
    }

    private int dp(int n) { return Math.round(getResources().getDisplayMetrics().density * n); }

    private TextView label(String text, int size, int rgb) {
        TextView v = new TextView(this);
        v.setText(text);
        v.setTextSize(size);
        v.setTextColor(rgb);
        v.setGravity(Gravity.CENTER);
        v.setPadding(0,dp(12),0,0);
        return v;
    }

    private void show(String title, String message) {
        if (cover != null) frame.removeView(cover);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER);
        content.setPadding(dp(24),dp(18),dp(24),dp(38));
        ImageView icon = new ImageView(this);
        icon.setImageResource(R.mipmap.home);
        content.addView(icon, dp(108), dp(108));
        TextView heading = label(title, 25, 0xff226b60);
        heading.setTypeface(Typeface.DEFAULT_BOLD);
        content.addView(heading);
        if (message != null) {
            content.addView(label(message, 17, 0xff526b64));
            Button retry = new Button(this);
            retry.setText("重新连接");
            retry.setTextColor(Color.WHITE);
            retry.setTextSize(18);
            GradientDrawable background = new GradientDrawable();
            background.setCornerRadius(dp(15));
            background.setColor(0xff28796b);
            retry.setBackground(background);
            retry.setPadding(dp(28),dp(12),dp(28),dp(12));
            retry.setOnClickListener(v -> start());
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-2,-2);
            params.topMargin = dp(24);
            content.addView(retry,params);
        }
        ScrollView wrapper = new ScrollView(this);
        wrapper.setBackgroundColor(0xffe4f4ec);
        wrapper.setFillViewport(true);
        wrapper.addView(content);
        cover = wrapper;
        frame.addView(cover);
    }

    private void start() {
        if (loading) return;
        loading = true;
        show("家庭助手", null);
        if (getSystemService(ConnectivityManager.class).getActiveNetwork() == null) {
            fail("网络没连上","请打开无线网络或移动数据，再试一次。");
            return;
        }
        if (WebView.getCurrentWebViewPackage() == null) {
            fail("需要更新系统组件","请在手机设置里检查 Android 系统 WebView。");
            return;
        }
        web = new WebView(this);
        web.setVisibility(View.INVISIBLE);
        frame.addView(web,0);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // TTS starts after an asynchronous server job, long after the tap on Play.
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        media = new MediaChrome(this);
        web.setWebChromeClient(media);
        web.setWebViewClient(new HomeClient());
        timer.postDelayed(timeout, 20000);
        web.loadUrl(Policy.HOME);
    }

    boolean ready() { return active && web != null && Policy.home(web.getUrl()); }
    void hint(String text) { Toast.makeText(this,text,Toast.LENGTH_LONG).show(); }

    private void fail(String title, String message) {
        if (!loading) return;
        dispose();
        show(title,message);
    }

    private void dispose() {
        generation++;
        active = loading = false;
        timer.removeCallbacksAndMessages(null);
        if (media != null) media.cancel();
        media = null;
        if (web != null) {
            WebView old = web;
            web = null;
            frame.removeView(old);
            old.destroy();
        }
    }

    private void reveal(int id) {
        if (id != generation || !loading || !Policy.home(web.getUrl())) return;
        web.evaluateJavascript(applyTheme, result -> {
            if (id != generation || !loading) return;
            if (!"true".equals(result)) {
                timer.postDelayed(() -> reveal(id), 160);
                return;
            }
            timer.removeCallbacks(timeout);
            loading = false;
            active = true;
            web.setVisibility(View.VISIBLE);
            frame.removeView(cover);
            cover = null;
        });
    }

    private final class HomeClient extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (v != web || !request.isForMainFrame()) return true;
            if (Policy.home(url)) return false;
            if (ready() && Policy.apk(url,request.hasGesture(),request.getMethod())) downloadApp();
            else if (ready() && Policy.attachment(url) && request.hasGesture()) attachments.open(url);
            else if (loading) fail("无法打开家庭助手","请确认已连上家庭助手的服务。");
            else hint("这个链接不能在家庭助手中打开。");
            return true;
        }
        @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
            if (v != web) return;
            generation++;
            if (!loading) {
                active = false;
                loading = true;
                media.cancel();
                v.setVisibility(View.INVISIBLE);
                show("家庭助手",null);
                timer.postDelayed(timeout,20000);
            }
            if (!Policy.home(url)) fail("地址不正确","请重新连接家庭助手。");
        }
        @Override public void onPageFinished(WebView v, String url) {
            if (v == web && Policy.home(url)) reveal(generation);
        }
        @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError error) {
            if (web == v && req.isForMainFrame()) fail("网络没连上","请检查无线网络或移动数据，再试一次。");
        }
        @Override public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse res) {
            if (web == v && req.isForMainFrame()) fail("暂时连不上家庭助手","请稍后再试。");
        }
        @Override public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (web == v && Policy.home(error.getUrl())) fail("无法确认连接安全","请联系家庭管理员检查网站证书。");
        }
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
            if (v == web) {
                loading = true;
                fail("页面已关闭","请重新打开，检查上条消息是否已发出。");
            }
            return true;
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if (code == MediaChrome.MIC && media != null)
            media.finishMic(results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED);
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code,result,data);
        if (code == MediaChrome.PICK && media != null) media.picked(result,data);
        if (code == AttachmentViewer.SAVE) attachments.save(result,data);
    }
    @Override public void onBackPressed() {
        if (ready() && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }
    @Override protected void onPause() {
        if (web != null) { web.onPause(); CookieManager.getInstance().flush(); }
        super.onPause();
    }
    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }
    @Override protected void onDestroy() {
        dispose();
        attachments.close();
        PhotoProvider.cleanup(this);
        super.onDestroy();
    }
}
