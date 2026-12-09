package com.loopsoar.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

/**
 * 前台服务：让内核在切出界面后继续活着。
 *
 * 为什么必须有它：Android 8+ 对后台进程有严格的"随手杀"策略——应用退到后台，
 * 系统会在几十秒内回收进程（尤其是内存紧张的机器）。我们的内核是一个 node 子进程，
 * 它会被一起杀掉，表现就是"切出去一会儿回来，正在跑的对话没了"。
 * 前台服务是唯一被系统承认的"我正在干活"的声明（带常驻通知）。
 *
 * 注意它不持有任何业务状态：只是让进程不被回收。内核进程仍由 MainActivity 管理，
 * 服务被杀/重启都不影响正在跑的那一轮（内核是独立进程，服务的生命周期只管"别被杀"）。
 */
public class EngineService extends Service {
    private static final String TAG = "Loopsoar";
    private static final String CHANNEL_ID = "loopsoar-engine";
    private static final int NOTIFICATION_ID = 1001;

    /**
     * 部分唤醒锁：屏幕熄灭后 CPU 仍可运行。
     *
     * 为什么必须有它：Android 在息屏后进入 Doze，CPU 会被逐步限流，网络也随之挂起。
     * 我们的内核是"一边跑工具一边等上游 SSE"的长连接，被限流的表现就是
     * **流中途断掉（terminated）/ 长时间收不到数据**——用户看到的是"后台运行时格外容易报错"。
     *
     * 用 PARTIAL_WAKE_LOCK（不亮屏、只保 CPU）+ WIFI 高性能锁，并在 onDestroy 释放：
     * 漏掉 release 会变成"应用关掉后电池还在掉"。
     */
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    private void acquireLocks() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Loopsoar:engine");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire();
        } catch (Exception err) {
            Log.w(TAG, "唤醒锁获取失败：" + err.getMessage());
        }
        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
                if (wm != null) {
                    // WIFI_MODE_FULL_HIGH_PERF：息屏时不让 Wi-Fi 降频（长连接断流的主因之一）
                    wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Loopsoar:wifi");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
        } catch (Exception err) {
            Log.w(TAG, "Wi-Fi 锁获取失败：" + err.getMessage());
        }
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
            // 已释放
        }
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {
            // 已释放
        }
    }

    public static void start(Context context) {
        try {
            Intent intent = new Intent(context, EngineService.class);
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (Exception err) {
            // 前台服务在极少数 ROM 上被禁（后台启动限制）：失败不应让 App 起不来
            Log.w(TAG, "前台服务启动失败：" + err.getMessage());
        }
    }

    public static void stop(Context context) {
        try {
            context.stopService(new Intent(context, EngineService.class));
        } catch (Exception ignored) {
            // 已经停了
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            startForeground(NOTIFICATION_ID, buildNotification());
        } catch (Exception err) {
            Log.w(TAG, "startForeground 失败：" + err.getMessage());
        }
        acquireLocks();
        // START_STICKY：被系统杀掉后自动重建（重建时 Activity 可能已不在，通知仍显示）
        return START_STICKY;
    }

    private Notification buildNotification() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID, "内核运行中", NotificationManager.IMPORTANCE_MIN);
                channel.setDescription("保持本机内核在后台运行");
                channel.setShowBadge(false);
                manager.createNotificationChannel(channel);
            }
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pending = PendingIntent.getActivity(this, 0, open, flags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setContentTitle("Loopsoar")
                .setContentText("内核在本机后台运行")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentIntent(pending)
                .setOngoing(true)
                .setPriority(Notification.PRIORITY_MIN);
        return builder.build();
    }

    @Override
    public void onDestroy() {
        // 服务被停/被杀时释放：否则会出现"应用已退出但电池继续掉"。
        releaseLocks();
        super.onDestroy();
    }

    public IBinder onBind(Intent intent) {
        return null;
    }
}
