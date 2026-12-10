package com.nexora.app

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build

object DeviceInfo {
    fun manufacturer(): String = Build.MANUFACTURER
    fun model(): String = Build.MODEL
    fun androidVersion(): String = Build.VERSION.RELEASE

    fun batteryLevel(context: Context): Int {
        val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        if (level < 0 || scale <= 0) return 0
        return (level * 100 / scale)
    }

    fun isCharging(context: Context): Boolean {
        val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val status = intent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        return status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
    }

    fun networkAvailable(context: Context): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    fun networkType(context: Context): String {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = cm.activeNetwork ?: return "none"
        val caps = cm.getNetworkCapabilities(network) ?: return "none"
        return when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> {
                // Detect hotspot: if this device is sharing, treat as hotspot; otherwise wifi.
                if (isHotspotActive(context)) "hotspot" else "wifi"
            }
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            else -> "unknown"
        }
    }

    fun isHotspotActive(context: Context): Boolean {
        // Best-effort: check if wifi tethering is on via reflection (may not be available).
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val method = cm.javaClass.getMethod("isTetheringOn")
            method.invoke(cm) as? Boolean ?: false
        } catch (_: Exception) {
            false
        }
    }

    fun simInfo(context: Context): org.json.JSONObject {
        val result = org.json.JSONObject()
        val slots = org.json.JSONArray()
        // Attempt to read SIM info if permission granted.
        val hasPermission = context.checkSelfPermission(android.Manifest.permission.READ_PHONE_STATE) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (!hasPermission) {
            result.put("permission", "not_granted")
            result.put("slots", slots)
            return result
        }
        try {
            val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as android.telephony.TelephonyManager
            // Slot 0
            slots.put(simSlotObject(context, 0, tm))
            // Slot 1 (subscription manager)
            slots.put(simSlotObject(context, 1, null))
        } catch (_: Exception) {
        }
        result.put("permission", "granted")
        result.put("slots", slots)
        return result
    }

    private fun simSlotObject(context: Context, slotIndex: Int, tm: android.telephony.TelephonyManager?): org.json.JSONObject {
        val o = org.json.JSONObject()
        o.put("slot", slotIndex + 1)
        var available = false
        var carrier = ""
        var registered = false
        var signal: Any = org.json.JSONObject.NULL
        try {
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.LOLLIPOP_MR1) {
                val sm = context.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE) as android.telephony.SubscriptionManager
                val subs = sm.activeSubscriptionInfoList
                val sub = subs?.getOrNull(slotIndex)
                if (sub != null) {
                    available = true
                    carrier = sub.carrierName?.toString() ?: ""
                    // registration status via telephony manager for slot
                    val tmm = if (slotIndex == 0) tm else null
                    registered = tmm?.simState == android.telephony.TelephonyManager.SIM_STATE_READY
                }
            }
        } catch (_: Exception) {
        }
        o.put("available", available)
        o.put("carrier", carrier)
        o.put("registered", registered)
        o.put("signal", signal)
        return o
    }
}
