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

    data class HeartbeatResult(val ok: Boolean, val statusCode: Int, val pingMs: Long, val pendingCommands: org.json.JSONArray)

    fun heartbeat(serverUrl: String, token: String, battery: Int, charging: Boolean, network: Boolean, networkType: String, pingMs: Long, reconnectionAttempts: Int, simInfo: org.json.JSONObject): HeartbeatResult {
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
            .put("networkType", networkType)
            .put("pingMs", pingMs)
            .put("reconnectionAttempts", reconnectionAttempts)
            .put("manufacturer", DeviceInfo.manufacturer())
            .put("model", DeviceInfo.model())
            .put("osVersion", DeviceInfo.androidVersion())
            .put("simInfo", simInfo)
            .toString()
        conn.outputStream.use { it.write(body.toByteArray()) }
        val code = conn.responseCode
        val text = read(conn)
        conn.disconnect()
        if (code !in 200..299) return HeartbeatResult(false, code, pingMs, org.json.JSONArray())
        val json = JSONObject(text)
        val cmds = json.optJSONArray("pendingCommands") ?: org.json.JSONArray()
        return HeartbeatResult(true, code, pingMs, cmds)
    }

    fun reportCommandResult(serverUrl: String, token: String, commandId: String, status: String, result: org.json.JSONObject?, errorMessage: String?): Boolean {
        val url = URL("$serverUrl/api/v1/devices/commands/$commandId/result")
        val conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.setRequestProperty("Content-Type", "application/json")
        conn.setRequestProperty("x-device-token", token)
        conn.doOutput = true
        val body = JSONObject()
            .put("status", status)
            .apply { if (result != null) put("result", result) }
            .apply { if (errorMessage != null) put("errorMessage", errorMessage) }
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
