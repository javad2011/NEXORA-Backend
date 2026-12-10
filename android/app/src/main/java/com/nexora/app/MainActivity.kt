package com.nexora.app

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.UUID

class MainActivity : Activity() {
    private lateinit var statusText: TextView
    private lateinit var serverText: TextView
    private lateinit var pingText: TextView
    private lateinit var networkText: TextView
    private lateinit var batteryText: TextView
    private lateinit var deviceText: TextView
    private lateinit var syncText: TextView
    private lateinit var lastSuccessText: TextView
    private lateinit var reconnectText: TextView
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
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1001)
            }
        }
        Logger.listener = { line -> runOnUiThread { appendLog(line) } }
        if (!Prefs.isConfigured) {
            showSetup()
        } else {
            showStatus()
            startService()
        }
    }

    override fun onResume() {
        super.onResume()
        if (Prefs.isConfigured) handler.post(refreshRunnable)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(refreshRunnable)
    }

    private fun showSetup() {
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 32, 32, 32); setBackgroundColor(Color.BLACK) }
        val title = TextView(this).apply { text = "NEXORA"; textSize = 22f; setTextColor(Color.WHITE) }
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
                    Prefs.deviceName = devName
                    Prefs.deviceUid = uid
                    Logger.log("Device Registered")
                    Logger.log("Authentication Successful")
                    runOnUiThread { showStatus(); startService() }
                } catch (e: Exception) {
                    Logger.log("Registration failed: ${e.message}")
                }
            }.start()
        }
        layout.addView(title)
        layout.addView(server)
        layout.addView(code)
        layout.addView(name)
        layout.addView(button)
        setContentView(layout)
    }

    private fun showStatus() {
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 32, 32, 32); setBackgroundColor(Color.BLACK) }
        val title = TextView(this).apply { text = "NEXORA"; textSize = 24f; setTextColor(Color.WHITE); gravity = Gravity.CENTER }
        statusText = label("CONNECTION STATUS", "unknown")
        serverText = label("SERVER STATUS", "unknown")
        pingText = label("PING (ms)", "—")
        networkText = label("NETWORK TYPE", "—")
        batteryText = label("BATTERY LEVEL", "—")
        deviceText = label("DEVICE STATUS", "—")
        lastSuccessText = label("LAST SUCCESSFUL CONNECTION", "—")
        syncText = label("LAST SYNC", "—")
        reconnectText = label("RECONNECTION ATTEMPTS", "0")

        val startBtn = Button(this).apply { text = "Start service" }
        val stopBtn = Button(this).apply { text = "Stop service" }
        logText = TextView(this).apply { textSize = 12f; setTextColor(Color.LTGRAY) }
        val scroll = ScrollView(this).apply { addView(logText) }

        startBtn.setOnClickListener { startService() }
        stopBtn.setOnClickListener { stopService() }

        layout.addView(title)
        layout.addView(statusText)
        layout.addView(serverText)
        layout.addView(pingText)
        layout.addView(networkText)
        layout.addView(batteryText)
        layout.addView(deviceText)
        layout.addView(lastSuccessText)
        layout.addView(syncText)
        layout.addView(reconnectText)
        layout.addView(startBtn)
        layout.addView(stopBtn)
        layout.addView(scroll)
        setContentView(layout)
        for (line in Logger.all()) appendLog(line)
        updateStatus()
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
        statusText.text = "CONNECTION STATUS: ${AppStatus.connectionStatus.uppercase()}"
        statusText.setTextColor(AppStatus.colorFor(AppStatus.connectionStatus))
        serverText.text = "SERVER STATUS: ${AppStatus.serverStatus.uppercase()}"
        serverText.setTextColor(AppStatus.colorFor(if (AppStatus.serverStatus == "online") "connected" else "disconnected"))
        pingText.text = "PING (ms): ${if (AppStatus.pingMs < 0) "—" else AppStatus.pingMs}"
        networkText.text = "NETWORK TYPE: ${AppStatus.networkType}"
        batteryText.text = "BATTERY LEVEL: ${AppStatus.batteryLevel}%"
        deviceText.text = "DEVICE STATUS: ${AppStatus.deviceStatus}"
        syncText.text = "LAST SYNC: ${AppStatus.lastSync}"
        lastSuccessText.text = "LAST SUCCESSFUL CONNECTION: ${AppStatus.lastSuccessfulConnection}"
        reconnectText.text = "RECONNECTION ATTEMPTS: ${AppStatus.reconnectionAttempts}"
        lastSuccessText.setTextColor(AppStatus.colorFor(if (AppStatus.lastSuccessfulConnection == "—") "unknown" else "connected"))
    }

    private fun startService() {
        val intent = Intent(this, NexoraService::class.java)
        startForegroundService(intent)
        statusText.text = "CONNECTION STATUS: starting"
    }

    private fun stopService() {
        val intent = Intent(this, NexoraService::class.java).apply { action = NexoraService.ACTION_STOP }
        startService(intent)
        statusText.text = "CONNECTION STATUS: stopped"
    }

    private fun appendLog(line: String) {
        if (::logText.isInitialized) {
            logText.append(line + "\n")
        }
    }
}