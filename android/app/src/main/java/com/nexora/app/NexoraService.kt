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
import org.json.JSONObject

class NexoraService : Service() {
    private val channelId = "nexora"
    private var running = false
    private var thread: Thread? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var lastNetwork: Boolean = false
    private var backoff = 5000L

    override fun onCreate() {
        super.onCreate()
        Prefs.init(this)
        createChannel()
        startForeground(1, buildNotification("Starting…"))
        registerNetworkCallback()
        Logger.log("Application Started")
        AppStatus.deviceStatus = "running"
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
        AppStatus.connectionStatus = "disconnected"
        AppStatus.deviceStatus = "stopped"
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun runLoop() {
        Logger.log("Device Identified")
        while (running) {
            val network = DeviceInfo.networkAvailable(this)
            val netType = DeviceInfo.networkType(this)
            AppStatus.networkType = netType
            AppStatus.batteryLevel = DeviceInfo.batteryLevel(this)
            if (network != lastNetwork) {
                lastNetwork = network
                if (network) {
                    Logger.log("Network Restored")
                    AppStatus.connectionStatus = "reconnecting"
                } else {
                    Logger.log("Connection Lost")
                    AppStatus.connectionStatus = "disconnected"
                }
            }
            if (!network) {
                Logger.log("Waiting for network")
                AppStatus.serverStatus = "offline"
                sleep(5000)
                continue
            }
            Logger.log("Connecting to Server")
            AppStatus.connectionStatus = "reconnecting"
            val start = System.currentTimeMillis()
            try {
                val result = ApiClient.heartbeat(
                    Prefs.serverUrl,
                    Prefs.deviceToken,
                    DeviceInfo.batteryLevel(this),
                    DeviceInfo.isCharging(this),
                    network,
                    0,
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
                    AppStatus.lastSync = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.getDefault()).format(java.util.Date())
                    backoff = 5000L
                    // Handle pending commands.
                    handleCommands(result.pendingCommands)
                } else {
                    Logger.log("Connection Lost")
                    Logger.log("Reconnecting")
                    AppStatus.connectionStatus = "reconnecting"
                    AppStatus.serverStatus = "offline"
                    sleep(backoff)
                    backoff = (backoff * 2).coerceAtMost(60000L)
                    continue
                }
            } catch (e: Exception) {
                Logger.log("Connection Lost: ${e.message}")
                Logger.log("Reconnecting")
                AppStatus.connectionStatus = "reconnecting"
                AppStatus.serverStatus = "offline"
                sleep(backoff)
                backoff = (backoff * 2).coerceAtMost(60000L)
                continue
            }
            sleep(30000)
        }
    }

    private fun handleCommands(commands: org.json.JSONArray) {
        for (i in 0 until commands.length()) {
            val cmd = commands.optJSONObject(i) ?: continue
            val id = cmd.optString("id")
            val type = cmd.optString("type")
            Logger.log("Command received: $type")
            var status = "completed"
            var result: JSONObject? = null
            var error: String? = null
            try {
                when (type) {
                    "request_service_start" -> {
                        // Service already running; acknowledge.
                        result = JSONObject().put("service", "running")
                    }
                    "request_service_stop" -> {
                        // Stop requested by owner: stop self.
                        result = JSONObject().put("service", "stopping")
                        // Defer stop to after reporting.
                        Thread { sleep(500); stopSelf() }.start()
                    }
                    "request_connection_recovery" -> {
                        // Force a reconnect cycle.
                        result = JSONObject().put("recovery", "triggered")
                    }
                    "refresh_status" -> {
                        result = JSONObject()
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
                // Wake the loop quickly by interrupting sleep? Thread.sleep not interruptible easily; rely on next iteration.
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