package cloud.veritasvpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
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
 *
 * Uses a plain [Dialog] with one vertical, full-width button column instead of
 * AlertDialog's confirm/dismiss button slots. Those slots lay buttons out in a
 * flow row sized for one line, and stacking the two dismiss actions in a
 * Column there left a large gap under "Disconnect anyway" and pushed
 * "Cancel" past the bottom edge of the dialog on real devices.
 */
@Composable
fun LockdownDisconnectDialog(
    onDisconnectAnyway: () -> Unit,
    onOpenVpnSettings: () -> Unit,
    onCancel: () -> Unit,
) {
    Dialog(
        onDismissRequest = onCancel,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Surface(
                modifier = Modifier
                    .widthIn(max = 400.dp)
                    .fillMaxWidth(),
                shape = RoundedCornerShape(28.dp),
                color = CardElevated,
            ) {
                Column(
                    Modifier
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 24.dp, vertical = 24.dp),
                ) {
                    Text(
                        stringResource(R.string.lockdown_disconnect_title),
                        color = Paper,
                        fontSize = 22.sp,
                        lineHeight = 28.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Spacer(Modifier.height(16.dp))
                    Text(
                        stringResource(R.string.lockdown_disconnect_body),
                        color = PaperMuted,
                        fontSize = 14.sp,
                        lineHeight = 20.sp,
                    )
                    Spacer(Modifier.height(20.dp))
                    Column(
                        Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = onDisconnectAnyway,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ErrorRed),
                        ) {
                            Text(
                                stringResource(R.string.lockdown_disconnect_anyway),
                                color = Ink,
                                fontWeight = FontWeight.Bold,
                                textAlign = TextAlign.Center,
                            )
                        }
                        TextButton(
                            onClick = onOpenVpnSettings,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        ) {
                            Text(
                                stringResource(R.string.lockdown_disconnect_open_settings),
                                color = CyanHover,
                                textAlign = TextAlign.Center,
                            )
                        }
                        TextButton(
                            onClick = onCancel,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        ) {
                            Text(
                                stringResource(R.string.lockdown_disconnect_cancel),
                                color = CyanHover,
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                }
            }
        }
    }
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
