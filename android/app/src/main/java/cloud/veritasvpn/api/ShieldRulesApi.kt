package cloud.veritasvpn.api

import cloud.veritasvpn.auth.AuthRepository
import cloud.veritasvpn.auth.AuthenticatedApi
import cloud.veritasvpn.vpn.ShieldCustomRule
import cloud.veritasvpn.vpn.ShieldCustomRules
import org.json.JSONObject

sealed class ShieldRulesResult {
    data class Loaded(val rules: List<ShieldCustomRule>, val limit: Int) : ShieldRulesResult()
    data class Saved(val rule: ShieldCustomRule) : ShieldRulesResult()
    data object Deleted : ShieldRulesResult()
    /** [message] is always plain language, never a raw server code. */
    data class Failed(val message: String) : ShieldRulesResult()
}

data class ShieldRuleMessages(
    val invalidDomain: String,
    val protectedDomain: String,
    val invalidKind: String,
    val limit: String,
    val premium: String,
    val notFound: String,
    val signedOut: String,
    val generic: String,
)

object ShieldRulesApi {
    private const val PATH = "/api/v1/wg/shield/rules"

    suspend fun list(auth: AuthRepository, messages: ShieldRuleMessages): ShieldRulesResult =
        call(messages) {
            AuthenticatedApi.withAuth(auth) { token -> ApiClient.get(PATH, token) }.use { res ->
                val body = res.body?.string().orEmpty()
                if (!res.isSuccessful) return@use failure(res.code, body, messages)
                val json = JSONObject(body)
                val arr = json.optJSONArray("rules")
                val rules = buildList {
                    if (arr != null) for (i in 0 until arr.length()) add(parseRule(arr.getJSONObject(i)))
                }
                ShieldRulesResult.Loaded(rules, json.optInt("limit", ShieldCustomRules.MAX_RULES))
            }
        }

    suspend fun save(auth: AuthRepository, domain: String, kind: String, messages: ShieldRuleMessages): ShieldRulesResult =
        call(messages) {
            AuthenticatedApi.withAuth(auth) { token ->
                ApiClient.post(PATH, mapOf("domain" to domain, "kind" to kind), token)
            }.use { res ->
                val body = res.body?.string().orEmpty()
                if (!res.isSuccessful) return@use failure(res.code, body, messages)
                ShieldRulesResult.Saved(parseRule(JSONObject(body)))
            }
        }

    suspend fun delete(auth: AuthRepository, id: String, messages: ShieldRuleMessages): ShieldRulesResult =
        call(messages) {
            AuthenticatedApi.withAuth(auth) { token -> ApiClient.delete("$PATH/$id", token) }.use { res ->
                val body = res.body?.string().orEmpty()
                if (!res.isSuccessful) return@use failure(res.code, body, messages)
                ShieldRulesResult.Deleted
            }
        }

    private suspend fun call(messages: ShieldRuleMessages, block: suspend () -> ShieldRulesResult): ShieldRulesResult =
        try {
            block()
        } catch (_: cloud.veritasvpn.auth.SessionExpiredException) {
            ShieldRulesResult.Failed(messages.signedOut)
        } catch (_: Exception) {
            ShieldRulesResult.Failed(messages.generic)
        }

    private fun parseRule(o: JSONObject) = ShieldCustomRule(
        id = o.optString("id"),
        domain = o.optString("domain"),
        kind = o.optString("kind"),
    )

    /** Maps server codes and statuses to localized plain-language text. */
    fun failure(code: Int, body: String, messages: ShieldRuleMessages): ShieldRulesResult.Failed {
        val serverCode = try {
            JSONObject(body).optString("code")
        } catch (_: Exception) {
            ""
        }
        val text = when (serverCode) {
            "invalid_domain" -> messages.invalidDomain
            "protected_domain" -> messages.protectedDomain
            "invalid_kind" -> messages.invalidKind
            "rule_limit" -> messages.limit
            "premium_required" -> messages.premium
            "rule_not_found" -> messages.notFound
            else -> when (code) {
                401 -> messages.signedOut
                403 -> messages.premium
                404 -> messages.notFound
                409 -> messages.limit
                400 -> messages.invalidDomain
                else -> messages.generic
            }
        }
        return ShieldRulesResult.Failed(text)
    }
}
