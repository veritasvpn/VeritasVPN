/**
 * Check-page strings. check-common.js selects the pack from <html lang>.
 * Keep the en and es trees the same shape.
 */

const en = {
  common: {
    tooMany: "Too many checks from this network. Wait a minute and retry.",
    tryAgain: "The check is temporarily unavailable. Retry in a moment.",
    checkFailed: "The check did not finish. Retry in a moment.",
    whatThisMeans: "What this means",
    ready: "Ready",
  },
  connection: {
    connectedParaguay: "Your traffic is leaving through the VeritasVPN Paraguay exit.",
    connectedLabeled: "Your traffic is leaving through the VeritasVPN {label} exit.",
    connectedGeneric: "Your traffic is leaving through a VeritasVPN exit.",
    labelConnected: "Connected",
    labelNotDetected: "Not detected",
    labelUnknown: "Can't tell right now",
    notDetectedBody:
      "Not detected. This address is not one of the published VeritasVPN exits. A browser-only setup or a split tunnel can differ from a full-device tunnel.",
    unknownBody:
      "Can't tell right now. The exit check failed, or the published result is older than 15 minutes.",
  },
  webrtcKind: {
    mdns: "mDNS (.local). A local name, not a public address",
    "server-reflexive": "server-reflexive. A STUN server learned a public address",
    relay: "relay (TURN). Not your public address",
    private: "private address",
    public: "public host address",
    name: "hostname, not a public address",
    unknown: "unclassified candidate",
    none: "None detected (blocked or unsupported)",
  },
  verdict: {
    consistentTitle: "What this means",
    consistentBody: "Looks consistent with VeritasVPN. Not a full guarantee.",
    connectedQuietBody:
      "The address matches a VeritasVPN exit, and this pass did not see a WebRTC or IPv6 mismatch. Not a full guarantee.",
    possibleLeakBody:
      "Possible leak. The address matches a VeritasVPN exit, but an ISP-looking resolver or a public WebRTC or IPv6 path still showed up.",
    ispNormalBody: "Your ISP can see these lookups. That is normal when this browser is not leaving through VeritasVPN.",
    notDetectedBody:
      "Not detected. This address is not one of the published VeritasVPN exits. A browser-only setup or a split tunnel can differ from a full-device tunnel.",
    cantTellBody: "Can't tell right now. A blocked probe, often an ad blocker, or a failed exit check leaves this unanswered. Retry.",
    reviewBody: "This pass finished with a mixed picture. Read the rows, then run it again after you connect if you want a comparison.",
    dnsLeakLink: "What is a DNS leak?",
    webrtcLeakLink: "What is a WebRTC leak?",
  },
  dns: {
    probingSession: "Creating DNS probe session…",
    probing: "Probing recursive resolvers…",
    busy: "Probing…",
    noneStatus: "No resolver identities returned.",
    foundStatus: "Resolver identities were detected for this session.",
    failed: "The DNS probe did not finish. Retry in a moment.",
    session: "Session",
    method: "Method",
    methodBody:
      "DNS resolver detection uses short-lived unique hostnames on edns.ip-api.com. VeritasVPN does not receive your recursive DNS queries directly in this version.",
    notice: "Notice",
    noneBody:
      "We could not identify which DNS resolvers answered. An ad blocker, a strict DNS setting, or a blocked probe host may have stopped the test. Try again, or run it while connected to VeritasVPN.",
    foundBody:
      "These resolvers learn the hostnames this browser looks up. If you expected only Veritas Shield, an ISP or other resolver means DNS may be leaving the tunnel. Connect VeritasVPN and run it again to compare.",
    resolver: "Resolver",
    seen: "seen",
  },
  dnsPath: {
    dnsUnknown: "Can't tell which resolvers answered. An ad blocker often blocks this probe. Retry.",
    dnsShieldConnected:
      "These resolvers look like Cloudflare or Google, and the address matches a VeritasVPN exit. That is consistent with Veritas Shield forwarding lookups, and it is also what a device using those resolvers on its own can look like. A public resolver may be encrypted, depending on device settings. Likely, not proof.",
    dnsShieldAlone:
      "These resolvers look like Cloudflare or Google. A public resolver may be encrypted, depending on device settings. That does not show Veritas Shield on its own.",
    dnsPublic:
      "These look like public resolvers. A public resolver may be encrypted, depending on device settings. Likely, not certain.",
    dnsMixed:
      "Some resolvers look public and some do not. Lookups that use plain DNS are likely visible to the network. Likely, not certain.",
    dnsIsp:
      "These do not look like a well-known public resolver. An ISP resolver is likely plain DNS the network can read. Likely, not certain.",
  },
  sni: {
    visible:
      "This request sent the site name in plain text (SNI). The Wi-Fi or ISP can read the site name on this connection. Page contents stay encrypted.",
    hidden:
      "This request did not send the site name in plain text. Encrypted Client Hello can do that, and support varies by browser. This is one request, not every app.",
    unknown: "Can't tell whether this request sent the site name in plain text.",
  },
  vpn: {
    busy: "Checking…",
    running: "Collecting IP, WebRTC, and IPv6 signals…",
    rowIp: "Public IPv4/IPv6 (HTTPS)",
    rowNetwork: "Network hint",
    rowVeritas: "VeritasVPN",
    rowWebrtc: "WebRTC candidates",
    rowIpv6: "IPv6 via api64.ipify",
    rowFindings: "Findings",
    ipv6None: "No IPv6 address detected",
    findingWebrtc: "WebRTC showed a public or server-reflexive address",
    findingIpv6: "IPv6 path differs from the primary HTTPS IP",
    findingQuiet: "No obvious WebRTC or IPv6 mismatch in this quick check",
    statusLeak: "Possible leak signals in this browser session.",
    statusQuiet: "Basic leak signals look quiet for this session.",
    statusNotDetected: "VeritasVPN was not detected for this address.",
    statusUnknown: "Can't tell right now whether this address is a VeritasVPN exit.",
    leakBody:
      "A public WebRTC address or a different IPv6 path can identify this browser outside the HTTPS address. If you meant to use a full tunnel, check WebRTC and IPv6. If you are not on a VPN, these signals are ordinary.",
    quietOffVpn:
      "This pass did not see a WebRTC or IPv6 mismatch, and the address is not a published VeritasVPN exit. That is normal off the tunnel. It is not a full guarantee.",
    failed: "The VPN leak test did not finish. Retry in a moment.",
    failedBody: "The leak test did not finish, so this page cannot score the session. Retry in a moment.",
  },
  report: {
    busy: "Running…",
    starting: "Starting full connection report…",
    collecting: "Collecting IP, WebRTC, and IPv6…",
    probing: "Probing DNS resolvers…",
    assembling: "Assembling report…",
    mapping: "Loading approximate location map…",
    mapFailed: "Map library failed to load.",
    mapUnavailable: "Map unavailable for this request.",
    mapLabel: "Approximate location",
    rowIp: "Public IP",
    rowNetwork: "Network hint",
    rowVeritas: "VeritasVPN",
    rowDns: "DNS resolvers",
    rowDnsPath: "DNS path",
    rowWebrtc: "WebRTC",
    rowIpv6: "IPv6",
    rowTimezone: "Timezone",
    rowLanguage: "Language",
    rowPlatform: "Platform",
    rowSummary: "Summary",
    dnsNone: "None detected",
    dnsBlocked: "DNS resolver probe returned no identities (may be blocked)",
    dnsVisible: "DNS resolvers visible",
    webrtcPublic: "WebRTC public candidates",
    ipv6Observed: "IPv6 observed",
    none: "None detected",
    dash: "—",
    statusWarn: "This session shows network or DNS signals worth reading.",
    statusQuiet: "Quick checks look quiet for this session.",
    failed: "The report did not finish. Retry in a moment.",
    failedBody: "The full report did not finish, so this page cannot summarize the session. Retry in a moment.",
  },
  wifi: {
    busy: "Checking…",
    running: "Reading this connection…",
    probing: "Probing DNS resolvers…",
    rowVeritas: "VeritasVPN",
    rowIp: "Public IP",
    rowIsp: "ISP or network",
    rowCity: "Approximate place",
    rowTzIp: "Network timezone",
    rowLanguage: "Language",
    rowTzBrowser: "Browser timezone",
    rowScreen: "Screen",
    rowPlatform: "Platform",
    rowWebrtc: "WebRTC",
    rowDns: "DNS resolvers",
    rowDnsPath: "DNS encryption",
    rowSni: "Site name (SNI)",
    dnsNone: "None detected",
    webrtcNone: "None detected",
    placeUnknown: "Not reported",
    statusDone: "Snapshot ready. Read the rows, then compare after you connect if you want.",
    failed: "The Wi-Fi check did not finish. Retry in a moment.",
    failedBody: "The check did not finish, so this page cannot describe the connection. Retry in a moment.",
    fingerprintNote: "Language, timezone, screen, and platform were read in this browser. They were not sent to VeritasVPN as a fingerprint.",
  },
};

const es = {
  common: {
    tooMany: "Demasiadas comprobaciones desde esta red. Espera un minuto y vuelve a intentar.",
    tryAgain: "La comprobación no está disponible en este momento. Vuelve a intentar en un momento.",
    checkFailed: "La comprobación no terminó. Vuelve a intentar en un momento.",
    whatThisMeans: "Qué significa",
    ready: "Listo",
  },
  connection: {
    connectedParaguay: "Tu tráfico sale por la salida de VeritasVPN en Paraguay.",
    connectedLabeled: "Tu tráfico sale por la salida de VeritasVPN ({label}).",
    connectedGeneric: "Tu tráfico sale por una salida de VeritasVPN.",
    labelConnected: "Conectado",
    labelNotDetected: "No detectado",
    labelUnknown: "Ahora no se puede saber",
    notDetectedBody:
      "No detectado. Esta dirección no es una de las salidas publicadas de VeritasVPN. Un proxy solo del navegador o un túnel dividido pueden verse distintos de un túnel en todo el dispositivo.",
    unknownBody:
      "Ahora no se puede saber. Falló la comprobación de la salida, o el resultado publicado tiene más de 15 minutos.",
  },
  webrtcKind: {
    mdns: "mDNS (.local). Un nombre local, no una dirección pública",
    "server-reflexive": "dirección refleja (STUN). Un servidor STUN vio una dirección pública",
    relay: "retransmisión (TURN). No es tu dirección pública",
    private: "dirección privada",
    public: "dirección pública del equipo",
    name: "nombre de host, no una dirección pública",
    unknown: "candidato sin clasificar",
    none: "Ninguno (bloqueado o no disponible)",
  },
  verdict: {
    consistentTitle: "Qué significa",
    consistentBody: "Se ve consistente con VeritasVPN. No es una garantía completa.",
    connectedQuietBody:
      "La dirección coincide con una salida de VeritasVPN y esta pasada no vio una diferencia de WebRTC o de IPv6. No es una garantía completa.",
    possibleLeakBody:
      "Posible filtración. La dirección coincide con una salida de VeritasVPN, pero todavía apareció un resolutor que parece del ISP, o una ruta pública de WebRTC o IPv6.",
    ispNormalBody:
      "Tu ISP puede ver estas consultas. Es lo normal cuando este navegador no sale por VeritasVPN.",
    notDetectedBody:
      "No detectado. Esta dirección no es una de las salidas publicadas de VeritasVPN. Un proxy solo del navegador o un túnel dividido pueden verse distintos de un túnel en todo el dispositivo.",
    cantTellBody:
      "Ahora no se puede saber. Una prueba bloqueada, a menudo por un bloqueador de anuncios, o un fallo de la salida, deja esto sin respuesta. Vuelve a intentar.",
    reviewBody:
      "Esta pasada terminó con una imagen mezclada. Lee las filas y, si quieres comparar, ejecútala de nuevo después de conectar.",
    dnsLeakLink: "¿Qué es una filtración de DNS?",
    webrtcLeakLink: "¿Qué es una filtración de WebRTC?",
  },
  dns: {
    probingSession: "Creando la sesión de la prueba DNS…",
    probing: "Consultando resolutores…",
    busy: "Consultando…",
    noneStatus: "No volvió la identidad de ningún resolutor.",
    foundStatus: "Se detectaron resolutores en esta sesión.",
    failed: "La prueba DNS no terminó. Vuelve a intentar en un momento.",
    session: "Sesión",
    method: "Método",
    methodBody:
      "La detección usa nombres efímeros en edns.ip-api.com. En esta versión, VeritasVPN no recibe directamente tus consultas DNS recursivas.",
    notice: "Aviso",
    noneBody:
      "No pudimos identificar qué resolutores DNS respondieron. Un bloqueador de anuncios, un DNS muy estricto o un host bloqueado pueden haber frenado la prueba. Inténtalo de nuevo, o conéctate a VeritasVPN y vuelve a ejecutarla.",
    foundBody:
      "Estos resolutores se enteran de los nombres que busca este navegador. Si esperabas solo Veritas Shield, un resolutor del ISP u otro tercero significa que el DNS puede estar saliendo del túnel. Conéctate a VeritasVPN y vuelve a ejecutar la prueba para comparar.",
    resolver: "Resolutor",
    seen: "visto",
  },
  dnsPath: {
    dnsUnknown: "No se puede saber qué resolutores respondieron. Un bloqueador de anuncios suele bloquear esta prueba. Vuelve a intentar.",
    dnsShieldConnected:
      "Estos resolutores parecen de Cloudflare o de Google, y la dirección coincide con una salida de VeritasVPN. Eso es consistente con Veritas Shield reenviando consultas, y también con un dispositivo que usa esos resolutores por su cuenta. Un resolutor público puede estar cifrado, según el dispositivo. Es probable, no una prueba.",
    dnsShieldAlone:
      "Estos resolutores parecen de Cloudflare o de Google. Un resolutor público puede estar cifrado, según el dispositivo. Eso no demuestra Veritas Shield por sí solo.",
    dnsPublic:
      "Parecen resolutores públicos. Un resolutor público puede estar cifrado, según el dispositivo. Es probable, no seguro.",
    dnsMixed:
      "Algunos resolutores parecen públicos y otros no. Las consultas en DNS simple es probable que las vea la red. Es probable, no seguro.",
    dnsIsp:
      "No parecen un resolutor público conocido. Un resolutor del ISP es probable que use DNS simple, que la red puede leer. Es probable, no seguro.",
  },
  sni: {
    visible:
      "Esta solicitud envió el nombre del sitio en texto plano (SNI). El Wi-Fi o el ISP pueden leer el nombre del sitio en esta conexión. El contenido de la página sigue cifrado.",
    hidden:
      "Esta solicitud no envió el nombre del sitio en texto plano. Encrypted Client Hello puede hacer eso, y el soporte cambia según el navegador. Es una solicitud, no todas las apps.",
    unknown: "No se puede saber si esta solicitud envió el nombre del sitio en texto plano.",
  },
  vpn: {
    busy: "Comprobando…",
    running: "Reuniendo IP, WebRTC e IPv6…",
    rowIp: "IP pública IPv4/IPv6 (HTTPS)",
    rowNetwork: "Red",
    rowVeritas: "VeritasVPN",
    rowWebrtc: "Candidatos WebRTC",
    rowIpv6: "IPv6 vía api64.ipify",
    rowFindings: "Hallazgos",
    ipv6None: "No se detectó una dirección IPv6",
    findingWebrtc: "WebRTC mostró una dirección pública o refleja del servidor",
    findingIpv6: "La ruta IPv6 es distinta de la IP HTTPS principal",
    findingQuiet: "No hubo una diferencia evidente de WebRTC o IPv6 en esta revisión rápida",
    statusLeak: "Hay señales de posible filtración en esta sesión.",
    statusQuiet: "Las señales básicas de filtración se ven tranquilas en esta sesión.",
    statusNotDetected: "No se detectó VeritasVPN para esta dirección.",
    statusUnknown: "Ahora no se puede saber si esta dirección es una salida de VeritasVPN.",
    leakBody:
      "Una dirección WebRTC pública o una ruta IPv6 distinta pueden identificar este navegador fuera de la dirección HTTPS. Si querías un túnel completo, revisa WebRTC e IPv6. Si no estás en una VPN, estas señales son habituales.",
    quietOffVpn:
      "Esta pasada no vio una diferencia de WebRTC o IPv6, y la dirección no es una salida publicada de VeritasVPN. Es lo normal fuera del túnel. No es una garantía completa.",
    failed: "La prueba de filtración VPN no terminó. Vuelve a intentar en un momento.",
    failedBody: "La prueba no terminó, así que esta página no puede evaluar la sesión. Vuelve a intentar en un momento.",
  },
  report: {
    busy: "Ejecutando…",
    starting: "Empezando el informe de la conexión…",
    collecting: "Reuniendo IP, WebRTC e IPv6…",
    probing: "Consultando resolutores DNS…",
    assembling: "Armando el informe…",
    mapping: "Cargando el mapa de ubicación aproximada…",
    mapFailed: "No se pudo cargar la biblioteca del mapa.",
    mapUnavailable: "Mapa no disponible para esta solicitud.",
    mapLabel: "Ubicación aproximada",
    rowIp: "IP pública",
    rowNetwork: "Red",
    rowVeritas: "VeritasVPN",
    rowDns: "Resolutores DNS",
    rowDnsPath: "Ruta DNS",
    rowWebrtc: "WebRTC",
    rowIpv6: "IPv6",
    rowTimezone: "Zona horaria",
    rowLanguage: "Idioma",
    rowPlatform: "Plataforma",
    rowSummary: "Resumen",
    dnsNone: "Ninguno",
    dnsBlocked: "La prueba DNS no devolvió identidades (puede estar bloqueada)",
    dnsVisible: "Resolutores DNS visibles",
    webrtcPublic: "Candidatos WebRTC públicos",
    ipv6Observed: "IPv6 observado",
    none: "Ninguno",
    dash: "—",
    statusWarn: "Esta sesión muestra señales de red o de DNS que conviene leer.",
    statusQuiet: "Las comprobaciones rápidas se ven tranquilas en esta sesión.",
    failed: "El informe no terminó. Vuelve a intentar en un momento.",
    failedBody: "El informe no terminó, así que esta página no puede resumir la sesión. Vuelve a intentar en un momento.",
  },
  wifi: {
    busy: "Comprobando…",
    running: "Leyendo esta conexión…",
    probing: "Consultando resolutores DNS…",
    rowVeritas: "VeritasVPN",
    rowIp: "IP pública",
    rowIsp: "ISP o red",
    rowCity: "Lugar aproximado",
    rowTzIp: "Zona horaria de la red",
    rowLanguage: "Idioma",
    rowTzBrowser: "Zona horaria del navegador",
    rowScreen: "Pantalla",
    rowPlatform: "Plataforma",
    rowWebrtc: "WebRTC",
    rowDns: "Resolutores DNS",
    rowDnsPath: "Cifrado del DNS",
    rowSni: "Nombre del sitio (SNI)",
    dnsNone: "Ninguno",
    webrtcNone: "Ninguno",
    placeUnknown: "No informado",
    statusDone: "La foto de esta conexión está lista. Lee las filas y, si quieres, compara después de conectar.",
    failed: "La comprobación de Wi-Fi no terminó. Vuelve a intentar en un momento.",
    failedBody: "La comprobación no terminó, así que esta página no puede describir la conexión. Vuelve a intentar en un momento.",
    fingerprintNote:
      "El idioma, la zona horaria, la pantalla y la plataforma se leyeron en este navegador. No se enviaron a VeritasVPN como una huella.",
  },
};

export function checkMessages(lang) {
  const code = typeof lang === "string" && lang.toLowerCase().startsWith("es") ? "es" : "en";
  return code === "es" ? es : en;
}
