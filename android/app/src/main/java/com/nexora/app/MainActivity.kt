package com.nexora.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.UUID

class MainActivity : Activity() {
    private lateinit var serviceIndicator: TextView
    private lateinit var statusText: TextView
    private lateinit var serverText: TextView
    private lateinit var pingText: TextView
    private lateinit var networkText: TextView
    private lateinit var batteryText: TextView
    private lateinit var deviceText: TextView
    private lateinit var syncText: TextView
    private lateinit var lastSuccessText: TextView
    private lateinit var reconnectText: TextView
    private lateinit var termuxText: TextView
    private lateinit var smsText: TextView
    private lateinit var flashlightText: TextView
    private lateinit var permissionText: TextView
    private lateinit var logText: TextView
    private val handler = Handler(Looper.getMainLooper())
    private val refreshRunnable = object : Runnable {
        override fun run() {
            updateStatus()
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        Logger.listener = { line -> runOnUiThread { appendLog(line) } }
        if (!Prefs.isConfigured) {
            showSetup()
            return
        }
        showStatus()
        if (Prefs.serviceEnabled) {
            startService()
        } else {
            AppStatus.serviceRunning = false
            AppStatus.connectionStatus = "stopped"
        }
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.getStringExtra("request") == "sms") {
            Prefs.pendingPermission = ""
            if (!SmsSync.hasPermission(this)) requestMissingPermissions()
            else Logger.log("SMS permission is already granted")
        }
    }

    override fun onResume() {
        super.onResume()
        if (Prefs.isConfigured) {
            handler.post(refreshRunnable)
            updateStatus()
        }
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(refreshRunnable)
    }

    // ---- Setup -----------------------------------------------------------------

    private fun showSetup() {
        val layout = column()
        val title = TextView(this).apply { text = "NEXORA setup"; textSize = 22f; setTextColor(Color.WHITE) }
        val intro = TextView(this).apply {
            text = "Pair this phone with your NEXORA server. Create a pairing code in the NEXORA website, then enter it here."
            textSize = 14f
            setTextColor(Color.LTGRAY)
        }
        val server = EditText(this).apply { hint = "Server URL (https://...)"; setTextColor(Color.WHITE) }
        val code = EditText(this).apply { hint = "Pairing code"; setTextColor(Color.WHITE) }
        val name = EditText(this).apply { hint = "Device name"; setTextColor(Color.WHITE) }
        val button = Button(this).apply { text = "Register device" }
        button.setOnClickListener {
            val url = server.text.toString().trim()
            val pairing = code.text.toString().trim()
            val devName = name.text.toString().trim().ifBlank { "Android device" }
            if (url.isBlank() || pairing.isBlank()) {
                Logger.log("Server URL and pairing code are required")
                return@setOnClickListener
            }
            Thread {
                try {
                    Logger.log("Device Identified")
                    Logger.log("Connecting to Server")
                    val uid = if (Prefs.deviceUid.isBlank()) "android-${UUID.randomUUID()}" else Prefs.deviceUid
                    val result = ApiClient.pair(url, pairing, uid, devName)
                    Prefs.serverUrl = url
                    Prefs.deviceToken = result.deviceToken
                    Prefs.deviceId = result.deviceId
                    Prefs.deviceName = devName
                    Prefs.deviceUid = uid
                    Prefs.authFailed = false
                    Logger.log("Device Registered")
                    runOnUiThread {
                        showStatus()
                        requestMissingPermissions()
                        startService()
                    }
                } catch (e: Exception) {
                    Logger.log("Registration failed: ${e.message}")
                }
            }.start()
        }
        val permissions = TextView(this).apply {
            text = "Next steps:\n" +
                "1. Grant the Android permissions when NEXORA asks. They are needed for battery, flashlight, network and SMS.\n" +
                "2. Install Termux from F-Droid.\n" +
                "3. In Termux run: echo allow-external-apps=true >> ~/.termux/termux.properties && termux-reload-settings\n" +
                "4. Allow NEXORA to run commands in Termux: Android Settings > Apps > NEXORA > Permissions > Additional permissions.\n" +
                "5. Set battery optimisation to Unrestricted for NEXORA so the service keeps running."
            textSize = 13f
            setTextColor(Color.LTGRAY)
            setPadding(0, 24, 0, 0)
        }
        layout.addView(title)
        layout.addView(intro)
        layout.addView(server)
        layout.addView(code)
        layout.addView(name)
        layout.addView(button)
        layout.addView(permissions)
        setContentView(layout)
    }

    // ---- Status ----------------------------------------------------------------

    private fun showStatus() {
        val layout = column()
        val title = TextView(this).apply { text = "NEXORA"; textSize = 24f; setTextColor(Color.WHITE); gravity = Gravity.CENTER }
        serviceIndicator = TextView(this).apply {
            textSize = 22f
            gravity = Gravity.CENTER
            setPadding(0, 12, 0, 12)
            setTextColor(Color.GRAY)
        }
        statusText = label("CONNECTION STATUS", "starting")
        serverText = label("SERVER STATUS", "unknown")
        pingText = label("PING (ms)", "—")
        networkText = label("NETWORK TYPE", "—")
        batteryText = label("BATTERY", "—")
        deviceText = label("SERVICE", "running")
        lastSuccessText = label("LAST SUCCESSFUL CONNECTION", "—")
        syncText = label("LAST SYNC", "—")
        reconnectText = label("RECONNECTION ATTEMPTS", "0")
        termuxText = label("TERMUX", "checking…")
        smsText = label("SMS SYNC", "off")
        flashlightText = label("FLASHLIGHT", "unknown")
        permissionText = TextView(this).apply { textSize = 13f; setTextColor(Color.LTGRAY) }

        val grantBtn = Button(this).apply { text = "Grant missing permissions" }
        grantBtn.setOnClickListener { requestMissingPermissions() }

        val termuxBtn = Button(this).apply { text = "Open Termux setup" }
        termuxBtn.setOnClickListener {
            val opened = TermuxBridge.openTermux(this)
            Logger.log(if (opened) "Termux opened" else "Termux is not installed")
        }

        val copyTokenBtn = Button(this).apply { text = "Copy device token (secure transfer)" }
        copyTokenBtn.setOnClickListener {
            val token = Prefs.deviceToken
            if (token.isBlank()) {
                Logger.log("No device token available")
                return@setOnClickListener
            }
            val clipboard = getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? android.content.ClipboardManager
            if (clipboard == null) {
                Logger.log("Clipboard is not available on this device")
                return@setOnClickListener
            }
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText("nexora-device-token", token))
            // Verify the full token reached the clipboard (length only, never the value).
            val copied = clipboard.primaryClip?.getItemAt(0)?.text?.toString() ?: ""
            if (copied.length != token.length) {
                val msg = "Copy failed: clipboard has ${copied.length} of ${token.length} characters"
                Logger.log(msg)
                android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_LONG).show()
            } else {
                val msg = "Device token copied (${token.length} characters)"
                Logger.log(msg)
                android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_SHORT).show()
            }
        }

        val smsBtn = Button(this).apply { text = "Turn SMS sync on/off" }
        smsBtn.setOnClickListener {
            if (!Prefs.smsEnabled) {
                if (!SmsSync.hasPermission(this)) {
                    Logger.log("Grant SMS permission first")
                    requestMissingPermissions()
                    return@setOnClickListener
                }
                Prefs.smsEnabled = true
                Logger.log("SMS sync turned on. The server switch also controls this.")
            } else {
                Prefs.smsEnabled = false
                Logger.log("SMS sync turned off")
            }
        }

        // Owner-controlled service switch: STOP really stops the service and the
        // notification; START starts it again. Android Force Stop still needs the user.
        val startBtn = Button(this).apply {
            text = "START SERVICE"
            setBackgroundColor(Color.parseColor("#00A651"))
            setTextColor(Color.WHITE)
        }
        startBtn.setOnClickListener { startService() }
        val stopBtn = Button(this).apply {
            text = "STOP SERVICE"
            setBackgroundColor(Color.parseColor("#C62828"))
            setTextColor(Color.WHITE)
        }
        stopBtn.setOnClickListener { stopService() }
        val serviceRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        serviceRow.addView(startBtn, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        serviceRow.addView(stopBtn, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

        logText = TextView(this).apply { textSize = 12f; setTextColor(Color.LTGRAY) }
        val scroll = ScrollView(this).apply { addView(logText) }

        layout.addView(title)
        layout.addView(serviceIndicator)
        layout.addView(serviceRow)
        layout.addView(statusText)
        layout.addView(serverText)
        layout.addView(pingText)
        layout.addView(networkText)
        layout.addView(batteryText)
        layout.addView(deviceText)
        layout.addView(lastSuccessText)
        layout.addView(syncText)
        layout.addView(reconnectText)
        layout.addView(termuxText)
        layout.addView(smsText)
        layout.addView(flashlightText)
        val flashlightRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val flashOnBtn = Button(this).apply { text = "Flashlight ON" }
        flashOnBtn.setOnClickListener {
            try { DeviceControl.setFlashlight(this, true); Logger.log("Flashlight turned on") } catch (e: Exception) { Logger.log("Flashlight failed: ${e.message}") }
            updateStatus()
        }
        val flashOffBtn = Button(this).apply { text = "Flashlight OFF" }
        flashOffBtn.setOnClickListener {
            try { DeviceControl.setFlashlight(this, false); Logger.log("Flashlight turned off") } catch (e: Exception) { Logger.log("Flashlight failed: ${e.message}") }
            updateStatus()
        }
        flashlightRow.addView(flashOnBtn, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        flashlightRow.addView(flashOffBtn, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        layout.addView(flashlightRow)
        layout.addView(permissionText)
        layout.addView(grantBtn)
        layout.addView(termuxBtn)
        layout.addView(copyTokenBtn)
        layout.addView(smsBtn)
        layout.addView(scroll)
        setContentView(layout)
        for (line in Logger.all()) appendLog(line)
        updateStatus()
    }

    private fun column(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(32, 32, 32, 32)
        setBackgroundColor(Color.BLACK)
    }

    private fun label(name: String, value: String): TextView {
        val t = TextView(this)
        t.text = "$name: $value"
        t.textSize = 16f
        t.setTextColor(Color.WHITE)
        t.setPadding(0, 8, 0, 8)
        return t
    }

    private fun updateStatus() {
        if (!::statusText.isInitialized) return
        serviceIndicator.text = if (AppStatus.serviceRunning) "BACKGROUND SERVICE: ON" else "BACKGROUND SERVICE: OFF"
        serviceIndicator.setTextColor(AppStatus.colorFor(if (AppStatus.serviceRunning) "connected" else "stopped"))
        statusText.text = "CONNECTION STATUS: ${AppStatus.connectionStatus.uppercase()}"
        statusText.setTextColor(AppStatus.colorFor(AppStatus.connectionStatus))
        serverText.text = "SERVER STATUS: ${AppStatus.serverStatus.uppercase()}"
        serverText.setTextColor(AppStatus.colorFor(if (AppStatus.serverStatus == "online") "connected" else "disconnected"))
        pingText.text = "PING (ms): ${if (AppStatus.pingMs < 0) "—" else AppStatus.pingMs}"
        networkText.text = "NETWORK TYPE: ${AppStatus.networkType}"
        batteryText.text = "BATTERY: ${AppStatus.batteryLevel}%${if (AppStatus.charging) " (charging)" else ""}"
        deviceText.text = "SERVICE: ${if (AppStatus.serviceRunning) "running" else "stopped"}"
        syncText.text = "LAST SYNC: ${AppStatus.lastSync}"
        lastSuccessText.text = "LAST SUCCESSFUL CONNECTION: ${AppStatus.lastSuccessfulConnection}"
        reconnectText.text = "RECONNECTION ATTEMPTS: ${AppStatus.reconnectionAttempts}"
        val termux = TermuxBridge.status(this)
        termuxText.text = "TERMUX: " + when {
            !termux.optBoolean("installed") -> "not installed — install from F-Droid"
            !termux.optBoolean("runCommandPermission") -> "installed, permission missing"
            !termux.optBoolean("bridgeReady") -> "installed, bridge not ready"
            else -> "ready (v${termux.optString("version", "?")})"
        }
        termuxText.setTextColor(AppStatus.colorFor(if (termux.optBoolean("bridgeReady")) "connected" else "disconnected"))
        smsText.text = "SMS SYNC: " + when {
            !Prefs.smsEnabled -> "off"
            !SmsSync.hasPermission(this) -> "on, permission missing"
            else -> "on"
        }
        flashlightText.text = "FLASHLIGHT: " + when (DeviceControl.flashlightState()) {
            null -> "unknown"
            true -> "ON"
            false -> "OFF"
        }
        smsText.setTextColor(AppStatus.colorFor(if (Prefs.smsEnabled && SmsSync.hasPermission(this)) "connected" else "disconnected"))
        permissionText.text = permissionSummary()
        if (AppStatus.lastError.isNotBlank()) {
            permissionText.append("\nLast error: ${AppStatus.lastError}")
        }
    }

    private fun permissionSummary(): String {
        val snapshot = DeviceControl.permissionSnapshot(this)
        val names = listOf("CAMERA", "READ_SMS", "RECEIVE_SMS", "READ_PHONE_STATE", "BLUETOOTH_CONNECT", "POST_NOTIFICATIONS", "RUN_COMMAND")
        val lines = mutableListOf<String>()
        for (name in names) {
            val key = when (name) {
                "RUN_COMMAND" -> "RUN_COMMAND"
                else -> name
            }
            val granted = when (name) {
                "RUN_COMMAND" -> TermuxBridge.hasRunCommandPermission(this)
                "READ_PHONE_STATE" -> DeviceControl.hasPermission(this, Manifest.permission.READ_PHONE_STATE)
                "CAMERA" -> DeviceControl.hasPermission(this, Manifest.permission.CAMERA)
                "READ_SMS" -> SmsSync.hasPermission(this)
                "RECEIVE_SMS" -> DeviceControl.hasPermission(this, Manifest.permission.RECEIVE_SMS)
                "POST_NOTIFICATIONS" -> Build.VERSION.SDK_INT < 33 || DeviceControl.hasPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                "BLUETOOTH_CONNECT" -> Build.VERSION.SDK_INT < 31 || DeviceControl.hasPermission(this, Manifest.permission.BLUETOOTH_CONNECT)
                else -> snapshot.optBoolean(key)
            }
            lines.add("$name: ${if (granted) "granted" else "missing"}")
        }
        return "PERMISSIONS\n" + lines.joinToString("\n")
    }

    private fun requestMissingPermissions() {
        if (!Prefs.isConfigured) return
        val missing = DeviceControl.permissionsToRequest().filter {
            checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            Logger.log("All requested Android permissions are granted")
            return
        }
        Logger.log("Requesting ${missing.size} permission(s)")
        requestPermissions(missing.toTypedArray(), 1002)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        for (i in permissions.indices) {
            val granted = grantResults.getOrNull(i) == PackageManager.PERMISSION_GRANTED
            Logger.log("Permission ${permissions[i].substringAfterLast('.')}: ${if (granted) "granted" else "denied"}")
        }
        updateStatus()
    }

    private fun startService() {
        if (!Prefs.isConfigured) {
            Logger.log("Pair the device before starting the service")
            return
        }
        Prefs.serviceEnabled = true
        val intent = Intent(this, NexoraService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent) else startService(intent)
        AppStatus.serviceRunning = true
        AppStatus.connectionStatus = "connecting"
        Logger.log("Start requested by the owner")
        updateStatus()
    }

    private fun stopService(localOnly: Boolean = false) {
        Prefs.serviceEnabled = false
        try {
            startService(Intent(this, NexoraService::class.java).setAction(NexoraService.ACTION_STOP))
        } catch (e: Exception) {
            Logger.log("Stop intent failed: ${e.message}")
        }
        stopService(Intent(this, NexoraService::class.java))
        AppStatus.serviceRunning = false
        AppStatus.connectionStatus = "stopped"
        if (!localOnly) Logger.log("Stop requested by the owner")
        updateStatus()
    }

    private fun appendLog(line: String) {
        if (::logText.isInitialized) {
            logText.append(line + "\n")
        }
    }
}
