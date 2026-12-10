package com.nexora.app

import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

class RecoveryWorker(appContext: Context, params: WorkerParameters) : Worker(appContext, params) {
    override fun doWork(): Result {
        Prefs.init(applicationContext)
        if (!Prefs.isConfigured || Prefs.authFailed || !Prefs.serviceEnabled) return Result.success()
        try {
            val intent = Intent(applicationContext, NexoraService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                applicationContext.startForegroundService(intent)
            } else {
                applicationContext.startService(intent)
            }
        } catch (e: Exception) {
            Logger.log("Recovery start failed: ${e.message}")
        }
        return Result.success()
    }
}

object RecoveryScheduler {
    private const val UNIQUE_WORK_NAME = "nexora-recovery"

    fun schedule(context: Context) {
        Prefs.init(context)
        if (!Prefs.serviceEnabled) return
        val constraints = Constraints.Builder().build()
        val request = PeriodicWorkRequestBuilder<RecoveryWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            UNIQUE_WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request,
        )
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(UNIQUE_WORK_NAME)
    }
}