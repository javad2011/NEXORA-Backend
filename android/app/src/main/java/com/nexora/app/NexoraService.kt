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
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

class NexoraService : Service() {
    private val channelId = "nexora"
    private val running = AtomicBoolean(false)
    private val lock = java.lang.Object()
    private var thread: Thread? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var lastNetworkState: Boolean? = null
    private val backoffSteps = longArrayOf(2000L, 5000L, 10000L, 20000L, 30000L)
    private var backoffIndex = 0
    private var reconnectAttempts = 0
    @Volatile private var authExpired = false
    private var lastSmsSyncAt = 0L
    private var lastAppsReportAt = 0L

    override fun onCreate() {
        super.onCreate()
        Prefs.init(this)
        createChannel()
        try {
            startForeground(1, buildNotification("Starting…"))
        } catch (e: Exception) {
            Logger.log("Foreground start failed: ${e.message}")
        }
        registerNetworkCallback()
        DeviceControl.ensureTorchListener(this)
        AppStatus.deviceStatus = "running"
        AppStatus.serviceRunning = true
        AppStatus.connectionStatus = if (Prefs.authFailed) "auth_required" else "connecting"
        Logger.log("Application Started")
        RecoveryScheduler.schedule(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopEverything()
            return START_NOT_STICKY
        }
        if (!running.get() && !Prefs.authFailed) {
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
        AppStatus.serviceRunning = false
        Logger.log("Service Stopped")
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun stopEverything() {
        running.set(false)
        wake()
        thread?.interrupt()
        RecoveryScheduler.cancel(this)
        // Tell the server that the service is off on purpose, so the website
        // shows the real state instead of a stale "running" heartbeat.
        try {
            ApiClient.heartbeat(
                Prefs.serverUrl,
                Prefs.deviceToken,
                JSONObject().put("serviceRunning", false).put("reconnectionAttempts", reconnectAttempts),
            )
        } catch (_: Exception) {
        }
        AppStatus.serviceRunning = false
        AppStatus.connectionStatus = "stopped"
        AppStatus.serverStatus = "offline"
        AppStatus.deviceStatus = "stopped"
        Logger.log("Service stopped by the owner")
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun runLoop() {
        Logger.log("Device Identified")
        while (running.get()) {
            if (Prefs.authFailed) {
                authExpired = true
                running.set(false)
                AppStatus.connectionStatus = "auth_required"
                AppStatus.serverStatus = "offline"
                AppStatus.lastError = "The server rejected this device token. Pair the phone again."
                updateNotification("Pairing expired — open NEXORA")
                Logger.log("Device token rejected; recovery stopped until re-pairing")
                break
            }
            val state = buildState()
            val hasNetwork = state.optBoolean("networkAvailable", false)
            AppStatus.networkType = state.optString("networkType", "unknown")
            if (!hasNetwork) {
                if (lastNetworkState != false) {
                    lastNetworkState = false
                    Logger.log("Connection Lost")
                    AppStatus.connectionStatus = "disconnected"
                    AppStatus.serverStatus = "offline"
                    Prefs.lastDisconnectedAt = System.currentTimeMillis()
                }
                updateNotification("Waiting for network")
                waitFor(15000L)
                continue
            }

            AppStatus.connectionStatus = "reconnecting"
            val startedAt = System.currentTimeMillis()
            try {
                val result = ApiClient.heartbeat(Prefs.serverUrl, Prefs.deviceToken, state)
                val ping = System.currentTimeMillis() - startedAt
                if (result.ok) {
                    try {
                        val role = org.json.JSONObject(result.body).optString("role", "")
                        if (role.isNotBlank()) Prefs.deviceRole = role
                    } catch (_: Exception) {
                    }
                    if (lastNetworkState == false) Logger.log("Network Restored")
                    lastNetworkState = true
                    AppStatus.pingMs = ping
                    AppStatus.connectionStatus = "connected"
                    AppStatus.serverStatus = "online"
                    AppStatus.lastError = ""
                    val nowText = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
                    AppStatus.lastSync = nowText
                    AppStatus.lastSuccessfulConnection = nowText
                    Prefs.lastSuccessfulConnectionAt = System.currentTimeMillis()
                    AppStatus.reconnectionAttempts = 0
                    reconnectAttempts = 0
                    backoffIndex = 0
                    updateNotification("Connected · ${state.optInt("batteryLevel")}%")
                    Outbox.flush(Prefs.serverUrl, Prefs.deviceToken)
                    handleCommands(result.pendingCommands)
                    syncSmsIfDue()
                    waitFor(30000L)
                } else if (result.statusCode == 401 || result.statusCode == 403) {
                    Prefs.authFailed = true
                    AppStatus.connectionStatus = "auth_required"
                    AppStatus.serverStatus = "offline"
                    AppStatus.lastError = "The server rejected this device token. Pair the phone again."
                    updateNotification("Pairing expired — open NEXORA")
                    Logger.log("Device token rejected (HTTP ${result.statusCode})")
                    RecoveryScheduler.cancel(this)
                    stopSelf()
                    return
                } else {
                    onTemporaryFailure(describeHttpFailure(result.statusCode, result.body))
                }
            } catch (e: Exception) {
                onTemporaryFailure(e.message ?: e.javaClass.simpleName)
            }
        }
    }

    private fun describeHttpFailure(code: Int, body: String): String {
        val detail = try {
            val json = JSONObject(body)
            json.optJSONObject("error")?.optString("message").orEmpty()
        } catch (_: Exception) {
            ""
        }
        return if (detail.isBlank()) "Server answered HTTP $code" else "Server answered HTTP $code: ${detail.take(200)}"
    }

    private fun onTemporaryFailure(reason: String) {
        Logger.log("Connection Lost: $reason")
        Logger.log("Reconnecting")
        AppStatus.connectionStatus = "reconnecting"
        AppStatus.serverStatus = "offline"
        AppStatus.lastError = reason
        reconnectAttempts += 1
        AppStatus.reconnectionAttempts = reconnectAttempts
        val delay = backoffSteps[backoffIndex]
        backoffIndex = (backoffIndex + 1).coerceAtMost(backoffSteps.size - 1)
        updateNotification("Reconnecting in ${delay / 1000}s")
        waitFor(delay)
    }

    // ---- Device state ----------------------------------------------------------

    private fun buildState(): JSONObject {
        val network = DeviceControl.networkSnapshot(this)
        val battery = DeviceControl.battery(this)
        val termux = TermuxBridge.status(this)
        val permissions = DeviceControl.permissionSnapshot(this)
        AppStatus.batteryLevel = battery.optInt("level")
        AppStatus.charging = battery.optBoolean("charging")
        AppStatus.termuxInstalled = termux.optBoolean("installed")
        AppStatus.termuxBridgeReady = termux.optBoolean("bridgeReady")
        AppStatus.smsEnabled = Prefs.smsEnabled

        val state = JSONObject()
        state.put("batteryLevel", battery.optInt("level"))
        state.put("charging", battery.optBoolean("charging"))
        state.put("networkAvailable", DeviceInfo.networkAvailable(this))
        state.put("networkType", network.optString("networkType", "unknown"))
        state.put("pingMs", if (AppStatus.pingMs in 1..60000) AppStatus.pingMs else 0)
        state.put("reconnectionAttempts", reconnectAttempts)
        state.put("manufacturer", DeviceInfo.manufacturer())
        state.put("model", DeviceInfo.model())
        state.put("osVersion", DeviceInfo.androidVersion())
        state.put("appVersion", appVersion())
        state.put("serviceRunning", running.get())
        state.put("termux", termux)
        state.put("permissions", permissions)
        state.put("smsPermission", SmsSync.hasPermission(this))
        state.put("simInfo", DeviceInfo.simInfo(this))
        putIfPresent(state, "flashlightOn", DeviceControl.flashlightState())
        putIfPresent(state, "wifiEnabled", network.opt("wifiEnabled"))
        putIfPresent(state, "mobileDataEnabled", network.opt("mobileDataEnabled"))
        putIfPresent(state, "hotspotEnabled", network.opt("hotspotEnabled"))
        putIfPresent(state, "bluetoothEnabled", network.opt("bluetoothEnabled"))
        putIfPresent(state, "internetAvailable", network.opt("internetAvailable"))
        putIfPresent(state, "wifiSignalDbm", network.opt("wifiSignalDbm"))
        putIfPresent(state, "cellularSignalDbm", network.opt("cellularSignalDbm"))
        if (System.currentTimeMillis() - lastAppsReportAt > 3_600_000) {
            state.put("installedApps", DeviceControl.installedApps(this))
            lastAppsReportAt = System.currentTimeMillis()
        }
        return state
    }

    private fun putIfPresent(target: JSONObject, key: String, value: Any?) {
        if (value == null || value == JSONObject.NULL) return
        if (value is Int) {
            target.put(key, value)
        } else if (value is Boolean) {
            target.put(key, value)
        } else if (value is Double) {
            target.put(key, value.toInt())
        } else {
            target.put(key, value)
        }
    }

    private fun appVersion(): String = try {
        packageManager.getPackageInfo(packageName, 0).versionName ?: "unknown"
    } catch (_: Exception) {
        "unknown"
    }

    // ---- Command dispatch ------------------------------------------------------

    private fun handleCommands(commands: JSONArray) {
        for (i in 0 until commands.length()) {
            val cmd = commands.optJSONObject(i) ?: continue
            val id = cmd.optString("id")
            val type = cmd.optString("type")
            val payload = cmd.optJSONObject("payload") ?: JSONObject()
            Logger.log("Command received: $type")
            val outcome = CommandOutcome()
            try {
                when (type) {
                    "request_service_start" -> {
                        Prefs.serviceEnabled = true
                        RecoveryScheduler.schedule(this)
                        outcome.result = JSONObject().put("service", "running")
                    }
                    "request_service_stop" -> {
                        // Report first, then stop for real: the service, the
                        // notification and the recovery worker all end here.
                        Prefs.serviceEnabled = false
                        outcome.result = JSONObject().put("service", "stopped")
                        deliverCommand(id, outcome)
                        Logger.log("Stop command from the website")
                        Thread { Thread.sleep(800); stopEverything() }.start()
                        continue
                    }
                    "request_connection_recovery" -> {
                        reconnectAttempts = 0
                        AppStatus.reconnectionAttempts = 0
                        backoffIndex = 0
                        wake()
                        outcome.result = JSONObject().put("recovery", "triggered")
                    }
                    "refresh_status", "get_device_state" -> {
                        outcome.result = deviceStateReport()
                    }
                    "get_sim_info" -> {
                        outcome.result = DeviceInfo.simInfo(this)
                    }
                    "get_network_state" -> {
                        outcome.result = DeviceControl.networkSnapshot(this)
                    }
                    "set_flashlight" -> {
                        val on = payload.optBoolean("on", false)
                        outcome.result = DeviceControl.setFlashlight(this, on)
                        AppStatus.lastError = ""
                    }
                    "open_network_settings" -> {
                        val panel = payload.optString("panel", "wifi")
                        val opened = DeviceControl.openPanel(this, panel)
                        if (opened) {
                            outcome.result = JSONObject()
                                .put("opened", true)
                                .put("panel", panel)
                                .put("note", "Android opened the $panel settings screen on the phone. Change it there; the new state appears on the next heartbeat.")
                        } else {
                            outcome.status = "failed"
                            outcome.error = "Android did not open the $panel settings screen."
                        }
                    }
                    "list_apps" -> {
                        val apps = DeviceControl.installedApps(this)
                        outcome.result = JSONObject().put("count", apps.length()).put("apps", apps)
                    }
                    "check_termux" -> {
                        outcome.result = TermuxBridge.status(this)
                    }
                    "request_termux_setup" -> {
                        val opened = TermuxBridge.openTermux(this)
                        outcome.result = JSONObject()
                            .put("opened", opened)
                            .put("termux", TermuxBridge.status(this))
                            .put("note", "Termux must be installed and allow-external-apps must be true for commands to run.")
                    }
                    "exec_termux" -> {
                        if (Prefs.deviceRole != "primary_host") {
                            val refused = CommandOutcome("failed", null, "This device is not the primary execution host. Terminal commands run only on the primary host.")
                            deliverCommand(id, refused)
                            Logger.log("Termux command refused: device is not the primary execution host")
                            continue
                        }
                        runTermuxCommand(id, payload)
                        continue
                    }
                    "request_sms_permission" -> {
                        if (SmsSync.hasPermission(this)) {
                            outcome.result = JSONObject().put("permission", "granted")
                        } else {
                            Prefs.pendingPermission = "sms"
                            DeviceControl.openPanel(this, "app")
                            outcome.result = JSONObject()
                                .put("permission", "requested")
                                .put("note", "NEXORA opened the app permission screen on the phone. Grant SMS permission there, then turn SMS sync on.")
                        }
                    }
                    "set_sms_sync" -> {
                        val enabled = payload.optBoolean("enabled", false)
                        Prefs.smsEnabled = enabled
                        AppStatus.smsEnabled = enabled
                        if (!enabled) {
                            outcome.result = JSONObject().put("enabled", false)
                        } else if (!SmsSync.hasPermission(this)) {
                            outcome.status = "failed"
                            outcome.error = "SMS permission is not granted on the phone. Request it first."
                        } else {
                            val sync = try {
                                SmsSync.sync(this)
                            } catch (e: Exception) {
                                outcome.status = "failed"
                                outcome.error = e.message
                                JSONObject()
                            }
                            outcome.result = JSONObject().put("enabled", true).put("sync", sync)
                        }
                    }
                    "sync_sms" -> {
                        val mode = payload.optString("mode", "incremental")
                        outcome.result = SmsSync.sync(this, mode)
                    }
                    else -> {
                        outcome.status = "failed"
                        outcome.error = "Unknown command type: $type"
                    }
                }
            } catch (e: Exception) {
                outcome.status = "failed"
                outcome.error = e.message ?: e.javaClass.simpleName
            }
            deliverCommand(id, outcome)
            Logger.log("Command $type -> ${outcome.status}")
        }
    }

    private fun runTermuxCommand(commandId: String, payload: JSONObject) {
        val runId = payload.optString("runId", "")
        val command = payload.optString("command", "")
        if (runId.isBlank() || command.isBlank()) {
            deliverCommand(commandId, CommandOutcome("failed", null, "The terminal command or run id is missing"))
            return
        }
        if (!ApiClient.reportTerminalResult(Prefs.serverUrl, Prefs.deviceToken, runId, "running", null, null, null, null)) {
            Outbox.queueTerminalResult(runId, "running", null, null, null, null)
        }
        try {
            TermuxBridge.start(this, command, runId)
            Logger.log("Termux command started")
        } catch (e: Exception) {
            val message = e.message ?: "Termux could not start the command"
            Prefs.termuxError = message
            Logger.log("Termux start failed: $message")
            val sent = ApiClient.reportTerminalResult(Prefs.serverUrl, Prefs.deviceToken, runId, "failed", null, null, null, message)
            if (!sent) Outbox.queueTerminalResult(runId, "failed", null, null, null, message)
        }
    }


    private fun deviceStateReport(): JSONObject {
        val network = DeviceControl.networkSnapshot(this)
        val battery = DeviceControl.battery(this)
        val report = JSONObject()
            .put("battery", battery)
            .put("network", network)
            .put("flashlightOn", DeviceControl.flashlightState() ?: JSONObject.NULL)
            .put("termux", TermuxBridge.status(this))
            .put("permissions", DeviceControl.permissionSnapshot(this))
            .put("smsEnabled", Prefs.smsEnabled)
            .put("smsPermission", SmsSync.hasPermission(this))
            .put("manufacturer", DeviceInfo.manufacturer())
            .put("model", DeviceInfo.model())
            .put("androidVersion", DeviceInfo.androidVersion())
            .put("serviceRunning", running.get())
            .put("simInfo", DeviceInfo.simInfo(this))
        return report
    }

    private class CommandOutcome(
        var status: String = "completed",
        var result: JSONObject? = null,
        var error: String? = null,
    )

    private fun deliverCommand(commandId: String, outcome: CommandOutcome) {
        val sent = try {
            ApiClient.reportCommandResult(
                Prefs.serverUrl,
                Prefs.deviceToken,
                commandId,
                outcome.status,
                outcome.result,
                outcome.error,
            )
        } catch (_: Exception) {
            false
        }
        if (!sent) {
            Outbox.queueCommandResult(commandId, outcome.status, outcome.result, outcome.error)
            Logger.log("Command result queued for delivery")
        }
    }

    private fun syncSmsIfDue() {
        if (!Prefs.smsEnabled || !SmsSync.hasPermission(this)) return
        val now = System.currentTimeMillis()
        if (now - lastSmsSyncAt < 300_000) return
        lastSmsSyncAt = now
        try {
            SmsSync.sync(this, "incremental")
        } catch (e: Exception) {
            Logger.log("SMS sync failed: ${e.message}")
        }
    }

    // ---- Notification and network callback -------------------------------------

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
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, channelId)
        } else {
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("NEXORA")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(1, buildNotification(text))
        } catch (e: Exception) {
            Logger.log("Notification update failed: ${e.message}")
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(channelId, "NEXORA", NotificationManager.IMPORTANCE_LOW)
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(channel)
        }
    }

    private fun registerNetworkCallback() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val request = NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    Logger.log("Network available")
                    lastNetworkState = true
                    wake()
                }

                override fun onLost(network: Network) {
                    Logger.log("Network lost")
                    lastNetworkState = false
                    wake()
                }

                override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                    wake()
                }
            }
            networkCallback = callback
            cm.registerNetworkCallback(request, callback)
        } catch (e: Exception) {
            Logger.log("Network callback failed: ${e.message}")
        }
    }

    private fun unregisterNetworkCallback() {
        networkCallback?.let {
            try {
                val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
                cm.unregisterNetworkCallback(it)
            } catch (_: Exception) {
            }
        }
        networkCallback = null
    }

    companion object {
        const val ACTION_STOP = "com.nexora.app.STOP"
    }
}
