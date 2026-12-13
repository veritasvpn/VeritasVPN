/* Strings for the new tool-page template (website rework step 5).
   Kept in their own versioned module so a cached older copy file can never
   leave a new page with missing text. English and Spanish keys must match
   (checked by check-ui.test.mjs). */

export const toolCopy = {
  en: {
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Copy not available",
    copyLabel: "Copy {label}",
    tryAgain: "Try again",
    getVeritas: "Get VeritasVPN",
    runVpnTest: "Run the VPN leak test",
    errorTitle: "This check didn't finish",
    stepDone: "done",
    stepActive: "in progress",
    ip: {
      steps: ["Asking our edge for your IP", "Comparing with VeritasVPN exits", "Drawing the map"],
      meterLabel: "How visible is this address",
      meterReady: "Ready",
      meterChecking: "Checking…",
      meterHidden: "Hidden behind VeritasVPN",
      meterVisible: "Visible to every site",
      meterUnknown: "Visible to sites",
      meterError: "No result",
      connectedTitle: "You're on VeritasVPN",
      connectedBody: "Sites see the VeritasVPN exit {ip}, not your home or mobile address.",
      visibleTitle: "Your real IP is visible",
      visibleBody: "Every site you visit sees {ip}. Off a VPN this is usually an address your internet provider or mobile carrier assigned to you. Connect VeritasVPN and check again: sites should see the Paraguay exit instead.",
      unknownTitle: "This is the address sites see",
      unknownBody: "Sites and networks see {ip} for this connection. We couldn't compare it with the VeritasVPN exits right now, so we can't say whether it's a VPN address.",
      noIpTitle: "No public IP came back",
      hideIp: "Hide my IP for screenshots",
      tiles: { ip: "Public IP", network: "Network", place: "Approximate place", country: "Country", edge: "Nearest Cloudflare edge", checkedAt: "Checked at" },
      hints: { ip: "What every site you visit sees", network: "The provider that owns this address", place: "City-level at best, never a street address", edge: "Where this request entered our network", checkedAt: "Your local time" },
      mapTitle: "Approximate location",
      mapNote: "Based on the IP only. Accurate to a city at best.",
    },
    dns: {
      steps: ["Creating a probe session", "Probing resolvers", "Grouping the answers"],
      ringLabel: "Probes answered",
      ofTotal: "{done} of {total}",
      chipsLabel: "Resolvers seen so far",
      noneYet: "Resolvers appear here as probes return.",
      seen: "seen {n}×",
      operators: { cloudflare: "Cloudflare", google: "Google", quad9: "Quad9", opendns: "OpenDNS", other: "ISP or other resolver", unknown: "Unknown resolver" },
      leakTitle: "Your provider or another resolver sees your lookups",
      publicTitle: "Public DNS resolvers answered",
      publicBody: "Cloudflare, Google or a similar public resolver answered. That can mean encrypted DNS, or a setting made by hand. It does not prove Veritas Shield. Connect VeritasVPN and run it again to compare.",
      emptyTitle: "We can't tell which resolvers answered",
      resolverTile: "Resolver {n}",
      meta: "Session {session} · {method}",
      method: "edns.ip-api.com probe",
    },
    vpn: {
      "steps": [
        "Asking our edge for your IP",
        "Checking exits, DNS, WebRTC and IPv6",
        "Scoring each lane"
      ],
      "lanesTitle": "Leak lanes",
      "lanes": {
        "address": "Address",
        "dns": "DNS",
        "webrtc": "WebRTC",
        "ipv6": "IPv6"
      },
      "laneChecking": "Checking…",
      "laneIdle": "Not run yet",
      "values": {
        "address": {
          "ok": "VeritasVPN exit",
          "warn": "Not a VeritasVPN exit",
          "neutral": "Can't compare right now"
        },
        "dns": {
          "ok": "Cloudflare or Google",
          "warn": "ISP or other resolver",
          "public": "Other public DNS",
          "none": "No answer"
        },
        "webrtc": {
          "ok": "No public address",
          "warn": "Public address shown"
        },
        "ipv6": {
          "ok": "No separate path",
          "warn": "Different IPv6 address"
        }
      }
    },
    wifi: {
      "steps": [
        "Reading your address",
        "Probing DNS resolvers",
        "Sorting what the network can see"
      ],
      "seenTitle": "The network can see",
      "hiddenTitle": "Hidden by HTTPS",
      "pendingTitle": "Sorting after the check",
      "items": {
        "ip": "Your public IP",
        "dest": "Destinations, timing and volume",
        "pages": "Page contents",
        "secrets": "Passwords and messages",
        "dns": "DNS lookups",
        "sni": "Site name (SNI)"
      },
      "cantTell": "can't tell",
      "doneTitle": "Here's what this connection shows",
      "groupSites": "Every site can see",
      "groupNetwork": "This network can see",
      "labels": {
        "ip": "IP address",
        "network": "Network",
        "place": "Approximate place",
        "netTz": "Network time zone",
        "language": "Language",
        "tz": "Browser time zone",
        "screen": "Screen",
        "platform": "Platform",
        "webrtc": "WebRTC",
        "dns": "DNS resolver",
        "dnsEnc": "DNS encryption",
        "sni": "Site name (SNI)",
        "dest": "Destinations"
      },
      "sni": {
        "plaintext": "Readable",
        "encrypted": "Hidden",
        "unknown": "Can't tell"
      },
      "dnsEnc": {
        "likely_plain": "Likely readable",
        "maybe_encrypted": "Maybe encrypted",
        "unknown": "Can't tell"
      },
      "dest": "Visible"
    },
    browser: {
      "flipTitle": "Sites can read without asking",
      "cards": {
        "language": "Language",
        "timezone": "Time zone",
        "screen": "Screen",
        "platform": "Platform",
        "cores": "CPU cores",
        "touch": "Touch points"
      },
      "doneTitle": "Sites can read all of this without asking",
      "group": "Sites can read without asking"
    },
  },
  es: {
    copy: "Copiar",
    copied: "Copiado",
    copyFailed: "No se pudo copiar",
    copyLabel: "Copiar {label}",
    tryAgain: "Volver a intentar",
    getVeritas: "Obtener VeritasVPN",
    runVpnTest: "Hacer la prueba de fugas de la VPN",
    errorTitle: "Esta prueba no terminó",
    stepDone: "listo",
    stepActive: "en curso",
    ip: {
      steps: ["Pidiendo tu IP a nuestro borde", "Comparando con las salidas de VeritasVPN", "Dibujando el mapa"],
      meterLabel: "Qué tan visible es esta dirección",
      meterReady: "Listo",
      meterChecking: "Comprobando…",
      meterHidden: "Oculta detrás de VeritasVPN",
      meterVisible: "Visible para todos los sitios",
      meterUnknown: "Visible para los sitios",
      meterError: "Sin resultado",
      connectedTitle: "Estás en VeritasVPN",
      connectedBody: "Los sitios ven la salida de VeritasVPN {ip}, no la dirección de tu casa o de tu móvil.",
      visibleTitle: "Tu IP real está a la vista",
      visibleBody: "Cada sitio que visitas ve {ip}. Sin una VPN, suele ser una dirección que te asignó tu proveedor de internet o tu operador móvil. Conecta VeritasVPN y vuelve a comprobar: los sitios deberían ver la salida en Paraguay.",
      unknownTitle: "Esta es la dirección que ven los sitios",
      unknownBody: "Los sitios y las redes ven {ip} en esta conexión. Ahora no pudimos compararla con las salidas de VeritasVPN, así que no sabemos si es una dirección de VPN.",
      noIpTitle: "No volvió ninguna IP pública",
      hideIp: "Ocultar mi IP para capturas",
      tiles: { ip: "IP pública", network: "Red", place: "Lugar aproximado", country: "País", edge: "Borde de Cloudflare más cercano", checkedAt: "Comprobado el" },
      hints: { ip: "Lo que ve cada sitio que visitas", network: "El proveedor dueño de esta dirección", place: "Como mucho a nivel de ciudad, nunca una dirección postal", edge: "Donde esta solicitud entró a nuestra red", checkedAt: "Tu hora local" },
      mapTitle: "Ubicación aproximada",
      mapNote: "Basada solo en la IP. Como mucho, precisa a nivel de ciudad.",
    },
    dns: {
      steps: ["Creando una sesión de prueba", "Probando resolvers", "Agrupando las respuestas"],
      ringLabel: "Pruebas respondidas",
      ofTotal: "{done} de {total}",
      chipsLabel: "Resolvers vistos hasta ahora",
      noneYet: "Los resolvers aparecen aquí a medida que vuelven las pruebas.",
      seen: "visto {n}×",
      operators: { cloudflare: "Cloudflare", google: "Google", quad9: "Quad9", opendns: "OpenDNS", other: "Proveedor u otro resolver", unknown: "Resolver desconocido" },
      leakTitle: "Tu proveedor u otro resolver ve tus consultas",
      publicTitle: "Respondieron resolvers DNS públicos",
      publicBody: "Respondió Cloudflare, Google u otro resolver público. Eso puede indicar DNS cifrado o una configuración hecha a mano. No demuestra Veritas Shield. Conecta VeritasVPN y vuelve a ejecutar la prueba para comparar.",
      emptyTitle: "No podemos saber qué resolvers respondieron",
      resolverTile: "Resolver {n}",
      meta: "Sesión {session} · {method}",
      method: "prueba con edns.ip-api.com",
    },
    vpn: {
      "steps": [
        "Pidiendo tu IP a nuestro borde",
        "Revisando salidas, DNS, WebRTC e IPv6",
        "Evaluando cada carril"
      ],
      "lanesTitle": "Carriles de fuga",
      "lanes": {
        "address": "Dirección",
        "dns": "DNS",
        "webrtc": "WebRTC",
        "ipv6": "IPv6"
      },
      "laneChecking": "Comprobando…",
      "laneIdle": "Todavía sin ejecutar",
      "values": {
        "address": {
          "ok": "Salida de VeritasVPN",
          "warn": "No es una salida de VeritasVPN",
          "neutral": "Ahora no se puede comparar"
        },
        "dns": {
          "ok": "Cloudflare o Google",
          "warn": "Proveedor u otro resolver",
          "public": "Otro DNS público",
          "none": "Sin respuesta"
        },
        "webrtc": {
          "ok": "Sin dirección pública",
          "warn": "Muestra una dirección pública"
        },
        "ipv6": {
          "ok": "Sin camino aparte",
          "warn": "Dirección IPv6 distinta"
        }
      }
    },
    wifi: {
      "steps": [
        "Leyendo tu dirección",
        "Probando los resolvers DNS",
        "Ordenando lo que ve la red"
      ],
      "seenTitle": "La red puede ver",
      "hiddenTitle": "Oculto por HTTPS",
      "pendingTitle": "Se ordena después de la prueba",
      "items": {
        "ip": "Tu IP pública",
        "dest": "Destinos, horarios y volumen",
        "pages": "Contenido de las páginas",
        "secrets": "Contraseñas y mensajes",
        "dns": "Consultas DNS",
        "sni": "Nombre del sitio (SNI)"
      },
      "cantTell": "no se puede saber",
      "doneTitle": "Esto es lo que muestra esta conexión",
      "groupSites": "Cualquier sitio puede ver",
      "groupNetwork": "Esta red puede ver",
      "labels": {
        "ip": "Dirección IP",
        "network": "Red",
        "place": "Lugar aproximado",
        "netTz": "Zona horaria de la red",
        "language": "Idioma",
        "tz": "Zona horaria del navegador",
        "screen": "Pantalla",
        "platform": "Plataforma",
        "webrtc": "WebRTC",
        "dns": "Resolver DNS",
        "dnsEnc": "Cifrado del DNS",
        "sni": "Nombre del sitio (SNI)",
        "dest": "Destinos"
      },
      "sni": {
        "plaintext": "Legible",
        "encrypted": "Oculto",
        "unknown": "No se puede saber"
      },
      "dnsEnc": {
        "likely_plain": "Probablemente legible",
        "maybe_encrypted": "Quizás cifrado",
        "unknown": "No se puede saber"
      },
      "dest": "Visibles"
    },
    browser: {
      "flipTitle": "Los sitios pueden leerlo sin pedirlo",
      "cards": {
        "language": "Idioma",
        "timezone": "Zona horaria",
        "screen": "Pantalla",
        "platform": "Plataforma",
        "cores": "Núcleos de CPU",
        "touch": "Puntos táctiles"
      },
      "doneTitle": "Los sitios pueden leer todo esto sin pedirlo",
      "group": "Los sitios pueden leerlo sin pedirlo"
    },
  },
};
