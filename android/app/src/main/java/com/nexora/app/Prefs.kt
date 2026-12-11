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

    /** The server rejected the device token. Re-pairing is required; recovery stops retrying. */
    var authFailed: Boolean
        get() = prefs.getBoolean("auth_failed", false)
        set(value) = prefs.edit().putBoolean("auth_failed", value).apply()

    /**
     * Owner-controlled background service switch. STOP on the phone or on the
     * website turns it off, and START turns it on again. Boot and recovery
     * restarts respect this switch.
     */
    var serviceEnabled: Boolean
        get() = prefs.getBoolean("service_enabled", true)
        set(value) = prefs.edit().putBoolean("service_enabled", value).apply()

    /** Owner-controlled SMS sync switch. Off by default. */
    var smsEnabled: Boolean
        get() = prefs.getBoolean("sms_enabled", false)
        set(value) = prefs.edit().putBoolean("sms_enabled", value).apply()

    /** Newest SMS timestamp already sent, so each sync only sends new messages. */
    var lastSmsTimestamp: Long
        get() = prefs.getLong("last_sms_timestamp", 0L)
        set(value) = prefs.edit().putLong("last_sms_timestamp", value).apply()

    /** A permission dialog was requested by the website; MainActivity shows it on next resume. */
    var pendingPermission: String
        get() = prefs.getString("pending_permission", "") ?: ""
        set(value) = prefs.edit().putString("pending_permission", value).apply()

    /** Command results that could not be sent while offline. */
    var outbox: String
        get() = prefs.getString("outbox", "[]") ?: "[]"
        set(value) = prefs.edit().putString("outbox", value).apply()

    /** Last Termux bridge error reported by the Termux service, so setup problems are visible. */
    var termuxError: String
        get() = prefs.getString("termux_error", "") ?: ""
        set(value) = prefs.edit().putString("termux_error", value).apply()

    /** The device's role as assigned by the owner: primary_host or managed_device. */
    var deviceRole: String
        get() = prefs.getString("device_role", "managed_device") ?: "managed_device"
        set(value) = prefs.edit().putString("device_role", value).apply()
}
