package cloud.veritasvpn.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.veritasvpn.R
import cloud.veritasvpn.ui.theme.*
import cloud.veritasvpn.vpn.ConnectionHistory
import cloud.veritasvpn.vpn.ConnectionHistoryStore
import java.text.DateFormat
import java.util.Date

@Composable
fun ConnectionHistoryScreen(
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    var enabled by remember { mutableStateOf(ConnectionHistoryStore.isEnabled(context)) }
    var entries by remember { mutableStateOf(ConnectionHistoryStore.readEntries(context)) }
    var showDeleteConfirm by remember { mutableStateOf(false) }
    var showDisableAskDelete by remember { mutableStateOf(false) }

    val dateFormatter = remember { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT) }

    if (showDeleteConfirm) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            title = {
                Text(
                    stringResource(R.string.connection_history_delete_confirm_title),
                    color = Paper,
                    fontWeight = FontWeight.Bold,
                )
            },
            text = {
                Text(
                    stringResource(R.string.connection_history_delete_confirm_body),
                    color = PaperMuted,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showDeleteConfirm = false
                        ConnectionHistoryStore.deleteAll(context)
                        entries = emptyList()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = ErrorRed),
                ) {
                    Text(
                        stringResource(R.string.connection_history_delete_action),
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirm = false }) {
                    Text(stringResource(R.string.lockdown_disconnect_cancel), color = CyanHover)
                }
            },
            containerColor = CardElevated,
            shape = RoundedCornerShape(28.dp),
        )
    }

    if (showDisableAskDelete) {
        AlertDialog(
            onDismissRequest = { showDisableAskDelete = false },
            title = {
                Text(
                    stringResource(R.string.connection_history_disable_title),
                    color = Paper,
                    fontWeight = FontWeight.Bold,
                )
            },
            text = {
                Text(
                    stringResource(R.string.connection_history_disable_body),
                    color = PaperMuted,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showDisableAskDelete = false
                        enabled = false
                        ConnectionHistoryStore.setEnabled(context, enabled = false, deleteExisting = true)
                        entries = emptyList()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = ErrorRed),
                ) {
                    Text(
                        stringResource(R.string.connection_history_delete_action),
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                    )
                }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        showDisableAskDelete = false
                        enabled = false
                        ConnectionHistoryStore.setEnabled(context, enabled = false, deleteExisting = false)
                    },
                ) {
                    Text(stringResource(R.string.connection_history_keep_action), color = CyanHover)
                }
            },
            containerColor = CardElevated,
            shape = RoundedCornerShape(28.dp),
        )
    }

    PremiumBackdrop {
    PremiumEnter {
    Column(
        Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 16.dp),
    ) {
        PremiumTopBar(
            eyebrow = stringResource(R.string.connection_history_eyebrow),
            title = stringResource(R.string.connection_history_title),
            onBack = onBack,
        )

        Spacer(Modifier.height(22.dp))

        val border = if (enabled) CyanHover.copy(alpha = 0.55f) else LineStrong.copy(alpha = 0.85f)
        Row(
            Modifier
                .fillMaxWidth()
                .glassSurface(RoundedCornerShape(18.dp), borderColor = border)
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f).padding(end = 10.dp)) {
                Text(
                    stringResource(R.string.connection_history_toggle_title),
                    color = Paper,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 15.sp,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    stringResource(R.string.connection_history_toggle_subtitle),
                    color = PaperMuted,
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                )
            }
            Switch(
                checked = enabled,
                onCheckedChange = { checked ->
                    if (!checked && entries.isNotEmpty()) {
                        showDisableAskDelete = true
                    } else {
                        enabled = checked
                        ConnectionHistoryStore.setEnabled(context, enabled = checked, deleteExisting = false)
                    }
                },
                colors = SwitchDefaults.colors(
                    checkedThumbColor = Color.White,
                    checkedTrackColor = Cyan,
                    uncheckedThumbColor = PaperDim,
                    uncheckedTrackColor = Ink3,
                ),
            )
        }

        if (entries.isNotEmpty()) {
            Spacer(Modifier.height(14.dp))
            OutlinedButton(
                onClick = { showDeleteConfirm = true },
                modifier = Modifier.fillMaxWidth().height(46.dp),
                shape = RoundedCornerShape(13.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = ErrorRed),
                border = BorderStroke(1.dp, ErrorRed.copy(alpha = 0.55f)),
            ) {
                Text(
                    stringResource(R.string.connection_history_delete_action),
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        Spacer(Modifier.height(22.dp))
        Text(
            stringResource(R.string.connection_history_sessions_header),
            style = MaterialTheme.typography.labelSmall,
            color = PaperDim,
        )
        Spacer(Modifier.height(8.dp))

        if (entries.isEmpty()) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .glassSurface(RoundedCornerShape(18.dp))
                    .padding(16.dp),
            ) {
                Text(
                    text = if (enabled) {
                        stringResource(R.string.connection_history_empty_enabled)
                    } else {
                        stringResource(R.string.connection_history_empty_disabled)
                    },
                    color = PaperMuted,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                )
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                entries.forEach { entry ->
                    ConnectionHistoryRow(
                        entry = entry,
                        formattedStart = dateFormatter.format(Date(entry.startMs)),
                    )
                }
            }
        }

        Spacer(Modifier.height(20.dp))
        Text(
            stringResource(R.string.connection_history_footer),
            color = PaperDim,
            fontSize = 12.sp,
            lineHeight = 17.sp,
        )
        Spacer(Modifier.height(28.dp))
    }
    }
    }
}

@Composable
private fun ConnectionHistoryRow(
    entry: ConnectionHistory.Entry,
    formattedStart: String,
) {
    val modeLabel = when (entry.mode) {
        ConnectionHistory.Mode.DIRECT -> stringResource(R.string.connection_history_mode_direct)
        ConnectionHistory.Mode.STEALTH -> stringResource(R.string.connection_history_mode_stealth)
    }
    val reasonLabel = when (entry.endReason) {
        ConnectionHistory.EndReason.USER_DISCONNECTED -> stringResource(R.string.connection_history_reason_user)
        ConnectionHistory.EndReason.CONNECTION_LOST -> stringResource(R.string.connection_history_reason_lost)
    }
    val pillColor = if (entry.mode == ConnectionHistory.Mode.STEALTH) CyanHover else PaperMuted

    Column(
        Modifier
            .fillMaxWidth()
            .glassSurface(RoundedCornerShape(16.dp))
            .padding(14.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                formattedStart,
                color = Paper,
                fontWeight = FontWeight.SemiBold,
                fontSize = 14.sp,
            )
            Box(
                Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(pillColor.copy(alpha = 0.16f))
                    .padding(horizontal = 8.dp, vertical = 3.dp),
            ) {
                Text(
                    modeLabel,
                    color = pillColor,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 11.sp,
                )
            }
        }
        Spacer(Modifier.height(6.dp))
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                reasonLabel,
                color = PaperMuted,
                fontSize = 12.sp,
            )
            Text(
                ConnectionHistory.formatDuration(entry.durationMs),
                color = Paper,
                fontWeight = FontWeight.Medium,
                fontSize = 12.sp,
            )
        }
    }
}
