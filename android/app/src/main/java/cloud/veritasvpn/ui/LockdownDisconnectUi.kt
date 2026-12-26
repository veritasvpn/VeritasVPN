package cloud.veritasvpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.veritasvpn.R
import cloud.veritasvpn.ui.theme.CardElevated
import cloud.veritasvpn.ui.theme.CyanHover
import cloud.veritasvpn.ui.theme.ErrorRed
import cloud.veritasvpn.ui.theme.Ink
import cloud.veritasvpn.ui.theme.Paper
import cloud.veritasvpn.ui.theme.PaperMuted
import cloud.veritasvpn.ui.theme.WarningOrange

/**
 * Shown before a Dashboard disconnect while Android's "Block connections
 * without VPN" is on. Disconnecting does not turn lockdown off.
 */
@Composable
fun LockdownDisconnectDialog(
    onDisconnectAnyway: () -> Unit,
    onOpenVpnSettings: () -> Unit,
    onCancel: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onCancel,
        title = {
            Text(stringResource(R.string.lockdown_disconnect_title), color = Paper, fontWeight = FontWeight.Bold)
        },
        text = {
            Text(
                stringResource(R.string.lockdown_disconnect_body),
                color = PaperMuted,
                fontSize = 14.sp,
                lineHeight = 20.sp,
            )
        },
        confirmButton = {
            Button(
                onClick = onDisconnectAnyway,
                colors = ButtonDefaults.buttonColors(containerColor = ErrorRed),
            ) {
                Text(stringResource(R.string.lockdown_disconnect_anyway), color = Ink, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            Column(horizontalAlignment = androidx.compose.ui.Alignment.End) {
                TextButton(onClick = onOpenVpnSettings) {
                    Text(stringResource(R.string.lockdown_disconnect_open_settings), color = CyanHover)
                }
                TextButton(onClick = onCancel) {
                    Text(stringResource(R.string.lockdown_disconnect_cancel), color = CyanHover)
                }
            }
        },
        containerColor = CardElevated,
        shape = RoundedCornerShape(28.dp),
    )
}

/**
 * Persistent Dashboard notice while VeritasVPN is disconnected and Always-on
 * lockdown is blocking traffic.
 */
@Composable
fun LockdownPausedCard(
    onOpenVpnSettings: () -> Unit,
    settingsError: String? = null,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .border(1.dp, WarningOrange.copy(alpha = 0.42f), RoundedCornerShape(16.dp))
            .background(WarningOrange.copy(alpha = 0.10f), RoundedCornerShape(16.dp))
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            stringResource(R.string.lockdown_paused_title),
            color = WarningOrange,
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
        )
        Text(
            stringResource(R.string.lockdown_paused_body),
            color = PaperMuted,
            fontSize = 13.sp,
            lineHeight = 18.sp,
        )
        settingsError?.let {
            Text(it, color = WarningOrange, fontSize = 13.sp, lineHeight = 18.sp)
        }
        Spacer(Modifier.height(2.dp))
        Button(
            onClick = onOpenVpnSettings,
            colors = ButtonDefaults.buttonColors(containerColor = CyanHover),
        ) {
            Text(stringResource(R.string.lockdown_paused_open_settings), color = Ink, fontWeight = FontWeight.Bold)
        }
    }
}
