package cloud.veritasvpn.ui

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.veritasvpn.R
import cloud.veritasvpn.ui.theme.CyanHover
import cloud.veritasvpn.ui.theme.Paper
import cloud.veritasvpn.vpn.ShieldCategoryRow
import cloud.veritasvpn.vpn.ShieldGroup

/**
 * Weekly ads + trackers headline and a Share button (zero-cost features plan, item 3).
 * Returns null when neither ads nor trackers blocking is on, so an off category
 * is never shown as protection.
 */
fun weeklyAdsAndTrackersFromRows(rows: List<ShieldCategoryRow>): Long? {
    val counted = rows.filter { it.enabled && (it.group == ShieldGroup.ADS || it.group == ShieldGroup.TRACKERS) }
    if (counted.isEmpty()) return null
    return counted.sumOf { it.week.coerceAtLeast(0) }
}

@Composable
fun ShieldWeeklyHeadline(rows: List<ShieldCategoryRow>) {
    val weekly = weeklyAdsAndTrackersFromRows(rows) ?: return
    val context = LocalContext.current
    val headline = if (weekly == 1L) {
        stringResource(R.string.shield_weekly_blocked_one)
    } else {
        stringResource(R.string.shield_weekly_blocked, weekly)
    }
    val footer = stringResource(R.string.shield_weekly_share_footer)
    val chooserTitle = stringResource(R.string.shield_weekly_share_title)
    Row(
        Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            headline,
            color = Paper,
            fontSize = 14.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = {
            // Plain text only: the weekly count. No account ID or other private details.
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, headline + "\n" + footer)
            }
            runCatching { context.startActivity(Intent.createChooser(send, chooserTitle)) }
        }) {
            Text(stringResource(R.string.shield_weekly_share), color = CyanHover, fontWeight = FontWeight.SemiBold)
        }
    }
}
