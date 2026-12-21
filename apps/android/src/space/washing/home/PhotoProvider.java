package space.washing.home;

import android.content.*;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.*;
import java.util.UUID;

/** Only a single, explicitly granted camera output URI can be written. */
public final class PhotoProvider extends ContentProvider {
    private static File directory(Context c) {
        return new File(c.getCacheDir(), "captures");
    }

    static Uri create(Context c) throws IOException {
        File dir = directory(c);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
        String name = UUID.randomUUID() + ".jpg";
        if (!new File(dir, name).createNewFile()) throw new IOException();
        return Uri.parse("content://" + Policy.AUTHORITY + "/" + name);
    }

    static void cleanup(Context c) {
        File[] files = directory(c).listFiles();
        if (files != null) for (File f : files) f.delete();
    }

    static File resolve(Context c, Uri uri) {
        String name = uri.getLastPathSegment();
        if (name == null || !name.matches("[a-f0-9-]{36}\\.jpg") ||
                !uri.toString().equals("content://" + Policy.AUTHORITY + "/" + name))
            throw new IllegalArgumentException("Invalid photo");
        return new File(directory(c), name);
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolve(getContext(), uri);
        if (!file.isFile()) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        File file = resolve(getContext(), uri);
        String[] cols = projection == null ? new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE} : projection;
        MatrixCursor result = new MatrixCursor(cols);
        MatrixCursor.RowBuilder row = result.newRow();
        for (String col : cols) {
            if (OpenableColumns.DISPLAY_NAME.equals(col)) row.add(file.getName());
            else if (OpenableColumns.SIZE.equals(col)) row.add(file.length());
            else row.add(null);
        }
        return result;
    }
    @Override public int delete(Uri u, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public Uri insert(Uri u, ContentValues v) { throw new UnsupportedOperationException(); }
}
