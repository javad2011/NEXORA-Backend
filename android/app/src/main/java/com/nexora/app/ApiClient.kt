package com.nexora.app

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

object ApiClient {
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 20_000

    data class PairResult(val deviceId: String, val deviceToken: String)
    data class HeartbeatResult(
        val ok: Boolean,
        val statusCode: Int,
        val pendingCommands: JSONArray,
        val body: String = "",
    )
    data class HttpResult(val ok: Boolean, val statusCode: Int, val body: String)

    fun pair(serverUrl: String, pairingCode: String, deviceUid: String, name: String): PairResult {
        val body = JSONObject()
            .put("pairingCode", pairingCode)
            .put("deviceUid", deviceUid)
            .put("name", name)
            .put("platform", "android")
            .put("manufacturer", DeviceInfo.manufacturer())
            .put("model", DeviceInfo.model())
            .put("osVersion", DeviceInfo.androidVersion())
        val result = post(serverUrl, "/api/v1/devices/pair", null, body)
        if (!result.ok) throw RuntimeException("Pair failed (${result.statusCode}): ${result.body}")
        val json = JSONObject(result.body)
        return PairResult(json.getJSONObject("device").getString("id"), json.getString("deviceToken"))
    }

    fun heartbeat(serverUrl: String, token: String, payload: JSONObject): HeartbeatResult {
        val result = post(serverUrl, "/api/v1/devices/heartbeat", token, payload)
        if (!result.ok) return HeartbeatResult(false, result.statusCode, JSONArray(), result.body)
        val json = JSONObject(result.body)
        return HeartbeatResult(true, result.statusCode, json.optJSONArray("pendingCommands") ?: JSONArray(), result.body)
    }

    fun reportCommandResult(
        serverUrl: String,
        token: String,
        commandId: String,
        status: String,
        result: JSONObject?,
        errorMessage: String?,
    ): Boolean {
        val body = JSONObject().put("status", status)
        if (result != null) body.put("result", result)
        if (errorMessage != null) body.put("errorMessage", errorMessage.take(2000))
        val response = post(serverUrl, "/api/v1/devices/commands/$commandId/result", token, body)
        if (!response.ok) Logger.log("Command result rejected (HTTP ${response.statusCode}): ${response.body.take(300)}")
        return response.ok
    }

    fun reportTerminalResult(
        serverUrl: String,
        token: String,
        runId: String,
        status: String,
        exitCode: Int?,
        stdout: String?,
        stderr: String?,
        errorMessage: String?,
    ): Boolean {
        val body = JSONObject().put("status", status)
        if (exitCode != null) body.put("exitCode", exitCode)
        if (stdout != null) body.put("stdout", stdout.take(20_000))
        if (stderr != null) body.put("stderr", stderr.take(20_000))
        if (errorMessage != null) body.put("errorMessage", errorMessage.take(1000))
        val response = post(serverUrl, "/api/v1/devices/terminal/$runId/result", token, body)
        return response.ok
    }

    fun reportSms(serverUrl: String, token: String, messages: JSONArray, mode: String = "incremental", complete: Boolean = false, total: Int = 0): Boolean {
        if (messages.length() == 0 && !complete) return true
        val body = JSONObject().put("messages", messages).put("mode", mode).put("complete", complete)
        if (total > 0) body.put("total", total)
        val response = post(serverUrl, "/api/v1/devices/sms", token, body)
        return response.ok
    }

    fun reportSmsProgress(serverUrl: String, token: String, status: String, total: Int, synced: Int, otpFiltered: Int, error: String?, complete: Boolean): Boolean {
        val body = JSONObject().put("status", status).put("total", total).put("syncedCount", synced).put("otpFiltered", otpFiltered).put("complete", complete)
        if (error != null) body.put("error", error)
        val response = post(serverUrl, "/api/v1/devices/sms/progress", token, body)
        return response.ok
    }

    fun reportTerminalProgress(serverUrl: String, token: String, runId: String, bytesDownloaded: Long, bytesTotal: Long, percent: Int, status: String): Boolean {
        val body = JSONObject().put("bytesDownloaded", bytesDownloaded).put("percent", percent).put("status", status)
        if (bytesTotal > 0) body.put("bytesTotal", bytesTotal)
        val response = post(serverUrl, "/api/v1/devices/terminal/$runId/progress", token, body)
        return response.ok
    }

    fun post(serverUrl: String, path: String, token: String?, body: JSONObject): HttpResult {
        var conn: HttpURLConnection? = null
        try {
            val url = URL(serverUrl.trimEnd('/') + path)
            conn = url.openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.connectTimeout = CONNECT_TIMEOUT_MS
            conn.readTimeout = READ_TIMEOUT_MS
            conn.setRequestProperty("Content-Type", "application/json")
            if (token != null) conn.setRequestProperty("x-device-token", token)
            conn.doOutput = true
            val bytes = body.toString().toByteArray()
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.outputStream.use { it.write(bytes) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = if (stream == null) "" else BufferedReader(InputStreamReader(stream)).use { it.readText() }
            return HttpResult(code in 200..299, code, text)
        } finally {
            conn?.disconnect()
        }
    }
}
