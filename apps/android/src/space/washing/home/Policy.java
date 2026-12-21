package space.washing.home;

import java.net.URI;
import java.util.Locale;

final class Policy {
    static final String HOME = "https://home.washing.space/";
    static final String APK = HOME + "downloads/family-assistant.apk";
    static final String AUTHORITY = "space.washing.home.photos";

    private static String path(String url) {
        if (url == null) return "";
        try {
            URI uri = URI.create(url);
            String host = uri.getRawAuthority();
            if ("https".equals(uri.getScheme()) && ("home.washing.space".equals(host)
                    || "home.washing.space:443".equals(host)) && uri.getRawQuery() == null) {
                return uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
            }
        } catch (IllegalArgumentException ignored) { }
        return "";
    }

    static boolean home(String url) {
        return path(url).equals("/");
    }

    static boolean attachment(String url) {
        return path(url).matches("/api/v1/attachments/[a-zA-Z0-9_-]+/content");
    }

    static boolean apk(String url, boolean gesture, String method) {
        return gesture && "GET".equals(method) && APK.equals(url);
    }

    static boolean camera(boolean capture, String[] accept) {
        return capture && accept.length == 1 && "image/*".equals(accept[0]);
    }

    static boolean selection(String scheme, String authority, String mime, String requested) {
        if (!"content".equals(scheme) || authority == null || authority.contains("@")
                || AUTHORITY.equalsIgnoreCase(authority) || mime == null) return false;
        String type = mime.toLowerCase(Locale.ROOT);
        if ("image/*".equals(requested)) return type.matches("image/(jpeg|png|webp)");
        if ("audio/*".equals(requested)) return type.startsWith("audio/");
        return "application/pdf".equals(requested) && requested.equals(type);
    }
}
