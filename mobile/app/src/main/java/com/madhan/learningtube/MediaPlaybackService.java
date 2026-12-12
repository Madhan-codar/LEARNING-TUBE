package com.madhan.learningtube;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.webkit.WebView;

import java.lang.ref.WeakReference;

/**
 * Keeps the process alive in the background while a video is playing and
 * exposes play/pause controls in the notification, so playback behaves like
 * a browser tab.
 */
public class MediaPlaybackService extends Service {
    private static final String CHANNEL_ID = "learning-tube-playback";
    static final String ACTION_PLAY = "com.madhan.learningtube.PLAY";
    static final String ACTION_PAUSE = "com.madhan.learningtube.PAUSE";
    static final String EXTRA_TITLE = "title";

    /** Set by MainActivity so notification actions can drive the WebView player. */
    public static WeakReference<WebView> webViewRef = new WeakReference<>(null);

    private PowerManager.WakeLock wakeLock;
    private String title = "Learning Tube";

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String action = intent.getAction();
            if (ACTION_PLAY.equals(action)) {
                runPlayerCommand("playVideo");
            } else if (ACTION_PAUSE.equals(action)) {
                runPlayerCommand("pauseVideo");
            }
            String extra = intent.getStringExtra(EXTRA_TITLE);
            if (extra != null && !extra.isEmpty()) {
                title = extra;
            }
        }
        createChannel();
        startForeground(1, buildNotification());
        acquireWakeLock();
        return START_NOT_STICKY;
    }

    private void runPlayerCommand(String command) {
        WebView view = webViewRef.get();
        if (view == null) {
            return;
        }
        view.post(() -> view.evaluateJavascript(
                "window.LTPlayer && window.LTPlayer.command('" + command + "')", null));
    }

    private Notification buildNotification() {
        Intent playIntent = new Intent(this, MediaPlaybackService.class).setAction(ACTION_PLAY);
        Intent pauseIntent = new Intent(this, MediaPlaybackService.class).setAction(ACTION_PAUSE);
        PendingIntent play = PendingIntent.getService(this, 1, playIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent pause = PendingIntent.getService(this, 2, pauseIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open = PendingIntent.getActivity(this, 3,
                new Intent(this, MainActivity.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return builder
                .setContentTitle(title)
                .setContentText("Learning Tube")
                .setContentIntent(open)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setOngoing(true)
                .setShowWhen(false)
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, android.R.drawable.ic_media_pause),
                        "Pause", pause).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, android.R.drawable.ic_media_play),
                        "Play", play).build())
                .build();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(new NotificationChannel(
                        CHANNEL_ID, "Playback", NotificationManager.IMPORTANCE_LOW));
            }
        }
    }

    private void acquireWakeLock() {
        if (wakeLock == null) {
            PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
            if (power != null) {
                wakeLock = power.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK, "LearningTube:playback");
                wakeLock.setReferenceCounted(false);
            }
        }
        if (wakeLock != null && !wakeLock.isHeld()) {
            wakeLock.acquire();
        }
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
