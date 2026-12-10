package com.nexora.app

import android.content.Context
import android.content.SharedPreferences

object Prefs {
    private const val NAME = "nexora"
    private lateinit var prefs: SharedPreferences

    fun init(context: Context) {
        prefs = context.getSharedPreferences(NAME, Context.MODE_PRIVATE)
    }

    var serverUrl: String
        get() = prefs.getString("server_url", "") ?: ""
        set(value) = prefs.edit().putString("server_url", value.trim().trimEnd('/')).apply()

    var deviceToken: String
        get() = prefs.getString("device_token", "") ?: ""
        set(value) = prefs.edit().putString("device_token", value).apply()

    var deviceName: String
        get() = prefs.getString("device_name", "") ?: ""
        set(value) = prefs.edit().putString("device_name", value).apply()

    var deviceUid: String
        get() = prefs.getString("device_uid", "") ?: ""
        set(value) = prefs.edit().putString("device_uid", value).apply()

    val isConfigured: Boolean
        get() = serverUrl.isNotBlank() && deviceToken.isNotBlank()

    var lastDisconnectedAt: Long
        get() = prefs.getLong("last_disconnected_at", 0L)
        set(value) = prefs.edit().putLong("last_disconnected_at", value).apply()

    var lastSuccessfulConnectionAt: Long
        get() = prefs.getLong("last_successful_connection_at", 0L)
        set(value) = prefs.edit().putLong("last_successful_connection_at", value).apply()
}
