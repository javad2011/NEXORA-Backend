package com.nexora.app

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONObject

/**
 * Real integration with the Termux app through its supported RUN_COMMAND interface.
 *
 * NEXORA never runs a hidden shell. The owner must install Termux, grant the
 * "Run commands in Termux environment" permission and set allow-external-apps=true.
 * The Termux app then executes the command and returns stdout, stderr and the exit
 * code through the pending intent, which NEXORA sends to the dashboard.
 */
object TermuxBridge {
    const val TERMUX_PACKAGE = "com.termux"
    const val TERMUX_API_PACKAGE = "com.termux.api"
    const val PERMISSION_RUN_COMMAND = "com.termux.permission.RUN_COMMAND"

    private const val ACTION_RUN_COMMAND = "com.termux.RUN_COMMAND"
    private const val SERVICE_CLASS = "com.termux.app.RunCommandService"
    private const val EXTRA_PATH = "com.termux.RUN_COMMAND_PATH"
    private const val EXTRA_ARGUMENTS = "com.termux.RUN_COMMAND_ARGUMENTS"
    private const val EXTRA_WORKDIR = "com.termux.RUN_COMMAND_WORKDIR"
    private const val EXTRA_BACKGROUND = "com.termux.RUN_COMMAND_BACKGROUND"
    private const val EXTRA_SESSION_ACTION = "com.termux.RUN_COMMAND_SESSION_ACTION"
    private const val EXTRA_LABEL = "com.termux.RUN_COMMAND_COMMAND_LABEL"
    private const val EXTRA_RUNNER = "com.termux.RUN_COMMAND_COMMAND_RUNNER"
    private const val EXTRA_PENDING_INTENT = "com.termux.RUN_COMMAND_PENDING_INTENT"

    const val ACTION_RESULT = "com.nexora.app.TERMUX_RESULT"
    const val EXTRA_RUN_ID = "runId"

    fun installed(context: Context): Boolean = packageVersion(context, TERMUX_PACKAGE) != null

    fun apiInstalled(context: Context): Boolean = packageVersion(context, TERMUX_API_PACKAGE) != null

    fun version(context: Context): String? = packageVersion(context, TERMUX_PACKAGE)

    private fun packageVersion(context: Context, packageName: String): String? = try {
        context.packageManager.getPackageInfo(packageName, 0).versionName
    } catch (_: PackageManager.NameNotFoundException) {
        null
    } catch (_: Exception) {
        null
    }

    fun hasRunCommandPermission(context: Context): Boolean {
        val granted = context.checkSelfPermission(PERMISSION_RUN_COMMAND) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            // Some Android versions do not report a normal permission through checkSelfPermission.
            return try {
                context.packageManager.checkPermission(PERMISSION_RUN_COMMAND, context.packageName) == PackageManager.PERMISSION_GRANTED
            } catch (_: Exception) {
                false
            }
        }
        return granted
    }

    fun status(context: Context): JSONObject {
        val isInstalled = installed(context)
        val permission = hasRunCommandPermission(context)
        val api = apiInstalled(context)
        val error = Prefs.termuxError
        return JSONObject()
            .put("installed", isInstalled)
            .put("version", version(context) ?: JSONObject.NULL)
            .put("apiInstalled", api)
            .put("runCommandPermission", permission)
            .put(
                "bridgeReady",
                isInstalled && permission,
            )
            .put("lastError", error)
            .put("checkedAt", System.currentTimeMillis().toString())
            .put(
                "setupHint",
                when {
                    !isInstalled -> "Install Termux from F-Droid, then open NEXORA setup again."
                    !permission -> "Grant the Termux permission: Android Settings > Apps > NEXORA > Permissions > Additional permissions > Run commands in Termux environment."
                    else -> "Set allow-external-apps=true in ~/.termux/termux.properties, then run termux-reload-settings in Termux."
                },
            )
    }

    fun openTermux(context: Context): Boolean {
        val launch = context.packageManager.getLaunchIntentForPackage(TERMUX_PACKAGE)
        if (launch == null) {
            // Termux is not installed: open its F-Droid page so the owner can install it.
            return try {
                context.startActivity(
                    Intent(Intent.ACTION_VIEW, android.net.Uri.parse("https://f-droid.org/packages/com.termux/"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
                true
            } catch (_: Exception) {
                false
            }
        }
        return try {
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(launch)
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Starts one command in Termux. The result comes back to TermuxResultReceiver.
     * Throws with a readable message when Android or Termux refuses the request.
     */
    fun start(context: Context, command: String, runId: String): JSONObject {
        if (!installed(context)) {
            throw IllegalStateException("Termux is not installed on this phone. Install Termux from F-Droid first.")
        }
        if (!hasRunCommandPermission(context)) {
            throw IllegalStateException("The Termux permission is not granted. Android Settings > Apps > NEXORA > Permissions > Additional permissions > Run commands in Termux environment.")
        }
        val resultIntent = Intent(context, TermuxResultReceiver::class.java)
            .setAction(ACTION_RESULT)
            .putExtra(EXTRA_RUN_ID, runId)
        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val pendingIntent = PendingIntent.getBroadcast(context, runId.hashCode(), resultIntent, pendingFlags)

        val intent = Intent(ACTION_RUN_COMMAND).apply {
            setClassName(TERMUX_PACKAGE, SERVICE_CLASS)
            putExtra(EXTRA_PATH, "/data/data/com.termux/files/usr/bin/bash")
            putExtra(EXTRA_ARGUMENTS, arrayOf("-lc", command))
            putExtra(EXTRA_WORKDIR, "/data/data/com.termux/files/home")
            putExtra(EXTRA_BACKGROUND, true)
            putExtra(EXTRA_SESSION_ACTION, "0")
            putExtra(EXTRA_LABEL, "NEXORA")
            putExtra(EXTRA_RUNNER, "app-shell")
            putExtra(EXTRA_PENDING_INTENT, pendingIntent)
        }
        context.startService(intent)
        return JSONObject().put("started", true).put("transport", "termux-run-command")
    }
}
