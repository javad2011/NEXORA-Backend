package com.nexora.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Receives the real execution result that the Termux app sends back for a
 * RUN_COMMAND request: stdout, stderr, exit code and any Termux error message.
 */
class TermuxResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != TermuxBridge.ACTION_RESULT) return
        Prefs.init(context)
        val runId = intent.getStringExtra(TermuxBridge.EXTRA_RUN_ID) ?: return
        val pending = goAsync()
        val appContext = context.applicationContext
        Thread {
            try {
                val bundle = intent.getBundleExtra("result")
                val stdout = bundle?.getString("stdout") ?: ""
                val stderr = bundle?.getString("stderr") ?: ""
                val exitCode = if (bundle != null && bundle.containsKey("exitCode")) bundle.getInt("exitCode") else null
                val errmsg = bundle?.getString("errmsg") ?: ""
                val failed = bundle == null || errmsg.isNotBlank()
                val message = when {
                    bundle == null -> "Termux did not return a result. Set allow-external-apps=true in ~/.termux/termux.properties and run termux-reload-settings, then try again."
                    else -> errmsg
                }
                if (failed) {
                    Prefs.termuxError = message
                    Logger.log("Termux error: $message")
                } else {
                    Prefs.termuxError = ""
                    Logger.log("Termux finished with exit code ${exitCode ?: 0}")
                }
                val sent = ApiClient.reportTerminalResult(
                    Prefs.serverUrl,
                    Prefs.deviceToken,
                    runId,
                    if (failed) "failed" else "completed",
                    exitCode,
                    stdout,
                    stderr,
                    if (failed) message.take(1000) else null,
                )
                if (!sent) {
                    Outbox.queueTerminalResult(
                        runId,
                        if (failed) "failed" else "completed",
                        exitCode,
                        stdout,
                        stderr,
                        if (failed) message.take(1000) else null,
                    )
                    Logger.log("Termux result queued for delivery")
                }
                AppStatus.lastError = if (failed) message else ""
            } catch (e: Exception) {
                Logger.log("Termux result handling failed: ${e.message}")
            } finally {
                pending.finish()
            }
        }.start()
    }
}
