package ru.oktabrew.desk.mobile;

import android.app.job.JobParameters;
import android.app.job.JobService;

// The system supplies network availability; the private queue decides which
// bounded attempt is due. No process lifetime or wake lock is held between jobs.
public final class DeskPushRetryJob extends JobService {
    private volatile DeskPushRetry.Stop active;
    @Override public boolean onStartJob(JobParameters parameters) {
        DeskPushRetry.Stop own = new DeskPushRetry.Stop();own.job = true;active = own;
        DeskPushClient.execute(() -> {
            DeskPushRetry.run(getApplicationContext(), own);
            if (active == own && !own.stopped) {
                active = null;
                jobFinished(parameters, false);
                if(!own.storageFailed)DeskPushRetry.schedule(getApplicationContext());
            }
        });
        return true;
    }
    @Override public boolean onStopJob(JobParameters parameters) {
        DeskPushRetry.Stop own = active;active = null;
        if (own != null) own.cancel();
        return true;
    }
}
