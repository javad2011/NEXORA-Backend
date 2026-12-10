package com.nexora.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.UUID

class MainActivity : Activity() {
    private lateinit var statusText: TextView
    private lateinit var logText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        Logger.listener = { line ->
            runOnUiThread { appendLog(line) }
        }
        if (!Prefs.isConfigured) {
            showSetup()
        } else {
            showStatus()
            startService()
        }
    }

    private fun showSetup() {
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 32, 32, 32) }
        val title = TextView(this).apply { text = "NEXORA Setup"; textSize = 22f }
        val server = EditText(this).apply { hint = "Server URL (https://...)" }
        val code = EditText(this).apply { hint = "Pairing code" }
        val name = EditText(this).apply { hint = "Device name" }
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
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 32, 32, 32) }
        val title = TextView(this).apply { text = "NEXORA"; textSize = 22f }
        statusText = TextView(this).apply { text = "Status: starting" }
        val startBtn = Button(this).apply { text = "Start service" }
        val stopBtn = Button(this).apply { text = "Stop service" }
        logText = TextView(this).apply { textSize = 12f }
        val scroll = ScrollView(this).apply { addView(logText) }
        startBtn.setOnClickListener { startService() }
        stopBtn.setOnClickListener { stopService() }
        layout.addView(title)
        layout.addView(statusText)
        layout.addView(startBtn)
        layout.addView(stopBtn)
        layout.addView(scroll)
        setContentView(layout)
        for (line in Logger.all()) appendLog(line)
    }

    private fun startService() {
        val intent = Intent(this, NexoraService::class.java)
        startForegroundService(intent)
        statusText.text = "Status: running"
    }

    private fun stopService() {
        val intent = Intent(this, NexoraService::class.java).apply { action = NexoraService.ACTION_STOP }
        startService(intent)
        statusText.text = "Status: stopped"
    }

    private fun appendLog(line: String) {
        if (::logText.isInitialized) {
            logText.append(line + "\n")
        }
    }
}
