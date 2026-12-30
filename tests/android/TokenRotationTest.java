package ru.oktabrew.desk.mobile;

import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.content.Context;
import android.content.MemoryPreferences;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.json.JSONArray;
import org.json.JSONObject;

// Uses PushTest's disk-backed private settings and in-process network double only.
public final class TokenRotationTest extends PushTest {
    static final String ACK = "{\"enabled\":true}";
    static final String NEW = "synthetic-new-value";
    static void rotate() {
        FirebaseMessaging.instance.token = NEW;
        new DeskPushService().onNewToken("obsolete-callback");
    }
    static void ack() { DeskNet.reply("token", 200, ACK, null, null); }
    static void dispatch() throws Exception {
        DeskPushClient.execute(PushTest::run);
        drain(); drain();
    }
    static void begin() throws Exception {
        reset();
        check(DeskPushRetry.token(c), "did not persist marker");
    }
    static JSONObject marker() {
        JSONArray rows = new JSONArray(raw());
        check(rows.length() == 1, "token marker missing or duplicated");
        JSONObject entry = rows.getJSONObject(0);
        check("token".equals(entry.getString("stage")), "token marker has wrong stage");
        check(!raw().contains(NEW) && !raw().contains("obsolete-callback"), "material entered queue");
        metadata();
        return entry;
    }
    static void completed(int calls) {
        check(DeskNet.count("token") == calls, "wrong number of token updates");
        check(NEW.equals(DeskNet.sent.get(calls-1).getString("token")), "server missed the newest value");
        check(raw().equals("[]") && JobScheduler.instance.pending == null, "confirmed marker or job remained");
        Context.stores.clear(); run();
        check(DeskNet.count("token") == calls, "confirmed update replayed after preference reload");
    }
    static void deferredRotation(int prior, int status, String after, long delay) throws Exception {
        begin();
        for (int i=0; i<prior; i++) {
            DeskNet.reply("token", 503, "{}", null, null); dispatch();
            now=marker().getLong("retryAt");
        }
        long keep=marker().getLong("remember"), due=now+delay;
        DeskNet.reply("token", status, "{}", after, TokenRotationTest::rotate); dispatch();
        Context.stores.clear();
        JSONObject row=marker();
        check(row.getLong("retryAt")==due && row.getLong("deadline")>due &&
                row.getLong("remember")==keep && row.optInt("attempt")==0 &&
                JobScheduler.instance.pending!=null, "rotation lost its bounded deferred request");
        now=due-1; dispatch(); check(DeskNet.count("token")==prior+1, "early replacement");
        now=due; ack(); dispatch(); completed(prior+2);
    }
    static void acrossDeadline(String after) throws Exception {
        begin();
        now=marker().getLong("deadline")-1;
        DeskNet.reply("token", 429, "{}", after, () -> { now+=2; rotate(); });
        ack(); dispatch(); Context.stores.clear();
        check(DeskNet.count("token")==1, "rotation at deadline bypassed provider delay");
        if ("120".equals(after)) {
            long due=now+120000;
            check(marker().getLong("retryAt")==due && JobScheduler.instance.pending!=null,
                    "replacement lost its retry");
            now=due-1; dispatch(); check(DeskNet.count("token")==1, "early deadline retry");
            now=due; dispatch(); completed(2);
        } else {
            check(raw().equals("[]") && JobScheduler.instance.pending==null,
                    "retry at or beyond retention kept a stale job");
        }
    }
    static void lateWake(boolean duringRequest) throws Exception {
        begin();
        long old=marker().getLong("deadline"), keep=marker().getLong("remember");
        now=old-120001;
        DeskNet.reply("token", 429, "{}", "120", duringRequest ? TokenRotationTest::rotate : null);
        dispatch();
        if (!duringRequest) { now++; rotate(); drain(); }
        Context.stores.clear();
        check(marker().getLong("retryAt")==old-1 && marker().getLong("remember")==keep,
                "changed provider deadline or retention");
        now=old-2; dispatch();
        check(DeskNet.count("token")==1, "late wake bypassed delay");
        // JobScheduler runs just after the previous registration would have expired.
        now=old+1; ack(); dispatch(); completed(2);
    }
    static void cases() throws Exception {
        lateWake(true);
        lateWake(false);
        acrossDeadline("120");
        acrossDeadline("86400");
        deferredRotation(DeskPushRetry.ATTEMPTS-1, 503, "120", 900000);
        deferredRotation(DeskPushRetry.ATTEMPTS-1, 200, null, 900000);
        deferredRotation(0, 429, "3600", 3600000);
        for (int status : new int[]{200,409}) {
            begin();
            DeskNet.reply("token", status, status==200 ? ACK : "{}", null, () -> { rotate(); rotate(); });
            ack(); dispatch(); completed(2);
        }
        begin();
        MemoryPreferences.committed=()->{ MemoryPreferences.committed=null; rotate(); };
        ack(); ack(); dispatch(); completed(2); // Rotation while clearing the previous marker.
        begin();
        DeskPushClient.settings(c).edit().remove("device").commit();
        rotate(); drain();
        check(DeskNet.sent.isEmpty() && raw().equals("[]"), "logout recreated a binding");
        begin();
        FirebaseMessaging.hook = TokenRotationTest::rotate;
        ack(); dispatch(); completed(1); // The SDK changed its answer during getToken.
        for (String invalid : new String[]{"{}", "{\"enabled\":false}", "{\"enabled\":\"true\"}", "broken"}) {
            begin(); DeskNet.reply("token", 200, invalid, null, null); dispatch();
            now = marker().getLong("retryAt"); FirebaseMessaging.instance.token = NEW;
            ack(); dispatch(); completed(2);
        }
        for (int status : new int[]{408,429,503}) {
            begin();
            DeskNet.reply("token", status, "{}", "120", TokenRotationTest::rotate);
            dispatch();
            check(marker().getLong("retryAt") == now + 120000 && DeskNet.count("token")==1, "provider delay lost");
            now += 119999; dispatch(); check(DeskNet.count("token")==1, "early retry");
            now++; ack(); dispatch(); completed(2);
        }
        begin();
        FirebaseMessaging.instance.failure = new TimeoutException("synthetic lookup timeout");
        dispatch();
        check(DeskNet.sent.isEmpty() && JobScheduler.instance.pending!=null, "timeout without job");
        now = marker().getLong("retryAt"); FirebaseMessaging.instance.failure=null;
        FirebaseMessaging.instance.token=NEW; ack(); dispatch(); completed(1);
        begin();
        now+=DeskPushRetry.LIFE+1; ack(); rotate(); drain(); drain(); completed(1);
        begin();
        DeskNet.reply("token", 401, "{}", null, TokenRotationTest::rotate); dispatch();
        check(!DeskPushClient.settings(c).contains("device") && raw().equals("[]"), "revoked device retained");
        begin();
        DeskNet.reply("token", 401, "{}", null, () -> DeskPushClient.settings(c).edit().putString("device",other).commit());
        dispatch();
        check(other.equals(DeskPushClient.settings(c).getString("device","")) && raw().equals("[]"), "old response affected replacement");
        begin();
        DeskNet.reply("token", 409, "{}", null, null); dispatch();
        check(raw().equals("[]") && JobScheduler.instance.pending==null, "unrotated conflict repeated");
        begin();
        DeskNet.reply("token", 200, ACK, null, () -> MemoryPreferences.fail=true); dispatch();
        MemoryPreferences.fail=false; Context.stores.clear(); marker();
        FirebaseMessaging.instance.token=NEW; ack(); dispatch(); completed(2);
        begin();
        DeskPushRetryJob job=new DeskPushRetryJob(); JobParameters params=new JobParameters();
        CountDownLatch blocked=new CountDownLatch(1),release=new CountDownLatch(1);
        DeskNet.beforeRead=() -> {
            blocked.countDown();
            try { release.await(5,TimeUnit.SECONDS); }
            catch (InterruptedException stopped) { Thread.currentThread().interrupt(); }
        };
        ack(); check(job.onStartJob(params),"job did not start");
        check(blocked.await(5,TimeUnit.SECONDS),"network read did not block");
        check(job.onStopJob(params), "stuck request did not request rescheduling");
        release.countDown(); drain();
        check(job.finished==0 && DeskNet.disconnects>0, "job cancellation did not disconnect");
        marker(); FirebaseMessaging.instance.token=NEW; ack(); dispatch(); completed(2);
        begin();
        for (int i=0;i<DeskPushRetry.ATTEMPTS;i++) {
            DeskNet.reply("token",200,"{}",null,null); dispatch();
            if (i+1<DeskPushRetry.ATTEMPTS) now=marker().getLong("retryAt");
        }
        check(DeskNet.count("token")==DeskPushRetry.ATTEMPTS && raw().equals("[]") &&
                JobScheduler.instance.pending==null, "unconfirmed retries not bounded");
    }
    public static void main(String[] args) throws Exception {
        Thread.setDefaultUncaughtExceptionHandler((t,e)->{e.printStackTrace();System.exit(1);});
        System.setProperty("prefs.dir",args[0]);
        if ("crash".equals(args[1])) {
            begin();
            DeskNet.reply("token",200,ACK,null,TokenRotationTest::rotate);
            DeskNet.reply("token",200,ACK,null,()->{
                marker();
                check(DeskNet.count("token")==2, "replacement not sent");
                Runtime.getRuntime().halt(77); // Terminate only this test subprocess before it can read the reply.
            });
            dispatch(); throw new AssertionError("replacement never reached server");
        } else if ("restore".equals(args[1])) {
            now=1700000001000L; DeskPushRetry.clock=()->now;
            marker();
            FirebaseMessaging.instance.token=NEW; ack(); dispatch(); completed(1);
        } else {
            cases();
        }
        System.out.println("Mobile22 token rotation "+args[1]+" checks passed: "+checks);
        System.exit(0);
    }
}
