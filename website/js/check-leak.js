import {
  getPublicIp,
  detectWebRtcCandidates,
  detectIPv6,
  probeDnsResolvers,
  fetchEgress,
} from "/js/check-common.js";
import { connectionVerdict, sessionVerdict } from "/js/check-verdict.js";

/** IP, DNS, WebRTC, IPv6, and the published VeritasVPN exits. Does not throw on a failed exit or DNS probe. */
export async function collectLeakSignals(onDnsProgress) {
  const [ipInfo, webRtc, ipv6, egress, dns] = await Promise.all([
    getPublicIp(),
    detectWebRtcCandidates(),
    detectIPv6(),
    fetchEgress(),
    probeDnsResolvers(onDnsProgress),
  ]);
  const connection = connectionVerdict(ipInfo && ipInfo.ip, egress);
  const verdict = sessionVerdict({
    connection: connection.state,
    resolvers: dns.resolvers,
    webRtc,
    ipv6,
    httpsIp: ipInfo && ipInfo.ip,
  });
  return { ipInfo, webRtc, ipv6, egress, dns, connection, verdict };
}
