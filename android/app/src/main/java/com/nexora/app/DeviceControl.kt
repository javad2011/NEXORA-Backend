package com.nexora.app

import android.Manifest
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.telephony.TelephonyManager
import org.json.JSONArray
import org.json.JSONObject

/**
 * Real device state and controls used by the NEXORA dashboard.
 * Every function reports what Android actually did. When Android blocks an
 * operation the caller gets an error string instead of a fake success.
 */
object DeviceControl {
    private var torchCameraId: String? = null
    private var torchOn: Boolean? = null
    private var torchListenerRegistered = false

    fun permissionsToRequest(): List<String> {
        val list = mutableListOf(
            Manifest.permission.CAMERA,
            Manifest.permission.READ_PHONE_STATE,
            Manifest.permission.READ_SMS,
            Manifest.permission.RECEIVE_SMS,
        )
        if (Build.VERSION.SDK_INT >= 31) {
            list.add(Manifest.permission.BLUETOOTH_CONNECT)
        }
        if (Build.VERSION.SDK_INT >= 33) {
            list.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        return list
    }

    fun permissionSnapshot(context: Context): JSONObject {
        val result = JSONObject()
        val names = permissionsToRequest() + listOf(
            "com.termux.permission.RUN_COMMAND",
            Manifest.permission.ACCESS_FINE_LOCATION,
        )
        val missing = JSONArray()
        for (name in names) {
            val granted = context.checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED
            result.put(name.substringAfterLast('.'), granted)
            if (!granted) missing.put(name)
        }
        result.put("missing", missing)
        return result
    }

    fun hasPermission(context: Context, permission: String): Boolean =
        context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    // ---- Battery ---------------------------------------------------------------

    fun battery(context: Context): JSONObject {
        val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        val percent = if (level >= 0 && scale > 0) level * 100 / scale else 0
        val status = intent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val plugged = intent?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0
        val temperature = (intent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0) / 10.0
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
        val powerSource = when {
            plugged and BatteryManager.BATTERY_PLUGGED_USB != 0 -> "usb"
            plugged and BatteryManager.BATTERY_PLUGGED_AC != 0 -> "ac"
            plugged and BatteryManager.BATTERY_PLUGGED_WIRELESS != 0 -> "wireless"
            else -> "none"
        }
        return JSONObject()
            .put("level", percent)
            .put("charging", charging)
            .put("powerSource", powerSource)
            .put("status", if (charging) "charging" else "discharging")
            .put("temperatureC", temperature)
    }

    // ---- Flashlight ------------------------------------------------------------

    fun flashlightSupported(context: Context): Boolean = torchCameraId(context) != null

    private fun torchCameraId(context: Context): String? {
        torchCameraId?.let { return it }
        return try {
            val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            var fallback: String? = null
            for (id in manager.cameraIdList) {
                val characteristics = manager.getCameraCharacteristics(id)
                if (characteristics.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true) {
                    if (characteristics.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK) {
                        torchCameraId = id
                        return id
                    }
                    if (fallback == null) fallback = id
                }
            }
            fallback?.let { torchCameraId = it }
            fallback
        } catch (e: Exception) {
            Logger.log("Flashlight check failed: ${e.message}")
            null
        }
    }

    fun ensureTorchListener(context: Context) {
        try {
            val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            registerTorchListener(context, manager)
        } catch (_: Exception) {
        }
    }

    fun setFlashlight(context: Context, on: Boolean): JSONObject {
        if (!hasPermission(context, Manifest.permission.CAMERA)) {
            throw IllegalStateException("Camera permission is not granted. Open NEXORA, tap Grant missing permissions, then try again.")
        }
        val id = torchCameraId(context) ?: throw IllegalStateException("This phone reports no camera flash.")
        val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
        manager.setTorchMode(id, on)
        registerTorchListener(context, manager)
        torchOn = on
        return JSONObject().put("on", on).put("cameraId", id)
    }

    private fun registerTorchListener(context: Context, manager: CameraManager) {
        if (torchListenerRegistered) return
        torchListenerRegistered = true
        try {
            manager.registerTorchCallback(
                object : CameraManager.TorchCallback() {
                    override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
                        torchOn = enabled
                        AppStatus.lastError = ""
                    }

                    override fun onTorchModeUnavailable(cameraId: String) {
                        torchOn = null
                    }
                },
                Handler(Looper.getMainLooper()),
            )
        } catch (e: Exception) {
            Logger.log("Torch listener failed: ${e.message}")
        }
    }

    fun flashlightState(): Boolean? = torchOn

    // ---- Radios ----------------------------------------------------------------

    fun bluetoothEnabled(context: Context): Boolean? = try {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        manager?.adapter?.isEnabled
    } catch (e: SecurityException) {
        Logger.log("Bluetooth state blocked: ${e.message}")
        null
    }

    fun wifiEnabled(context: Context): Boolean? = try {
        val manager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        manager.isWifiEnabled
    } catch (e: Exception) {
        Logger.log("Wi-Fi state blocked: ${e.message}")
        null
    }

    fun wifiSignalDbm(context: Context): Int? = try {
        val manager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val info = manager.connectionInfo
        if (info == null || info.networkId == -1) null else info.rssi
    } catch (e: Exception) {
        null
    }

    fun mobileDataEnabled(context: Context): Boolean? = try {
        if (!hasPermission(context, Manifest.permission.READ_PHONE_STATE)) {
            null
        } else {
            val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
            @Suppress("DEPRECATION")
            tm.isDataEnabled
        }
    } catch (e: Exception) {
        Logger.log("Mobile data state blocked: ${e.message}")
        null
    }

    /**
     * Tethering state is privileged on current Android versions. A null result means
     * Android did not allow the app to read it; the dashboard shows "unknown" and
     * offers the system settings screen instead of guessing.
     */
    fun hotspotEnabled(context: Context): Boolean? = try {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val method = cm.javaClass.getMethod("isTetheringOn")
        method.invoke(cm) as? Boolean
    } catch (e: Exception) {
        null
    }

    fun internetAvailable(context: Context): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    fun networkTypeLabel(context: Context): String {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = cm.activeNetwork ?: return "none"
        val caps = cm.getNetworkCapabilities(network) ?: return "none"
        return when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> if (hotspotEnabled(context) == true) "hotspot" else "wifi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
            else -> "unknown"
        }
    }

    fun cellularSignalDbm(context: Context): Int? = try {
        if (!hasPermission(context, Manifest.permission.READ_PHONE_STATE)) {
            null
        } else {
            val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
            var value: Int? = null
            for (info in tm.allCellInfo ?: emptyList()) {
                val dbm = when (info) {
                    is android.telephony.CellInfoGsm -> info.cellSignalStrength.dbm
                    is android.telephony.CellInfoWcdma -> info.cellSignalStrength.dbm
                    is android.telephony.CellInfoLte -> info.cellSignalStrength.dbm
                    is android.telephony.CellInfoNr -> if (Build.VERSION.SDK_INT >= 29) info.cellSignalStrength.dbm else null
                    else -> null
                }
                if (dbm != null) {
                    value = dbm
                    break
                }
            }
            value
        }
    } catch (e: Exception) {
        null
    }

    fun qualityLabel(dbm: Int?): String = when {
        dbm == null -> "unknown"
        dbm >= -60 -> "excellent"
        dbm >= -70 -> "good"
        dbm >= -85 -> "fair"
        else -> "weak"
    }

    fun networkSnapshot(context: Context): JSONObject {
        val wifiDbm = wifiSignalDbm(context)
        val cellDbm = cellularSignalDbm(context)
        val hotspot = hotspotEnabled(context)
        return JSONObject()
            .put("wifiEnabled", wifiEnabled(context) ?: JSONObject.NULL)
            .put("mobileDataEnabled", mobileDataEnabled(context) ?: JSONObject.NULL)
            .put("hotspotEnabled", hotspot ?: JSONObject.NULL)
            .put("bluetoothEnabled", bluetoothEnabled(context) ?: JSONObject.NULL)
            .put("internetAvailable", internetAvailable(context))
            .put("networkType", networkTypeLabel(context))
            .put("wifiSignalDbm", wifiDbm ?: JSONObject.NULL)
            .put("cellularSignalDbm", cellDbm ?: JSONObject.NULL)
            .put("quality", qualityLabel(cellDbm ?: wifiDbm))
            .put("note", if (hotspot == null) "Android does not let apps read hotspot state on this version. Open the hotspot settings screen instead." else "")
    }

    /** Opens the Android settings screen that the user must confirm the change in. */
    fun openPanel(context: Context, panel: String): Boolean {
        val intent = when (panel) {
            "wifi" -> Intent(Settings.ACTION_WIFI_SETTINGS)
            "internet" -> if (Build.VERSION.SDK_INT >= 29) Intent(Settings.Panel.ACTION_INTERNET_CONNECTIVITY) else Intent(Settings.ACTION_WIFI_SETTINGS)
            "hotspot" -> Intent("android.settings.TETHER_SETTINGS").apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            "bluetooth" -> Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
            "location" -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            "app" -> Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", context.packageName, null),
            )
            else -> return false
        }
        return try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            true
        } catch (e: Exception) {
            Logger.log("Could not open settings: ${e.message}")
            false
        }
    }

    // ---- Apps ------------------------------------------------------------------

    fun installedApps(context: Context): JSONArray {
        val manager = context.packageManager
        val apps = JSONArray()
        try {
            val packages = manager.getInstalledPackages(0)
            val entries = mutableListOf<JSONObject>()
            for (info in packages) {
                if (info.packageName == context.packageName) continue
                val label = try {
                    manager.getApplicationLabel(info.applicationInfo ?: continue).toString()
                } catch (_: Exception) {
                    info.packageName
                }
                val system = (info.applicationInfo?.flags ?: 0) and android.content.pm.ApplicationInfo.FLAG_SYSTEM != 0
                entries.add(
                    JSONObject()
                        .put("packageName", info.packageName)
                        .put("label", label.take(120))
                        .put("system", system),
                )
            }
            entries.sortBy { it.optString("label").lowercase() }
            for (entry in entries.take(300)) apps.put(entry)
        } catch (e: Exception) {
            Logger.log("App list blocked: ${e.message}")
        }
        return apps
    }
}
