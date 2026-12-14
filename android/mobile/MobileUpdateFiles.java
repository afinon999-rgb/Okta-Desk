package ru.oktabrew.desk.mobile;
import android.content.*;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import java.io.*;
import java.util.*;
// Non-exported provider; the OS grants read access only to this random single file URI.
public final class MobileUpdateFiles extends ContentProvider {
    private static final Map<String,Entry> entries=new HashMap<>();
    private static final class Entry {
        final File file;
        final long until=SystemClock.elapsedRealtime()+600000;
        Entry(File f){
            file=f;
        }
    }
    static synchronized Uri offer(Context app,File file){
        String key=UUID.randomUUID().toString();
        entries.put(key,new Entry(file));
        return new Uri.Builder().scheme("content").authority(app.getPackageName()+".update").appendPath("apk").appendPath(key).build();
    }
    static synchronized void remove(Uri uri){
        entries.remove(uri.getLastPathSegment());
    }
    private static synchronized File file(Context context,Uri uri) throws FileNotFoundException {
        if(!uri.getAuthority().equals(context.getPackageName()+".update")||uri.getPathSegments().size()!=2||!"apk".equals(uri.getPathSegments().get(0))||uri.getQuery()!=null||uri.getFragment()!=null)throw new FileNotFoundException();
        Entry entry=entries.get(uri.getLastPathSegment());
        if(entry==null||entry.until<SystemClock.elapsedRealtime()||!entry.file.isFile())throw new FileNotFoundException();
        return entry.file;
    }
    public boolean onCreate(){
        return true;
    }
    public String getType(Uri uri){
        return "application/vnd.android.package-archive";
    }
    public ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {
        if(!"r".equals(mode))throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(getContext(),uri),ParcelFileDescriptor.MODE_READ_ONLY);
    }
    public Cursor query(Uri uri,String[] columns,String selection,String[] args,String order){
        try{
            File file=file(getContext(),uri);
            MatrixCursor c=new MatrixCursor(new String[]{
                OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE}
            );
            c.addRow(new Object[]{
                "Okta-Desk-Mobile-update.apk",file.length()}
            );
            return c;
        }
        catch(FileNotFoundException invalid){
            return null;
        }
    }
    public Uri insert(Uri u,ContentValues v){
        throw new UnsupportedOperationException();
    }
    public int update(Uri u,ContentValues v,String s,String[] a){
        throw new UnsupportedOperationException();
    }
    public int delete(Uri u,String s,String[] a){
        throw new UnsupportedOperationException();
    }
}
