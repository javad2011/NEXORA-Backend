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
import androidx.work.WorkManager
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

class NexoraService : Service() {
    private val channelId = "nexora"
    private val running = AtomicBoolean(false)
    private val lock: Any = java.lang.Object()
    private var thread: Thread? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var lastNetwork: Boolean = false
    private val backoffSteps = longArrayOf(2000L, 5000L, 10000L, 20000L, 30000L)
    private var backoffIndex = 0
    private var reconnectAttempts = 0
    private var authExpired = false

    override fun onCreate() {
        super.onCreate()
        Prefs.init(this)
        createChannel()
        startForeground(1, buildNotification("Starting…"))
        registerNetworkCallback()
        Logger.log("Application Started")
        AppStatus.deviceStatus = "running"
        RecoveryScheduler.schedule(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            running.set(false)
            wake()
            thread?.interrupt()
            RecoveryScheduler.cancel(this)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        if (authExpired) {
            authExpired = false
        }
        if (!running.get()) {
            running.set(true)
            thread = Thread { runLoop() }.apply { start() }
        }
        RecoveryScheduler.schedule(this)
        return START_STICKY
    }

    override fun onDestroy() {
        running.set(false)
        wake()
        thread?.interrupt()
        unregisterNetworkCallback()
        Logger.log("Service Stopped")
        AppStatus.connectionStatus = "disconnected"
        AppStatus.deviceStatus = "stopped"
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun runLoop() {
        Logger.log("Device Identified")
        while (running.get() && !authExpired) {
            val network = DeviceInfo.networkAvailable(this)
            val netType = DeviceInfo.networkType(this)
            AppStatus.networkType = netType
            AppStatus.batteryLevel = DeviceInfo.batteryLevel(this)
            if (network != lastNetwork) {
                lastNetwork = network
                if (network) {
                    Logger.log("Network Restored")
                    AppStatus.connectionStatus = "reconnecting"
                    wake()
                } else {
                    Logger.log("Connection Lost")
                    AppStatus.connectionStatus = "disconnected"
                    recordDisconnection()
                }
            }
            if (!network) {
                Logger.log("Waiting for network")
                AppStatus.serverStatus = "offline"
                AppStatus.connectionStatus = "disconnected"
                waitFor(30000L)
                continue
            }

            AppStatus.connectionStatus = "reconnecting"
            val start = System.currentTimeMillis()
            try {
                val result = ApiClient.heartbeat(
                    Prefs.serverUrl,
                    Prefs.deviceToken,
                    DeviceInfo.batteryLevel(this),
                    DeviceInfo.isCharging(this),
                    network,
                    netType,
                    System.currentTimeMillis() - start,
                    reconnectAttempts,
                    DeviceInfo.simInfo(this),
                )
                val ping = System.currentTimeMillis() - start
                AppStatus.pingMs = ping
                if (result.ok) {
                    Logger.log("Authentication Successful")
                    Logger.log("Server Ping: ${ping}ms")
                    updateNotification("Connected · ${DeviceInfo.batteryLevel(this)}%")
                    AppStatus.connectionStatus = "connected"
                    AppStatus.serverStatus = "online"
                    val nowText = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
                    AppStatus.lastSync = nowText
                    AppStatus.lastSuccessfulConnection = nowText
                    Prefs.lastSuccessfulConnectionAt = System.currentTimeMillis()
                    AppStatus.reconnectionAttempts = 0
                    reconnectAttempts = 0
                    backoffIndex = 0
                    handleCommands(result.pendingCommands)
                    waitFor(30000L)
                } else {
                    if (result.statusCode == 401 || result.statusCode == 403) {
                        handleAuthExpired()
                        return
                    }
                    Logger.log("Connection Lost")
                    Logger.log("Reconnecting")
                    AppStatus.connectionStatus = "reconnecting"
                    AppStatus.serverStatus = "offline"
                    reconnectAttempts += 1
                    AppStatus.reconnectionAttempts = reconnectAttempts
                    val delay = backoffSteps[backoffIndex]
                    backoffIndex = (backoffIndex + 1).coerceAtMost(backoffSteps.size - 1)
                    waitFor(delay)
                }
            } catch (e: Exception) {
                Logger.log("Connection Lost: ${e.message}")
                Logger.log("Reconnecting")
                AppStatus.connectionStatus = "reconnecting"
                AppStatus.serverStatus = "offline"
                reconnectAttempts += 1
                AppStatus.reconnectionAttempts = reconnectAttempts
                val delay = backoffSteps[backoffIndex]
                backoffIndex = (backoffIndex + 1).coerceAtMost(backoffSteps.size - 1)
                waitFor(delay)
            }
        }
    }

    private fun handleAuthExpired() {
        authExpired = true
        running.set(false)
        Logger.log("Authentication expired")
        AppStatus.connectionStatus = "disconnected"
        AppStatus.serverStatus = "offline"
        updateNotification("Authentication expired")
        stopSelf()
    }

    private fun handleCommands(commands: org.json.JSONArray) {
        for (i in 0 until commands.length()) {
            val cmd = commands.optJSONObject(i) ?: continue
            val id = cmd.optString("id")
            val type = cmd.optString("type")
            Logger.log("Command received: $type")
            var status = "completed"
            var result: org.json.JSONObject? = null
            var error: String? = null
            try {
                when (type) {
                    "request_service_start" -> {
                        result = org.json.JSONObject().put("service", "running")
                    }
                    "request_service_stop" -> {
                        result = org.json.JSONObject().put("service", "stopping")
                        Thread { Thread.sleep(500); stopSelf() }.start()
                    }
                    "request_connection_recovery" -> {
                        result = org.json.JSONObject().put("recovery", "triggered")
                        reconnectAttempts = 0
                        AppStatus.reconnectionAttempts = 0
                        backoffIndex = 0
                    }
                    "refresh_status" -> {
                        result = org.json.JSONObject()
                            .put("battery", DeviceInfo.batteryLevel(this))
                            .put("charging", DeviceInfo.isCharging(this))
                            .put("network", DeviceInfo.networkAvailable(this))
                            .put("networkType", DeviceInfo.networkType(this))
                    }
                    "get_sim_info" -> {
                        result = DeviceInfo.simInfo(this)
                    }
                    else -> {
                        status = "failed"
                        error = "Unknown command type"
                    }
                }
            } catch (e: Exception) {
                status = "failed"
                error = e.message
            }
            ApiClient.reportCommandResult(Prefs.serverUrl, Prefs.deviceToken, id, status, result, error)
            Logger.log("Command $type -> $status")
        }
    }

    private fun recordDisconnection() {
        Prefs.lastDisconnectedAt = System.currentTimeMillis()
    }

    private fun waitFor(ms: Long) {
        synchronized(lock) {
            try {
                (lock as java.lang.Object).wait(ms)
            } catch (_: InterruptedException) {
            }
        }
    }

    private fun wake() {
        synchronized(lock) {
            (lock as java.lang.Object).notifyAll()
        }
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
                lastNetwork = true
                wake()
            }
            override fun onLost(network: Network) {
                Logger.log("Network lost")
                lastNetwork = false
                wake()
            }
            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                wake()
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