package com.nexora.app

import android.graphics.Color

object AppStatus {
    @Volatile var connectionStatus: String = "starting"
    @Volatile var serverStatus: String = "unknown"
    @Volatile var pingMs: Long = -1
    @Volatile var networkType: String = "unknown"
    @Volatile var batteryLevel: Int = 0
    @Volatile var charging: Boolean = false
    @Volatile var deviceStatus: String = "idle"
    @Volatile var lastSync: String = "—"
    @Volatile var lastSuccessfulConnection: String = "—"
    @Volatile var reconnectionAttempts: Int = 0
    @Volatile var termuxInstalled: Boolean = false
    @Volatile var termuxBridgeReady: Boolean = false
    @Volatile var smsEnabled: Boolean = false
    @Volatile var serviceRunning: Boolean = false
    @Volatile var lastError: String = ""

    fun colorFor(status: String): Int = when (status) {
        "connected" -> Color.parseColor("#00C853")
        "disconnected" -> Color.parseColor("#D50000")
        "reconnecting", "connecting", "starting" -> Color.parseColor("#FFAB00")
        "stopped" -> Color.parseColor("#9E9E9E")
        "auth_required" -> Color.parseColor("#FF6D00")
        else -> Color.parseColor("#9E9E9E")
    }
}
