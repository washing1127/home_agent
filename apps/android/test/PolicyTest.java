package space.washing.home;

public class PolicyTest {
    public static void main(String[] args) {
        String base = "https://home.washing.space/";
        assert Policy.home(base);
        assert Policy.home(base + "#family");
        assert Policy.home("https://home.washing.space:443");
        for (String bad : new String[]{null, "http://home.washing.space", "file:///a",
                "content://other", "https://home.washing.space.fake", "https://evil@home.washing.space/",
                "https://home.washing.space@evil.org", "https://home.washing.space:444", base+"api/v1/session",
                "intent://home.washing.space", "javascript:alert(1)", "https://home.washing.space\\@evil/"}) {
            assert !Policy.home(bad) : bad;
        }
        String file = base+"api/v1/attachments/018f0f65-5c14-7d0e-8000-000000000003/content";
        assert Policy.attachment(file);
        assert !Policy.attachment(file.replace("home.", "test."));
        assert !Policy.attachment(file.replace("018f","..%2F"));
        assert !Policy.attachment(file+"?redirect=1");
        String apk = base+"downloads/family-assistant.apk";
        assert Policy.apk(apk,true,"GET");
        assert !Policy.apk(apk,false,"GET");
        assert !Policy.apk(apk,true,"POST");
        for (String bad : new String[]{null, apk.replace("https:","http:"), apk.replace("home.","other."),
                apk+"?next=elsewhere", apk+"#fragment", base+"downloads/other.apk", file}) {
            assert !Policy.apk(bad,true,"GET");
        }
        assert Policy.camera(true, new String[]{"image/*"});
        assert !Policy.camera(false, new String[]{"image/jpeg","image/png"});
        assert !Policy.camera(true, new String[]{"audio/*"});
        assert Policy.selection("content","media","image/jpeg","image/*");
        assert Policy.selection("content","docs","application/pdf","application/pdf");
        assert !Policy.selection("content","docs","audio/aac","image/*");
        assert !Policy.selection("file","docs","audio/mp4","audio/*");
        assert !Policy.selection("content",Policy.AUTHORITY,"image/jpeg","image/*");
        assert !Policy.selection("content","docs",null,"audio/*");
        System.out.println("Android policy checks passed");
    }
}
