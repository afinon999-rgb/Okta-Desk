package ru.oktabrew.desk;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;

/** The camera receives a temporary URI grant for one newly created JPEG. */
public final class CameraFiles extends ContentProvider {
    static final String AUTHORITY = "ru.oktabrew.desk.capture";
    private static File folder(Context context) { return new File(context.getCacheDir(),"camera"); }
    static Uri create(Context context) throws IOException {
        File dir = folder(context);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
        File[] files=dir.listFiles();
        if (files!=null) for(File f:files) if(f.lastModified()<System.currentTimeMillis()-86400000L) f.delete();
        String name=UUID.randomUUID().toString()+".jpg";
        if(!new File(dir,name).createNewFile()) throw new IOException();
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(name).build();
    }
    static File resolve(Context context,Uri uri) {
        String name=uri.getLastPathSegment();
        if(!AUTHORITY.equals(uri.getAuthority()) || uri.getPathSegments().size()!=1 || name==null ||
            !name.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.jpg")) throw new IllegalArgumentException();
        return new File(folder(context),name);
    }
    @Override public boolean onCreate(){return true;}
    @Override public String getType(Uri uri){resolve(getContext(),uri);return "image/jpeg";}
    @Override public Cursor query(Uri uri,String[] projection,String selection,String[] args,String order){
        File file=resolve(getContext(),uri);
        String[] cols=projection==null?new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE}:projection;
        MatrixCursor cursor=new MatrixCursor(cols); MatrixCursor.RowBuilder row=cursor.newRow();
        for(String col:cols)row.add(OpenableColumns.DISPLAY_NAME.equals(col)?"Накладная.jpg":OpenableColumns.SIZE.equals(col)?file.length():null);
        return cursor;
    }
    @Override public ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {
        File file=resolve(getContext(),uri);
        if(!file.isFile())throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file,ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Uri insert(Uri uri,ContentValues values){throw new UnsupportedOperationException();}
    @Override public int delete(Uri uri,String where,String[] args){throw new UnsupportedOperationException();}
    @Override public int update(Uri uri,ContentValues values,String where,String[] args){throw new UnsupportedOperationException();}
}
