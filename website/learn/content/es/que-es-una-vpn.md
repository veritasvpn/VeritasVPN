---
title: ¿Qué es una VPN?
description: Una explicación sencilla de las redes privadas virtuales, qué protegen y qué no.
category: basics
slug: que-es-una-vpn
en_slug: what-is-a-vpn
related: [como-funciona-una-vpn, vpn-vs-proxy, puede-una-vpn-ver-tu-historial]
updated: 2026-12-24
lede: Una VPN cifra tu tráfico entre tu dispositivo y un servidor remoto, de modo que las redes que hay entre tú y ese servidor no pueden leerlo ni alterarlo fácilmente.
---

## En una frase

Una **red privada virtual (VPN)** crea un túnel cifrado desde tu dispositivo hasta un servidor que tú eliges. Las apps y los sitios web ven entonces la dirección de ese servidor en lugar de la IP pública de tu red de casa o de la cafetería, y a otras personas en el mismo Wi-Fi o a tu proveedor de internet les resulta más difícil inspeccionar el camino entre tú y la VPN.

## Qué problema resuelve

En una red abierta (tu proveedor de casa, el Wi-Fi de un hotel, los datos móviles), muchas partes pueden observar **metadatos** de tu tráfico: con qué IP hablas, cuándo y cuántos datos mueves. En redes inseguras, además, alguien podría intentar interceptar sesiones sin cifrar.

Una VPN no te vuelve invisible. **Traslada el punto de confianza**: en lugar de confiar en cada salto desde tu portátil hasta internet, confías en la salida del proveedor de VPN mientras dura la sesión.

## Qué cambia normalmente una VPN

- **Cifrado en el primer salto**: el tráfico hacia el servidor VPN va envuelto, así que quien observa la red local ve un túnel y no cada nombre de dominio de destino en texto claro (con matices importantes sobre el [DNS](/es/learn/que-es-dns)).
- **La IP que ven los sitios**: los destinos normalmente ven la IP de salida de la VPN, no la que te asignó tu proveedor. Puedes comprobarlo con la [prueba de IP pública](/es/check/ip).
- **Enrutamiento**: tu dispositivo envía el tráfico correspondiente a la interfaz del túnel (por ejemplo, WireGuard) en lugar de sacarlo directamente por tu puerta de enlace predeterminada.

## Qué no hace una VPN

- No impide que los sitios web te rastreen con cookies, cuentas o la huella digital del navegador.
- No te vuelve anónimo automáticamente como el diseño de varios saltos de Tor (ver [VPN vs Tor](/es/learn/vpn-vs-tor)).
- No cifra el tráfico **después** de que sale del servidor VPN hacia el destino (HTTPS sigue siendo importante).
- No puede ocultar el tráfico al propio operador de la VPN; ver [¿Puede una VPN ver tu historial?](/es/learn/puede-una-vpn-ver-tu-historial).

## Tipos de los que oirás hablar

- **VPN de privacidad para consumidores**: apps que te conectan a servidores del proveedor (lo que es VeritasVPN).
- **VPN corporativas o de acceso remoto**: conectan a empleados con la red de una empresa.
- **VPN sitio a sitio**: unen dos redes de forma permanente.

La idea general es la misma; los modelos de amenaza son distintos.

## Cómo se relaciona con VeritasVPN

VeritasVPN es una VPN de consumo basada en WireGuard, con salida en Paraguay y Veritas Shield siempre activo mientras estás conectado. Documentamos los límites abiertamente (un solo nodo activo hoy, código disponible bajo licencia BSL) en lugar de prometer «anonimato de grado militar».

Si quieres dar el siguiente paso después de entender el concepto, [descarga los clientes](/es/downloads) o [haz una comprobación de privacidad](/es/check/) de tu conexión actual.
