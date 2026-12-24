---
title: ¿Cómo funciona una VPN?
description: Un recorrido paso a paso por los túneles, el cifrado, los apretones de manos y cómo sale el tráfico a internet.
category: basics
slug: como-funciona-una-vpn
en_slug: how-does-a-vpn-work
related: [que-es-una-vpn, que-es-wireguard, que-es-un-kill-switch-vpn]
updated: 2026-12-24
lede: Tu dispositivo y un servidor VPN acuerdan claves, encapsulan los paquetes dentro de un túnel cifrado y luego el servidor los reenvía a internet abierto.
---

## El camino corto

1. Te autenticas (cuenta, clave o credencial del dispositivo).
2. Tu cliente y el servidor hacen un **apretón de manos** (handshake) y derivan claves de sesión.
3. Tu sistema operativo envía el tráfico seleccionado a una interfaz de red virtual.
4. Los paquetes se **cifran y encapsulan** hacia el punto público del servidor VPN.
5. El servidor los descifra, aplica su política (DNS, cortafuegos, ancho de banda) y **reenvía** el tráfico a los destinos.
6. Las respuestas vuelven por el mismo túnel.

## Apretón de manos y claves

Los protocolos modernos como [WireGuard](/es/learn/que-es-wireguard) usan criptografía de clave pública para que cada lado demuestre su identidad sin enviar una contraseña permanente en cada paquete. Después del apretón de manos, las claves simétricas cifran el tráfico de forma eficiente.

Si las claves o los registros de pares son incorrectos, el túnel simplemente no deja pasar tráfico; es preferible que falle de forma cerrada (ver [kill switch](/es/learn/que-es-un-kill-switch-vpn)).

## Encapsulación

Imagina tu paquete IP original como una carta. La VPN mete esa carta dentro de un sobre cerrado dirigido al servidor VPN. Quien observa tu red local ve sobres hacia la IP y el puerto de la VPN (en WireGuard, normalmente UDP), no cada destino interno en texto claro.

## Salida y camino de vuelta

En el servidor se abre el sobre. El paquete interno sale por la conexión del proveedor con **traducción de direcciones de red** (NAT) en la mayoría de los servicios de consumo, así que los destinos ven la dirección de la VPN. El tráfico de respuesta se redirige de vuelta a tu túnel.

## DNS dentro del túnel

Mientras estás conectado, las búsquedas de nombres también deberían pasar por el resolutor del proveedor; si no, puedes sufrir una [fuga DNS](/es/learn/que-es-una-fuga-dns). VeritasVPN asigna una puerta de enlace DNS dentro del túnel y bloquea las evasiones comunes para sus pares.

## Fallos que conviene conocer

- **Túnel activo, DNS por otro lado**: los sitios cargan, pero los resolutores siguen viendo las consultas.
- **Evasión por IPv6 o WebRTC**: algunas apps salen fuera del túnel; compruébalo con la [prueba de fugas de VPN](/es/check/vpn).
- **Túnel dividido**: parte del tráfico se salta la VPN a propósito; ver [túnel dividido](/es/learn/que-es-el-tunel-dividido).

Entender el camino hace más fácil evaluar las promesas de marketing y confiar en los productos honestos.
