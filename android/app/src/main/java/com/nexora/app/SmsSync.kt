package com.nexora.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Telephony
import org.json.JSONArray
import org.json.JSONObject

/**
 * SMS sync. It runs only when the owner turned it on in the NEXORA website or app
 * and granted the SMS permission. Messages are read from the phone inbox, sent over
 * HTTPS and stored encrypted on the server. Nothing is collected silently.
 */
object SmsSync {
    private const val MAX_PER_SYNC = 100

    fun hasPermission(context: Context): Boolean =
        context.checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED

    fun sync(context: Context): JSONObject {
        if (!Prefs.smsEnabled) {
            throw IllegalStateException("SMS sync is turned off. Turn it on from the NEXORA website or app first.")
        }
        if (!hasPermission(context)) {
            throw IllegalStateException("SMS permission is not granted. Open NEXORA setup and grant SMS permission.")
        }
        val since = Prefs.lastSmsTimestamp
        val (messages, foundNewest) = readSince(context, since)
        if (messages.length() == 0) {
            return JSONObject()
                .put("synced", 0)
                .put("message", "No new messages")
                .put("since", since)
        }
        val newest = maxOf(foundNewest, since)
        val sent = ApiClient.reportSms(Prefs.serverUrl, Prefs.deviceToken, messages)
        if (!sent) {
            Outbox.queueSms(messages)
            throw IllegalStateException("The server is not reachable. ${messages.length()} message(s) queued and will be sent after reconnection.")
        }
        Prefs.lastSmsTimestamp = newest
        Logger.log("SMS synced: ${messages.length()}")
        return JSONObject()
            .put("synced", messages.length())
            .put("since", since)
            .put("newest", newest)
    }

    private fun readSince(context: Context, since: Long): Pair<JSONArray, Long> {
        val result = JSONArray()
        var newest = since
        val projection = arrayOf(
            Telephony.Sms._ID,
            Telephony.Sms.ADDRESS,
            Telephony.Sms.BODY,
            Telephony.Sms.DATE,
        )
        val cursor = try {
            context.contentResolver.query(
                Telephony.Sms.Inbox.CONTENT_URI,
                projection,
                "${Telephony.Sms.DATE} > ?",
                arrayOf(since.toString()),
                "${Telephony.Sms.DATE} ASC",
            )
        } catch (e: Exception) {
            Logger.log("SMS read failed: ${e.message}")
            null
        } ?: return Pair(result, newest)

        cursor.use {
            val idIndex = it.getColumnIndex(Telephony.Sms._ID)
            val addressIndex = it.getColumnIndex(Telephony.Sms.ADDRESS)
            val bodyIndex = it.getColumnIndex(Telephony.Sms.BODY)
            val dateIndex = it.getColumnIndex(Telephony.Sms.DATE)
            var count = 0
            while (it.moveToNext() && count < MAX_PER_SYNC) {
                val id = if (idIndex >= 0) it.getLong(idIndex) else count.toLong()
                val date = if (dateIndex >= 0) it.getLong(dateIndex) else System.currentTimeMillis()
                result.put(
                    JSONObject()
                        .put("id", "sms-$id-$date")
                        .put("sender", if (addressIndex >= 0) it.getString(addressIndex) ?: "" else "")
                        .put("body", if (bodyIndex >= 0) it.getString(bodyIndex) ?: "" else "")
                        .put("receivedAt", java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
                            .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
                            .format(java.util.Date(date)))
                        .put("direction", "inbox"),
                )
                if (date > newest) newest = date
                count += 1
            }
        }
        return Pair(result, newest)
    }
}
