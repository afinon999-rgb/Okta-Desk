package ru.oktabrew.desk.mobile;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

// Private recovery metadata only. Notice text and Firebase tokens never enter this store.
final class DeskPushRetry {
    static final int JOB = 7421, LIMIT = 512, ATTEMPTS = 6;
    static final long LIFE = 3600000, REMEMBER = 86400000;
    interface Clock { long now(); }
    static Clock clock = System::currentTimeMillis;
    private static final Object lock = new Object();
    private static final AtomicBoolean running = new AtomicBoolean();
    static final class Stop {
        volatile boolean stopped, job, storageFailed;
        volatile Thread thread;
        void cancel() {
            stopped = true;
            DeskPushClient.interrupt(this);
            Thread own = thread;
            if (own != null) own.interrupt();
        }
        void check() throws InterruptedException { if (stopped || storageFailed || Thread.currentThread().isInterrupted()) throw new InterruptedException(); }
    }
    static String binding(Context context) {
        String identity = DeskPushClient.settings(context).getString("device", "");
        if (!DeskPushClient.pairingCode(identity)) return "";
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(identity.getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder();
            for (byte value : digest) result.append(String.format(java.util.Locale.ROOT, "%02x", value & 255));
            return result.toString();
        } catch (Exception error) { return ""; }
    }
    private static SharedPreferences store(Context context) { return context.getSharedPreferences("desk-push-retry21", Context.MODE_PRIVATE); }
    private static ArrayList<JSONObject> read(Context context) {
        ArrayList<JSONObject> result = new ArrayList<>();
        String own = binding(context), raw = store(context).getString("queue", "[]");
        if (own.isEmpty() || raw.length() > 262144) return result;
        try {
            JSONArray rows = new JSONArray(raw);
            for (int i = 0; i < rows.length() && result.size() < LIMIT; i++) {
                JSONObject row = rows.getJSONObject(i);
                String receipt = row.optString("receipt"), stage = row.optString("stage");
                if (!own.equals(row.optString("binding")) || row.optLong("remember") <= clock.now()) continue;
                if (!(receipt.isEmpty() && "token".equals(stage)) && !receipt.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) continue;
                if (!java.util.Arrays.asList("token", "deliver", "showing", "presented", "done", "expired").contains(stage)) continue;
                if (row.optInt("attempt") < 0 || row.optInt("attempt") > ATTEMPTS) continue;
                result.add(row);
            }
        } catch (Exception ignored) { result.clear(); }
        return result;
    }
    private static boolean write(Context context, ArrayList<JSONObject> rows) {
        JSONArray data = new JSONArray();
        for (JSONObject row : rows) data.put(row);
        boolean saved=store(context).edit().putString("queue", data.toString()).commit();
        DeskPushRetry.Stop owner=DeskPushClient.owner.get();if(!saved&&owner!=null)owner.storageFailed=true;
        return saved;
    }
    static boolean offer(Context context, String receipt) {
        if (receipt == null || !receipt.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) return false;
        return add(context, receipt, "deliver");
    }
    static boolean token(Context context) { return add(context, "", "token"); }
    private static boolean add(Context context, String receipt, String stage) {
        synchronized (lock) {
            String own = binding(context);
            if (own.isEmpty()) { clear(context); return false; }
            ArrayList<JSONObject> rows = read(context);
            for (JSONObject row : rows) if (receipt.equals(row.optString("receipt"))) return true;
            // A server-confirmed tombstone can be evicted safely; an uncertain
            // local presentation or expired delivery remains remembered.
            int limit = "token".equals(stage) ? LIMIT : LIMIT - 1; // Reserve a token recovery slot.
            if (rows.size() >= limit) for (int i=rows.size()-1;i>=0;i--) if ("done".equals(rows.get(i).optString("stage"))) rows.remove(i);
            if (rows.size() >= limit) return false;
            try {
                JSONObject entry = new JSONObject().put("binding", own).put("receipt", receipt).put("stage", stage)
                        .put("deadline", clock.now() + LIFE).put("remember", clock.now() + REMEMBER)
                        .put("retryAt", clock.now()).put("attempt", 0);
                if ("token".equals(stage)) rows.add(0,entry);else rows.add(entry);
                return write(context, rows);
            } catch (Exception error) { return false; }
        }
    }
    static void clear(Context context) {
        synchronized (lock) {
            store(context).edit().remove("queue").commit();
            JobScheduler scheduler = context.getSystemService(JobScheduler.class);
            if (scheduler != null) scheduler.cancel(JOB);
        }
    }
    private static JSONObject next(Context context) {
        synchronized (lock) {
            for (JSONObject row : read(context)) {
                String stage = row.optString("stage");
                if (!"done".equals(stage) && !"expired".equals(stage) && row.optLong("retryAt") <= clock.now()) return row;
            }
            return null;
        }
    }
    private static boolean save(Context context, JSONObject entry, String stage, long retryAt, int attempt) {
        synchronized (lock) {
            if (!entry.optString("binding").equals(binding(context))) return false;
            ArrayList<JSONObject> rows = read(context);
            for (int i = 0; i < rows.size(); i++) if (entry.optString("receipt").equals(rows.get(i).optString("receipt"))) {
                try {
                    if ("token-done".equals(stage)) rows.remove(i);
                    else rows.set(i, new JSONObject(entry.toString()).put("stage", stage).put("retryAt", retryAt).put("attempt", attempt));
                    boolean saved = write(context, rows);
                    if (saved && !"token-done".equals(stage)) entry.put("stage", stage).put("retryAt", retryAt).put("attempt", attempt);
                    return saved;
                } catch (Exception error) { return false; }
            }
            return false;
        }
    }
    static void schedule(Context context) {
        synchronized (lock) {
            JobScheduler scheduler = context.getSystemService(JobScheduler.class);
            if (scheduler == null) return;
            if (binding(context).isEmpty()) { clear(context); return; }
            long earliest = Long.MAX_VALUE;
            ArrayList<JSONObject> rows = read(context);
            for (JSONObject row : rows) if (!"done".equals(row.optString("stage")) && !"expired".equals(row.optString("stage"))) earliest = Math.min(earliest, row.optLong("retryAt"));
            if (!write(context, rows)) { scheduler.cancel(JOB);return; }
            if (earliest == Long.MAX_VALUE) { scheduler.cancel(JOB); return; }
            scheduler.schedule(new JobInfo.Builder(JOB, new ComponentName(context, DeskPushRetryJob.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(Math.max(1000, earliest - clock.now())).build());
        }
    }
    static void wake(Context context) {
        Context app = context.getApplicationContext();
        token(app);
        if (binding(app).isEmpty()) return;
        if (!running.get()) schedule(app);
        DeskPushClient.execute(() -> run(app, new Stop()));
    }
    static void run(Context context, Stop stop) {
        if (!running.compareAndSet(false, true)) return;
        stop.thread = Thread.currentThread();
        DeskPushClient.owner.set(stop);
        try {
            for (int count = 0; count < 10; count++) {
                stop.check();
                JSONObject entry = next(context);
                if (entry == null) break;
                try { process(context, entry, stop); }
                catch (InterruptedException stopped) { break; }
                catch (Exception error) {
                    if (stop.stopped || Thread.currentThread().isInterrupted()) break;
                    String identity = DeskPushClient.settings(context).getString("device", "");
                    if (!entry.optString("binding").equals(binding(context))) continue;
                    int status = error instanceof DeskPushClient.ReplyError ? ((DeskPushClient.ReplyError)error).status : 0;
                    if (status == 401) { DeskPushClient.forget(context, identity); break; }
                    if (status != 0 && status != 408 && status != 429 && status < 500) { save(context, entry, "expired", 0, entry.optInt("attempt")); continue; }
                    int attempt = entry.optInt("attempt") + 1;
                    long delay = Math.min(900000, 30000L << Math.min(attempt - 1, 5));
                    long at = Math.max(clock.now() + delay, error instanceof DeskPushClient.ReplyError ? ((DeskPushClient.ReplyError)error).retryAt : 0);
                    String stage = entry.optString("stage");
                    if (attempt >= ATTEMPTS || at >= entry.optLong("deadline")) stage = "expired";
                    save(context, entry, stage, at, attempt);
                }
            }
        } catch (InterruptedException ignored) { }
        finally {
            DeskPushClient.owner.remove();stop.thread = null;Thread.interrupted();running.set(false);
            if(stop.storageFailed){JobScheduler scheduler=context.getSystemService(JobScheduler.class);if(scheduler!=null)scheduler.cancel(JOB);}
            else if (!stop.stopped && !stop.job) schedule(context);
        }
    }
    private static void process(Context context, JSONObject entry, Stop stop) throws Exception {
        String stage = entry.getString("stage"), receipt = entry.getString("receipt");
        String identity = DeskPushClient.settings(context).getString("device", "");
        if (!entry.getString("binding").equals(binding(context))) return;
        if (clock.now() >= entry.getLong("deadline")) { save(context, entry, "expired", 0, entry.optInt("attempt")); return; }
        if ("token".equals(stage)) {
            String token = com.google.android.gms.tasks.Tasks.await(com.google.firebase.messaging.FirebaseMessaging.getInstance().getToken(), 15, java.util.concurrent.TimeUnit.SECONDS);
            stop.check();if (!DeskPushClient.current(context, identity)) return;
            DeskPushClient.request("token", new JSONObject().put("token", token), identity);
            stop.check();save(context, entry, "token-done", 0, 0);return;
        }
        if ("showing".equals(stage)) {
            // After a process loss, an absent card may already have been dismissed.
            // Never replay an ambiguous OS presentation with a second sound.
            save(context, entry, DeskPushClient.active(context, receipt) ? "presented" : "expired", clock.now(), entry.optInt("attempt"));return;
        }
        if ("deliver".equals(stage)) {
            if (!DeskPushClient.notificationsAllowed(context)) { save(context, entry, "expired", 0, entry.optInt("attempt"));return; }
            JSONObject notice = DeskPushClient.request("deliver", new JSONObject().put("receipt", receipt), identity).optJSONObject("notice");
            stop.check();if (!DeskPushClient.current(context, identity)) return;
            if (notice == null) { save(context, entry, "expired", 0, entry.optInt("attempt"));return; }
            if (!save(context, entry, "showing", clock.now(), entry.optInt("attempt"))) return;
            try { stop.check(); } catch (InterruptedException stopped) { save(context, entry, "deliver", clock.now(), entry.optInt("attempt"));throw stopped; }
            if (!DeskPushClient.current(context, identity)) return;
            boolean shown;
            try { shown = DeskPushClient.show(context, receipt, notice); }
            catch (Exception error) { shown = DeskPushClient.active(context, receipt); }
            if (!save(context, entry, shown ? "presented" : "expired", clock.now(), entry.optInt("attempt"))) return;
            if (!shown) return;
            stage = "presented";
        }
        if ("presented".equals(stage)) {
            stop.check();if (!DeskPushClient.current(context, identity)) return;
            DeskPushClient.request("presented", new JSONObject().put("receipt", receipt), identity);
            stop.check();save(context, entry, "done", 0, entry.optInt("attempt"));
        }
    }
    private DeskPushRetry() { }
}
