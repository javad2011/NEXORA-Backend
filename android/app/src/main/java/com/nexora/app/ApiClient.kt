package com.nexora.app

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

object ApiClient {
    data class PairResult(val deviceId: String, val deviceToken: String)

    fun pair(serverUrl: String, pairingCode: String, deviceUid: String, name: String): PairResult {
        val url = URL("$serverUrl/api/v1/devices/pair")
        val conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.setRequestProperty("Content-Type", "application/json")
        conn.doOutput = true
        val body = JSONObject()
            .put("pairingCode", pairingCode)
            .put("deviceUid", deviceUid)
            .put("name", name)
            .put("platform", "android")
            .put("manufacturer", DeviceInfo.manufacturer())
            .put("model", DeviceInfo.model())
            .put("osVersion", DeviceInfo.androidVersion())
            .toString()
        conn.outputStream.use { it.write(body.toByteArray()) }
        val code = conn.responseCode
        val text = read(conn)
        if (code !in 200..299) throw RuntimeException("Pair failed ($code): $text")
        val json = JSONObject(text)
        val device = json.getJSONObject("device")
        return PairResult(device.getString("id"), json.getString("deviceToken"))
    }

    fun heartbeat(serverUrl: String, token: String, battery: Int, charging: Boolean, network: Boolean, pingMs: Long): Boolean {
        val url = URL("$serverUrl/api/v1/devices/heartbeat")
        val conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.setRequestProperty("Content-Type", "application/json")
        conn.setRequestProperty("x-device-token", token)
        conn.doOutput = true
        val body = JSONObject()
            .put("batteryLevel", battery)
            .put("charging", charging)
            .put("networkAvailable", network)
            .put("pingMs", pingMs)
            .put("manufacturer", DeviceInfo.manufacturer())
            .put("model", DeviceInfo.model())
            .put("osVersion", DeviceInfo.androidVersion())
            .toString()
        conn.outputStream.use { it.write(body.toByteArray()) }
        val code = conn.responseCode
        conn.disconnect()
        return code in 200..299
    }

    private fun read(conn: HttpURLConnection): String {
        val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
        return BufferedReader(InputStreamReader(stream)).use { it.readText() }
    }
}
