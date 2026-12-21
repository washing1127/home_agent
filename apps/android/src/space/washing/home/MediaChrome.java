package space.washing.home;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.MediaStore;
import android.webkit.*;
import java.io.IOException;

final class MediaChrome extends WebChromeClient {
    static final int MIC = 12, PICK = 13;
    private static final int GRANTS = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private final HomeActivity host;
    private PermissionRequest recording;
    private ValueCallback<Uri[]> result;
    private Uri photo;
    private String requested;

    MediaChrome(HomeActivity host) { this.host = host; }

    @Override public void onPermissionRequest(PermissionRequest request) {
        String[] resources = request.getResources();
        if (recording != null || !host.ready() || !Policy.home(request.getOrigin().toString())
                || resources.length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) {
            request.deny();
            return;
        }
        recording = request;
        if (host.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            finishMic(true);
        else host.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC);
    }

    @Override public void onPermissionRequestCanceled(PermissionRequest request) {
        if (recording == request) recording = null;
    }

    void finishMic(boolean granted) {
        PermissionRequest pending = recording;
        recording = null;
        if (pending == null) return;
        if (granted && host.ready()) pending.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        else {
            pending.deny();
            if (host.ready()) host.hint("无法录音，请在应用设置中允许使用麦克风。");
        }
    }

    @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (result != null || !host.ready()) { callback.onReceiveValue(null); return true; }
        result = callback;
        String[] accept = params.getAcceptTypes();
        try {
            Intent intent;
            if (Policy.camera(params.isCaptureEnabled(), accept)) {
                photo = PhotoProvider.create(host);
                intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                        .putExtra(MediaStore.EXTRA_OUTPUT, photo).addFlags(GRANTS);
                intent.setClipData(ClipData.newRawUri("photo", photo));
            } else {
                String first = accept.length == 0 ? "" : accept[0];
                if (first.startsWith("image/")) requested = "image/*";
                else if (first.startsWith("audio/")) requested = "audio/*";
                else if (first.equals("application/pdf")) requested = first;
                else { complete(null); return true; }
                intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(requested);
                if (requested.equals("image/*")) intent.putExtra(Intent.EXTRA_MIME_TYPES,
                        new String[]{"image/jpeg","image/png","image/webp"});
            }
            host.startActivityForResult(intent, PICK);
        } catch (IOException | RuntimeException error) {
            host.hint(photo == null ? "无法打开，请重新选择文件。" : "无法打开相机，请从相册选择。");
            complete(null);
        }
        return true;
    }

    void picked(int code, Intent data) {
        if (result == null) return;
        Uri selected = null;
        if (code == Activity.RESULT_OK && host.ready()) {
            try {
                if (photo != null) {
                    if (PhotoProvider.resolve(host, photo).length() > 0) selected = photo;
                } else if (data != null && data.getData() != null) {
                    Uri uri = data.getData();
                    if ("content".equals(uri.getScheme()) && Policy.selection(uri.getScheme(),uri.getAuthority(),
                            host.getContentResolver().getType(uri), requested)) selected = uri;
                }
            } catch (RuntimeException ignored) { }
            if (selected == null) host.hint("无法读取这个文件，请换一个试试。");
        }
        complete(selected);
    }

    private void complete(Uri selected) {
        if (photo != null) {
            host.revokeUriPermission(photo, GRANTS);
            if (selected == null) PhotoProvider.resolve(host, photo).delete();
            photo = null;
        }
        ValueCallback<Uri[]> cb = result;
        result = null;
        requested = null;
        if (cb != null) cb.onReceiveValue(selected == null ? null : new Uri[]{selected});
    }

    void cancel() {
        if (recording != null) recording.deny();
        recording = null;
        complete(null);
    }
}
