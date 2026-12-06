package tn.ensit.posidonia_drone

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.Debug
import android.os.PowerManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import kotlin.math.abs

/** Capteurs pour les mesures embarquées : batterie (courant, tension, température), état thermique, mémoire. */
class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "pg/mesures").setMethodCallHandler { call, result ->
            when (call.method) {
                "batterie" -> result.success(batterie())
                "memoire_pss_kb" -> {
                    val mi = Debug.MemoryInfo()
                    Debug.getMemoryInfo(mi)
                    result.success(mi.totalPss)
                }
                else -> result.notImplemented()
            }
        }
    }

    private fun batterie(): Map<String, Any?> {
        val bm = getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        val i = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        var courantUa = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW).toLong()
        // Certains téléphones donnent des mA au lieu de µA : en dessous de 10 000, on convertit.
        if (courantUa != 0L && abs(courantUa) < 10_000) courantUa *= 1000
        val tensionMv = i?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, 0) ?: 0
        val tempC = (i?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0) / 10.0
        val niveau = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val enCharge = if (Build.VERSION.SDK_INT >= 23) bm.isCharging else false
        val puissanceW = abs(courantUa) / 1e6 * (tensionMv / 1000.0)
        var marge: Double? = null
        var etat: Int? = null
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (Build.VERSION.SDK_INT >= 29) etat = pm.currentThermalStatus
        if (Build.VERSION.SDK_INT >= 30) {
            val h = pm.getThermalHeadroom(10)
            if (!h.isNaN()) marge = h.toDouble()
        }
        return mapOf(
            "courant_ua" to courantUa,
            "tension_mv" to tensionMv,
            "puissance_w" to puissanceW,
            "temperature_c" to tempC,
            "niveau" to niveau,
            "en_charge" to enCharge,
            "marge_thermique" to marge,
            "etat_thermique" to etat,
        )
    }
}
