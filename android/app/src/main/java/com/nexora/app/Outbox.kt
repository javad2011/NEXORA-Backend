package com.nexora.app

import org.json.JSONArray
import org.json.JSONObject

/**
 * Results that could not reach the server while the phone was offline.
 * They are kept on the device and sent after the next successful heartbeat, so the
 * website shows the real result of every command, even one that ran offline.
 */
object Outbox {
    private const val MAX_ITEMS = 100

    private fun read(): JSONArray = try {
        JSONArray(Prefs.outbox)
    } catch (_: Exception) {
        JSONArray()
    }

    private fun write(items: JSONArray) {
        Prefs.outbox = items.toString()
    }

    private fun add(item: JSONObject) {
        val items = read()
        items.put(item)
        while (items.length() > MAX_ITEMS) {
            items.remove(0)
        }
        write(items)
    }

    fun queueCommandResult(commandId: String, status: String, result: JSONObject?, errorMessage: String?) {
        add(
            JSONObject()
                .put("kind", "command")
                .put("commandId", commandId)
                .put("status", status)
                .put("result", result ?: JSONObject.NULL)
                .put("errorMessage", errorMessage ?: JSONObject.NULL),
        )
    }

    fun queueTerminalResult(runId: String, status: String, exitCode: Int?, stdout: String?, stderr: String?, errorMessage: String?) {
        add(
            JSONObject()
                .put("kind", "terminal")
                .put("runId", runId)
                .put("status", status)
                .put("exitCode", exitCode ?: JSONObject.NULL)
                .put("stdout", stdout?.take(20_000) ?: JSONObject.NULL)
                .put("stderr", stderr?.take(20_000) ?: JSONObject.NULL)
                .put("errorMessage", errorMessage ?: JSONObject.NULL),
        )
    }

    fun queueSms(messages: JSONArray) {
        if (messages.length() == 0) return
        add(JSONObject().put("kind", "sms").put("messages", messages))
    }

    /** Sends queued items in order. Stops at the first failure so order is kept. */
    fun flush(serverUrl: String, token: String): Int {
        val items = read()
        if (items.length() == 0) return 0
        val remaining = JSONArray()
        var sent = 0
        var failed = false
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            if (failed) {
                remaining.put(item)
                continue
            }
            val ok = try {
                when (item.optString("kind")) {
                    "command" -> ApiClient.reportCommandResult(
                        serverUrl,
                        token,
                        item.optString("commandId"),
                        item.optString("status"),
                        if (item.isNull("result")) null else item.optJSONObject("result"),
                        if (item.isNull("errorMessage")) null else item.optString("errorMessage"),
                    )
                    "terminal" -> ApiClient.reportTerminalResult(
                        serverUrl,
                        token,
                        item.optString("runId"),
                        item.optString("status"),
                        if (item.isNull("exitCode")) null else item.optInt("exitCode"),
                        if (item.isNull("stdout")) null else item.optString("stdout"),
                        if (item.isNull("stderr")) null else item.optString("stderr"),
                        if (item.isNull("errorMessage")) null else item.optString("errorMessage"),
                    )
                    "sms" -> ApiClient.reportSms(serverUrl, token, item.optJSONArray("messages") ?: JSONArray())
                    else -> true
                }
            } catch (_: Exception) {
                false
            }
            if (ok) {
                sent += 1
            } else {
                failed = true
                remaining.put(item)
            }
        }
        write(remaining)
        if (sent > 0) Logger.log("Queued results delivered: $sent")
        return sent
    }
}
