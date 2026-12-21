---
title: Qué es una fuga DNS y cómo comprobarla
description: Qué ocurre cuando tus consultas DNS salen fuera del túnel VPN, por qué HTTPS no las oculta y cómo probar tu conexión gratis.
category: threats
slug: que-es-una-fuga-dns
en_slug: what-is-dns-leak
related: [que-es-veritas-shield, que-es-una-fuga-webrtc, que-es-un-kill-switch-vpn]
updated: 2026-12-21
lede: Una fuga DNS ocurre cuando tu tráfico web viaja cifrado por una VPN, pero las búsquedas de nombres de dominio siguen saliendo hacia el resolutor de tu proveedor de internet o de la red Wi-Fi local.
---

## Cómo sucede una fuga DNS

Antes de abrir cualquier página, tu sistema operativo pregunta a un servidor DNS qué dirección IP corresponde a ese nombre de dominio. Incluso si la página usa HTTPS, esa consulta inicial puede viajar fuera del túnel VPN si el sistema conserva el servidor DNS de tu proveedor (ISP) o usa una interfaz paralela.

Cuando eso pasa, quien opera ese resolutor puede ver cada dominio que consultas, aunque el contenido de las páginas siga cifrado.

## Cómo comprobar si tienes una fuga DNS

1. Sin la VPN conectada, ejecuta nuestra [prueba gratuita de fugas DNS](/es/check/dns) y anota qué resolutores aparecen (normalmente los de tu proveedor o un resolutor público que hayas configurado).
2. Conéctate a tu VPN y vuelve a ejecutar la prueba.
3. Si los resolutores de tu proveedor local siguen apareciendo, tus consultas DNS se están escapando fuera del túnel.

Un resultado vacío en la prueba significa que un bloqueador o una regla estricta impidió la sonda — nunca debe interpretarse como un aprobado automático.

## Qué hace VeritasVPN para evitar fugas DNS

En VeritasVPN, los clientes de Android y Linux envían el DNS por dentro del túnel WireGuard hacia nuestra puerta de enlace interna (`10.0.0.1`) protegida por [Veritas Shield](/es/learn/que-es-veritas-shield), y las consultas permitidas salen cifradas por DNS-over-HTTPS. Además, se bloquea el DNS común, DNS-over-TLS y los resolutores DoH públicos más conocidos para que las apps no esquiven el túnel fácilmente.

## Qué no resuelve por sí solo

Si configuras manualmente un servidor DoH poco común dentro de un navegador, esa app podría enviar sus consultas allí. Y recuerda: proteger el DNS evita que el Wi-Fi o el ISP lean los nombres de dominio, pero no reemplaza las buenas prácticas frente a cookies o inicios de sesión en el navegador.
