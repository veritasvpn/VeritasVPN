/* Strings for the Full report tool page (website rework step 8).
   Loaded only by that page. English and Spanish keys must match
   (checked by check-ui.test.mjs). */

export const toolCopy8 = {
  en: {
    report: {
      steps: ["Asking our edge for your IP", "Probing DNS resolvers", "Checking WebRTC and IPv6", "Drawing the map"],
      ringLabel: "{ok} of {total} areas look private",
      ringIdle: "Ready",
      ringChecking: "Checking…",
      ringCaption: "areas look private",
      areas: { address: "Address", dns: "DNS", webrtc: "WebRTC", ipv6: "IPv6", browser: "Browser" },
      states: { ok: "Looks private", warn: "Worth a look", neutral: "Can't tell" },
      standOutTitle: "What stands out",
      standOut: {
        address: {
          ok: "Your address is a VeritasVPN exit.",
          warn: "Sites see your real address. VeritasVPN wasn't detected.",
          neutral: "We couldn't confirm whether this address is a VeritasVPN exit.",
        },
        dns: {
          ok: "Lookups go to Cloudflare or Google, not to your provider.",
          warn: "Your provider or another resolver sees the sites you look up.",
          neutral: "Lookups went to another public resolver, or no answer came back.",
        },
        webrtc: {
          ok: "WebRTC shows no public address.",
          warn: "WebRTC shows a public address that sites can read.",
          neutral: "WebRTC couldn't be checked.",
        },
        ipv6: {
          ok: "IPv6 doesn't reveal a different address.",
          warn: "IPv6 shows an address that differs from the main one.",
          neutral: "IPv6 couldn't be checked.",
        },
        browser: {
          ok: "The browser time zone matches the network location.",
          warn: "The browser time zone doesn't match the network location, so sites can tell the address isn't local.",
          neutral: "The network didn't report a time zone to compare with.",
        },
      },
      networkTitle: "Network",
      browserTitle: "Browser",
      netTz: "Network time zone",
      copySummary: "Copy summary",
      copied: "Summary copied",
      copyFailed: "Copy not available",
      savePdf: "Save as PDF",
      summaryHeader: "VeritasVPN connection report",
      summaryNoIp: "The IP address is not included.",
      compareTitle: "Compared with your earlier run",
      compareAt: "Earlier run: {time}",
      compareSame: "No change",
      compareNote: "Kept only in this browser tab. Closing the tab clears it.",
      compareForget: "Forget the earlier run",
      compareHint: "Connect to VeritasVPN and run the report again to see what changes.",
    },
  },
  es: {
    report: {
      steps: ["Pidiendo tu IP a nuestro borde", "Probando los resolvers DNS", "Revisando WebRTC e IPv6", "Dibujando el mapa"],
      ringLabel: "{ok} de {total} áreas se ven privadas",
      ringIdle: "Listo",
      ringChecking: "Revisando…",
      ringCaption: "áreas se ven privadas",
      areas: { address: "Dirección", dns: "DNS", webrtc: "WebRTC", ipv6: "IPv6", browser: "Navegador" },
      states: { ok: "Se ve privado", warn: "Conviene revisarlo", neutral: "No se puede saber" },
      standOutTitle: "Lo que más llama la atención",
      standOut: {
        address: {
          ok: "Tu dirección es una salida de VeritasVPN.",
          warn: "Los sitios ven tu dirección real. No detectamos VeritasVPN.",
          neutral: "No pudimos confirmar si esta dirección es una salida de VeritasVPN.",
        },
        dns: {
          ok: "Las consultas van a Cloudflare o Google, no a tu proveedor.",
          warn: "Tu proveedor u otro resolver ve los sitios que consultas.",
          neutral: "Las consultas fueron a otro resolver público, o no llegó ninguna respuesta.",
        },
        webrtc: {
          ok: "WebRTC no muestra ninguna dirección pública.",
          warn: "WebRTC muestra una dirección pública que los sitios pueden leer.",
          neutral: "No se pudo revisar WebRTC.",
        },
        ipv6: {
          ok: "IPv6 no revela una dirección distinta.",
          warn: "IPv6 muestra una dirección distinta de la principal.",
          neutral: "No se pudo revisar IPv6.",
        },
        browser: {
          ok: "La zona horaria del navegador coincide con la ubicación de la red.",
          warn: "La zona horaria del navegador no coincide con la ubicación de la red, así que los sitios pueden notar que la dirección no es local.",
          neutral: "La red no informó una zona horaria para comparar.",
        },
      },
      networkTitle: "Red",
      browserTitle: "Navegador",
      netTz: "Zona horaria de la red",
      copySummary: "Copiar resumen",
      copied: "Resumen copiado",
      copyFailed: "No se pudo copiar",
      savePdf: "Guardar como PDF",
      summaryHeader: "Informe de conexión de VeritasVPN",
      summaryNoIp: "No incluye la dirección IP.",
      compareTitle: "Comparado con tu prueba anterior",
      compareAt: "Prueba anterior: {time}",
      compareSame: "Sin cambios",
      compareNote: "Se guarda solo en esta pestaña. Al cerrarla se borra.",
      compareForget: "Olvidar la prueba anterior",
      compareHint: "Conéctate a VeritasVPN y vuelve a ejecutar el informe para ver qué cambia.",
    },
  },
};
