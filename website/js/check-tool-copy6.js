/* Strings for the VPN leak, Wi-Fi and Browser tool pages (website rework step 6).
   Split from check-tool-copy.js so the IP and DNS pages don't download them.
   English and Spanish keys must match (checked by check-ui.test.mjs). */

export const toolCopy6 = {
  en: {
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
