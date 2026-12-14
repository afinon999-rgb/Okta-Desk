package ru.oktabrew.desk.mobile;

import java.io.*;
import java.util.Properties;
import java.util.UUID;

// Private, bounded, single-use handoff for a settings Activity recreation. Never accepts a path.
final class MobileInstallerCheckpoint {
    private static final long MAX_AGE = 10 * 60 * 1000L;

    static String save(File cache, File apk, String identity, long now) throws IOException {
        File directory = directory(cache);
        if (!apk.getCanonicalFile().getParentFile().equals(directory) || !apk.isFile()
                || !apk.getName().matches("update-[0-9]+\\.apk")) throw new IOException();
        String token = UUID.randomUUID().toString();
        Properties values = new Properties();
        values.setProperty("file", apk.getName());
        values.setProperty("identity", identity);
        values.setProperty("time", Long.toString(now));
        try (FileOutputStream out = new FileOutputStream(marker(directory, token))) {
            values.store(out, null);
            out.getFD().sync();
        }
        return token;
    }

    static synchronized File take(File cache, String token, String identity, long now) throws IOException {
        File directory = directory(cache), marker = marker(directory, token);
        File consumed = new File(directory, "used-" + token);
        if (!marker.isFile() || !marker.renameTo(consumed)) throw new IOException();
        try {
            if (consumed.length() > 4096) throw new IOException();
            Properties values = new Properties();
            try (InputStream in = new FileInputStream(consumed)) { values.load(in); }
            long at = Long.parseLong(values.getProperty("time", "-1"));
            String name = values.getProperty("file", "");
            if (at < 0 || now < at || now - at > MAX_AGE || !identity.equals(values.getProperty("identity"))
                    || !name.matches("update-[0-9]+\\.apk")) throw new IOException();
            File file = new File(directory, name).getCanonicalFile();
            if (!file.getParentFile().equals(directory) || !file.isFile()) throw new IOException();
            return file;
        } catch (IllegalArgumentException invalid) {
            throw new IOException(invalid);
        } finally { consumed.delete(); }
    }

    static void remove(File cache, String token) {
        try { marker(directory(cache), token).delete(); } catch (IOException ignored) {}
    }

    private static File directory(File cache) throws IOException {
        File directory = new File(cache, "installer");
        if (!directory.getCanonicalFile().equals(new File(cache.getCanonicalFile(), "installer"))) throw new IOException();
        return directory.getCanonicalFile();
    }

    private static File marker(File directory, String token) throws IOException {
        if (token == null || !token.matches("[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}")) throw new IOException();
        return new File(directory, "restore-" + token);
    }
}
