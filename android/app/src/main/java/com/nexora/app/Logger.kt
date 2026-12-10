package com.nexora.app

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object Logger {
    private val lines = mutableListOf<String>()
    private const val MAX = 200
    var listener: ((String) -> Unit)? = null

    fun log(message: String) {
        val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        val line = "[$time] $message"
        synchronized(lines) {
            lines.add(line)
            if (lines.size > MAX) lines.removeAt(0)
        }
        listener?.invoke(line)
    }

    fun all(): List<String> = synchronized(lines) { lines.toList() }
}
