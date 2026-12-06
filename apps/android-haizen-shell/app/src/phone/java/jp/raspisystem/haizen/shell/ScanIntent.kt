package jp.raspisystem.haizen.shell

import android.content.Context
import android.content.Intent

object ScanIntent {
    fun create(context: Context): Intent? = Intent(context, ScanActivity::class.java)
}
