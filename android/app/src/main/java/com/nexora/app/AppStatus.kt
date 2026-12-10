package com.nexora.app

import android.graphics.Color

object AppStatus {
    @Volatile var connectionStatus: String = "unknown" // connected/disconnected/reconnecting/unknown
    @Volatile var serverStatus: String = "unknown"
    @Volatile var pingMs: Long = -1
    @Volatile var networkType: String = "unknown"
    @Volatile var batteryLevel: Int = 0
    @Volatile var deviceStatus: String = "idle"
    @Volatile var lastSync: String = "—"
    @Volatile var lastSuccessfulConnection: String = "—"
    @Volatile var reconnectionAttempts: Int = 0

    fun colorFor(status: String): Int = when (status) {
        "connected" -> Color.parseColor("#00C853")
        "disconnected" -> Color.parseColor("#D50000")
        "reconnecting" -> Color.parseColor("#FFAB00")
        else -> Color.parseColor("#9E9E9E")
    }
}