package com.nexora.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Telephony
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.regex.Pattern

object SmsSync {
    private const val MAX_PER_BATCH = 100
    private const val MAX_BACKFILL = 5000

    fun hasPermission(context: Context): Boolean =
        context.checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED

    fun sync(context: Context, mode: String = "incremental"): JSONObject {
        if (!Prefs.smsEnabled) {
            throw IllegalStateException("SMS sync is turned off. Turn it on from the NEXORA website or app first.")
        }
        if (!hasPermission(context)) {
            throw IllegalStateException("SMS permission is not granted. Open NEXORA setup and grant SMS permission.")
        }
        return if (mode == "full") syncFull(context) else syncIncremental(context)
    }

    private fun syncIncremental(context: Context): JSONObject {
        val since = Prefs.lastSmsTimestamp
        val (messages, foundNewest, otpFiltered) = readSince(context, since, MAX_PER_BATCH)
        if (messages.length() == 0) {
            ApiClient.reportSmsProgress(Prefs.serverUrl, Prefs.deviceToken, "complete", 0, 0, otpFiltered, null, true)
            return JSONObject()
                .put("synced", 0)
                .put("message", "No new messages")
                .put("since", since)
                .put("otpFiltered", otpFiltered)
        }
        val newest = maxOf(foundNewest, since)
        val sent = ApiClient.reportSms(Prefs.serverUrl, Prefs.deviceToken, messages, "incremental", true, messages.length())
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
            .put("otpFiltered", otpFiltered)
    }

    private fun syncFull(context: Context): JSONObject {
        // Total message count for progress reporting.
        val total = try {
            context.contentResolver.query(
                Telephony.Sms.Inbox.CONTENT_URI,
                arrayOf(Telephony.Sms._ID),
                null, null, null,
            )?.use { it.count } ?: 0
        } catch (_: Exception) {
            0
        }
        val cappedTotal = total.coerceAtMost(MAX_BACKFILL)
        ApiClient.reportSmsProgress(Prefs.serverUrl, Prefs.deviceToken, "running", cappedTotal, 0, 0, null, false)

        var processed = 0
        var otpFilteredTotal = 0
        var storedTotal = 0
        var cursorDate = Long.MAX_VALUE
        val seenIds = mutableSetOf<String>()

        while (processed < cappedTotal && processed < MAX_BACKFILL) {
            val (messages, nextCursor, otpFiltered, batchCount) = readBatch(context, cursorDate, MAX_PER_BATCH)
            if (batchCount == 0) break
            processed += batchCount
            otpFilteredTotal += otpFiltered
            if (messages.length() > 0) {
                val sent = ApiClient.reportSms(Prefs.serverUrl, Prefs.deviceToken, messages, "full", processed >= cappedTotal, cappedTotal)
                if (sent) {
                    storedTotal += messages.length()
                } else {
                    Outbox.queueSms(messages)
                }
            }
            ApiClient.reportSmsProgress(Prefs.serverUrl, Prefs.deviceToken, if (processed >= cappedTotal) "complete" else "running", cappedTotal, processed, otpFilteredTotal, null, processed >= cappedTotal)
            cursorDate = nextCursor
            if (cursorDate == Long.MIN_VALUE) break
        }

        if (processed > 0) {
            Prefs.lastSmsTimestamp = System.currentTimeMillis()
        }
        Logger.log("SMS full sync done: $processed messages, $otpFilteredTotal codes skipped")
        return JSONObject()
            .put("synced", processed)
            .put("total", cappedTotal)
            .put("otpFiltered", otpFilteredTotal)
            .put("stored", storedTotal)
    }

    private fun readSince(context: Context, since: Long, limit: Int): Triple<JSONArray, Long, Int> {
        val result = JSONArray()
        var newest = since
        var otpFiltered = 0
        val cursor = try {
            context.contentResolver.query(
                Telephony.Sms.Inbox.CONTENT_URI,
                arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
                "${Telephony.Sms.DATE} > ?",
                arrayOf(since.toString()),
                "${Telephony.Sms.DATE} ASC LIMIT $limit",
            )
        } catch (e: Exception) {
            Logger.log("SMS read failed: ${e.message}")
            null
        } ?: return Triple(result, newest, otpFiltered)

        cursor.use {
            val idIndex = it.getColumnIndex(Telephony.Sms._ID)
            val addressIndex = it.getColumnIndex(Telephony.Sms.ADDRESS)
            val bodyIndex = it.getColumnIndex(Telephony.Sms.BODY)
            val dateIndex = it.getColumnIndex(Telephony.Sms.DATE)
            while (it.moveToNext()) {
                val id = if (idIndex >= 0) it.getLong(idIndex) else 0L
                val date = if (dateIndex >= 0) it.getLong(dateIndex) else System.currentTimeMillis()
                val sender = if (addressIndex >= 0) it.getString(addressIndex) ?: "" else ""
                val body = if (bodyIndex >= 0) it.getString(bodyIndex) ?: "" else ""
                if (isOtp(sender, body)) {
                    otpFiltered += 1
                    if (date > newest) newest = date
                    continue
                }
                result.put(
                    JSONObject()
                        .put("id", "sms-$id-$date")
                        .put("sender", sender)
                        .put("body", body)
                        .put("receivedAt", formatUtc(date))
                        .put("direction", "inbox"),
                )
                if (date > newest) newest = date
            }
        }
        return Triple(result, newest, otpFiltered)
    }

    private fun readBatch(context: Context, beforeDate: Long, limit: Int): Quadruple<JSONArray, Long, Int, Int> {
        val result = JSONArray()
        var nextCursor = Long.MIN_VALUE
        var otpFiltered = 0
        var count = 0
        val cursor = try {
            context.contentResolver.query(
                Telephony.Sms.Inbox.CONTENT_URI,
                arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
                "${Telephony.Sms.DATE} < ?",
                arrayOf(beforeDate.toString()),
                "${Telephony.Sms.DATE} DESC LIMIT $limit",
            )
        } catch (e: Exception) {
            Logger.log("SMS read failed: ${e.message}")
            null
        } ?: return Quadruple(result, nextCursor, otpFiltered, count)

        cursor.use {
            val idIndex = it.getColumnIndex(Telephony.Sms._ID)
            val addressIndex = it.getColumnIndex(Telephony.Sms.ADDRESS)
            val bodyIndex = it.getColumnIndex(Telephony.Sms.BODY)
            val dateIndex = it.getColumnIndex(Telephony.Sms.DATE)
            while (it.moveToNext()) {
                count += 1
                val id = if (idIndex >= 0) it.getLong(idIndex) else 0L
                val date = if (dateIndex >= 0) it.getLong(dateIndex) else System.currentTimeMillis()
                val sender = if (addressIndex >= 0) it.getString(addressIndex) ?: "" else ""
                val body = if (bodyIndex >= 0) it.getString(bodyIndex) ?: "" else ""
                if (isOtp(sender, body)) {
                    otpFiltered += 1
                    if (date < nextCursor || nextCursor == Long.MIN_VALUE) nextCursor = date
                    continue
                }
                result.put(
                    JSONObject()
                        .put("id", "sms-$id-$date")
                        .put("sender", sender)
                        .put("body", body)
                        .put("receivedAt", formatUtc(date))
                        .put("direction", "inbox"),
                )
                if (date < nextCursor || nextCursor == Long.MIN_VALUE) nextCursor = date
            }
        }
        // Advance cursor past the oldest message in this batch.
        if (count > 0) nextCursor = nextCursor - 1
        return Quadruple(result, nextCursor, otpFiltered, count)
    }

    private fun isOtp(sender: String, body: String): Boolean {
        val text = body.trim()
        if (text.isEmpty()) return false
        if (Regex("^\\d{4,8}$").matches(text)) return true
        val keyword = Regex("(otp|one[- ]?time|verification code|verify code|login code|sign[- ]?in code|security code|authentication code|access code|do not share|never share|2fa|two[- ]?factor)", RegexOption.IGNORE_CASE)
        val code = Regex("(?<!\\d)(\\d{4,8})(?!\\d)")
        if (keyword.containsMatchIn(text) && code.containsMatchIn(text)) return true
        val otpSender = Regex("(otp|verify|verification|2fa|auth|secure|security|bank|alerts?|code|one[- ]?time)", RegexOption.IGNORE_CASE)
        if (otpSender.containsMatchIn(sender) && text.length <= 160 && code.containsMatchIn(text)) return true
        return false
    }

    private fun formatUtc(date: Long): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(java.util.Date(date))

    private data class Quadruple<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)
}
