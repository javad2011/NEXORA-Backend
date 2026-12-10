package com.nexora.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        Prefs.init(context)
        if (!Prefs.isConfigured || Prefs.authFailed || !Prefs.serviceEnabled) return
        try {
            val serviceIntent = Intent(context, NexoraService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent)
            } else {
                context.startService(serviceIntent)
            }
        } catch (e: Exception) {
            Logger.log("Boot start failed: ${e.message}")
        }
        RecoveryScheduler.schedule(context)
    }
}
