package cloud.veritasvpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.veritasvpn.R
import cloud.veritasvpn.api.ShieldRuleMessages
import cloud.veritasvpn.api.ShieldRulesApi
import cloud.veritasvpn.api.ShieldRulesResult
import cloud.veritasvpn.auth.AuthRepository
import cloud.veritasvpn.ui.theme.Cyan
import cloud.veritasvpn.ui.theme.CyanHover
import cloud.veritasvpn.ui.theme.Ink
import cloud.veritasvpn.ui.theme.Ink3
import cloud.veritasvpn.ui.theme.LineStrong
import cloud.veritasvpn.ui.theme.Paper
import cloud.veritasvpn.ui.theme.PaperDim
import cloud.veritasvpn.ui.theme.PaperMuted
import cloud.veritasvpn.ui.theme.glassSurface
import cloud.veritasvpn.vpn.ShieldCustomRule
import cloud.veritasvpn.vpn.ShieldCustomRules
import cloud.veritasvpn.vpn.ShieldDomainCheck
import cloud.veritasvpn.vpn.ShieldRuleProblem
import kotlinx.coroutines.launch

@Composable
fun ShieldCustomRulesSection(isPremium: Boolean, auth: AuthRepository?) {
    Spacer(Modifier.height(18.dp))
    Text(stringResource(R.string.shield_rules_title), style = androidx.compose.material3.MaterialTheme.typography.labelSmall, color = PaperDim)
    Spacer(Modifier.height(6.dp))
    Text(stringResource(R.string.shield_rules_intro), color = PaperDim, fontSize = 12.sp, lineHeight = 16.sp)
    Spacer(Modifier.height(8.dp))
    if (!isPremium || auth == null) {
        Text(stringResource(R.string.shield_rules_premium), color = PaperMuted, fontSize = 13.sp)
        return
    }

    val messages = ShieldRuleMessages(
        invalidDomain = stringResource(R.string.shield_rules_invalid),
        protectedDomain = stringResource(R.string.shield_rules_protected),
        invalidKind = stringResource(R.string.shield_rules_kind),
        limit = stringResource(R.string.shield_rules_limit),
        premium = stringResource(R.string.shield_rules_premium),
        notFound = stringResource(R.string.shield_rules_not_found),
        signedOut = stringResource(R.string.shield_rules_signed_out),
        generic = stringResource(R.string.shield_rules_generic),
    )
    val allowLabel = stringResource(R.string.shield_rules_allow)
    val blockLabel = stringResource(R.string.shield_rules_block)
    var rules by remember { mutableStateOf<List<ShieldCustomRule>>(emptyList()) }
    var limit by remember { mutableStateOf(ShieldCustomRules.MAX_RULES) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var domain by remember { mutableStateOf("") }
    var kind by remember { mutableStateOf(ShieldCustomRules.KIND_BLOCK) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(auth) {
        when (val result = ShieldRulesApi.list(auth, messages)) {
            is ShieldRulesResult.Loaded -> {
                rules = result.rules
                limit = result.limit
            }
            is ShieldRulesResult.Failed -> message = result.message
            else -> Unit
        }
        loading = false
    }

    Column(
        Modifier.fillMaxWidth()
            .glassSurface(RoundedCornerShape(18.dp), borderColor = LineStrong.copy(alpha = 0.85f))
            .padding(16.dp)
    ) {
        OutlinedTextField(
            value = domain,
            onValueChange = { domain = it; message = null },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            placeholder = { Text(stringResource(R.string.shield_rules_domain_hint)) },
        )
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            KindChip(allowLabel, kind == ShieldCustomRules.KIND_ALLOW) { kind = ShieldCustomRules.KIND_ALLOW }
            KindChip(blockLabel, kind == ShieldCustomRules.KIND_BLOCK) { kind = ShieldCustomRules.KIND_BLOCK }
        }
        Spacer(Modifier.height(10.dp))
        Text(
            stringResource(R.string.shield_rules_add),
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(Cyan)
                .clickable(enabled = !busy) {
                    when (val checked = ShieldCustomRules.checkDomain(domain)) {
                        is ShieldDomainCheck.Rejected -> message = when (checked.problem) {
                            ShieldRuleProblem.PROTECTED -> messages.protectedDomain
                            ShieldRuleProblem.KIND -> messages.invalidKind
                            ShieldRuleProblem.INVALID -> messages.invalidDomain
                        }
                        is ShieldDomainCheck.Ok -> {
                            busy = true
                            scope.launch {
                                when (val result = ShieldRulesApi.save(auth, checked.domain, kind, messages)) {
                                    is ShieldRulesResult.Saved -> {
                                        rules = rules.filterNot { it.domain == result.rule.domain } + result.rule
                                        domain = ""
                                        message = null
                                    }
                                    is ShieldRulesResult.Failed -> message = result.message
                                    else -> Unit
                                }
                                busy = false
                            }
                        }
                    }
                }
                .padding(horizontal = 14.dp, vertical = 8.dp),
            color = Ink,
            fontWeight = FontWeight.Bold,
            fontSize = 13.sp,
        )
        if (!message.isNullOrBlank()) {
            Spacer(Modifier.height(8.dp))
            Text(message!!, color = CyanHover, fontSize = 12.sp, lineHeight = 16.sp)
        }
        Spacer(Modifier.height(10.dp))
        Text(
            stringResource(R.string.shield_rules_count, ShieldCustomRules.countLabel(rules.size, limit)),
            color = PaperDim,
            fontSize = 12.sp,
        )
        Spacer(Modifier.height(4.dp))
        when {
            loading -> Text(stringResource(R.string.shield_rules_loading), color = PaperDim, fontSize = 13.sp)
            rules.isEmpty() -> Text(stringResource(R.string.shield_rules_empty), color = PaperMuted, fontSize = 13.sp)
            else -> rules.forEach { rule ->
                Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = 8.dp)) {
                        Text(rule.domain, color = Paper, fontSize = 14.sp)
                        Text(ShieldCustomRules.kindLabel(rule.kind, allowLabel, blockLabel), color = PaperDim, fontSize = 12.sp)
                    }
                    Text(
                        stringResource(R.string.shield_rules_delete),
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(Ink3)
                            .clickable(enabled = !busy) {
                                busy = true
                                scope.launch {
                                    when (val result = ShieldRulesApi.delete(auth, rule.id, messages)) {
                                        ShieldRulesResult.Deleted -> {
                                            rules = rules.filterNot { it.id == rule.id }
                                            message = null
                                        }
                                        is ShieldRulesResult.Failed -> message = result.message
                                        else -> Unit
                                    }
                                    busy = false
                                }
                            }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        color = Paper,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}

@Composable
private fun KindChip(label: String, selected: Boolean, onClick: () -> Unit) {
    Text(
        label,
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) Cyan else Ink3)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        color = if (selected) Ink else Paper,
        fontWeight = FontWeight.Bold,
        fontSize = 13.sp,
    )
}
