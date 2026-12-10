package com.nexora.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.IBinder

class NexoraService : Service() {
    private val channelId = "nexora"
    private var running = false
    private var thread: Thread? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var lastNetwork: Boolean = false

    override fun onCreate() {
        super.onCreate()
        Prefs.init(this)
        createChannel()
        startForeground(1, buildNotification("Starting…"))
        registerNetworkCallback()
        Logger.log("Application Started")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!running) {
            running = true
            thread = Thread { runLoop() }.apply { start() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        thread?.interrupt()
        unregisterNetworkCallback()
        Logger.log("Service Stopped")
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun runLoop() {
        Logger.log("Device Identified")
        var backoff = 5000L
        while (running) {
            val network = DeviceInfo.networkAvailable(this)
            if (network != lastNetwork) {
                lastNetwork = network
                if (network) Logger.log("Network Restored") else Logger.log("Connection Lost")
            }
            if (!network) {
                Logger.log("Waiting for network")
                sleep(5000)
                continue
            }
            Logger.log("Connecting to Server")
            val start = System.currentTimeMillis()
            try {
                val ok = ApiClient.heartbeat(
                    Prefs.serverUrl,
                    Prefs.deviceToken,
                    DeviceInfo.batteryLevel(this),
                    DeviceInfo.isCharging(this),
                    network,
                    System.currentTimeMillis() - start,
                )
                val ping = System.currentTimeMillis() - start
                if (ok) {
                    Logger.log("Authentication Successful")
                    Logger.log("Server Ping: ${ping}ms")
                    updateNotification("Connected · ${DeviceInfo.batteryLevel(this)}%")
                    backoff = 5000L
                } else {
                    Logger.log("Connection Lost")
                    Logger.log("Reconnecting")
                    sleep(backoff)
                    backoff = (backoff * 2).coerceAtMost(60000L)
                    continue
                }
            } catch (e: Exception) {
                Logger.log("Connection Lost: ${e.message}")
                Logger.log("Reconnecting")
                sleep(backoff)
                backoff = (backoff * 2).coerceAtMost(60000L)
                continue
            }
            sleep(30000)
        }
    }

    private fun sleep(ms: Long) {
        try { Thread.sleep(ms) } catch (_: InterruptedException) { }
    }

    private fun buildNotification(text: String): Notification {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, channelId)
                .setContentTitle("NEXORA")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setOngoing(true)
                .build()
        } else {
            Notification.Builder(this)
                .setContentTitle("NEXORA")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setOngoing(true)
                .build()
        }
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(1, buildNotification(text))
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(channelId, "NEXORA", NotificationManager.IMPORTANCE_LOW)
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(channel)
        }
    }

    private fun registerNetworkCallback() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val request = NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                Logger.log("Network available")
            }
            override fun onLost(network: Network) {
                Logger.log("Network lost")
            }
        }
        networkCallback = callback
        cm.registerNetworkCallback(request, callback)
    }

    private fun unregisterNetworkCallback() {
        networkCallback?.let {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            cm.unregisterNetworkCallback(it)
        }
    }

    companion object {
        const val ACTION_STOP = "com.nexora.app.STOP"
    }
}
