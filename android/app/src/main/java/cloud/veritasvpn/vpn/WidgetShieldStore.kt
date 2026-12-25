package cloud.veritasvpn.vpn

import android.content.Context

/**
 * Last known weekly ads + trackers count for the home-screen widget.
 * Only the aggregate count is stored, on this device.
 */
object WidgetShieldStore {
    private const val PREFS = "veritas_widget"
    private const val KEY_WEEKLY = "weekly_ads_trackers"

    fun save(context: Context, weekly: Long?) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (weekly == null) prefs.edit().remove(KEY_WEEKLY).apply()
        else prefs.edit().putLong(KEY_WEEKLY, weekly.coerceAtLeast(0)).apply()
    }

    fun read(context: Context): Long? {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return if (prefs.contains(KEY_WEEKLY)) prefs.getLong(KEY_WEEKLY, 0L) else null
    }
}
