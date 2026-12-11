---
title: Qué puede y qué no puede ver el dueño de un Wi-Fi
description: Qué puede leer quien opera la red, qué cambian HTTPS y una VPN, y qué no puede saber la prueba de este sitio.
category: threats
slug: what-can-wifi-owner-see
related: [is-public-wifi-safe, how-to-secure-your-wifi, vpn-logging-explained]
updated: 2026-12-09
lede: El dueño del Wi-Fi, o el proveedor que está detrás, ve una parte de la conexión. No la ve toda. Esta página traza ese límite sin repetir la guía del café ni la del router de casa.
---

## Quién es "el dueño del Wi-Fi"

Es quien transporta los paquetes: el hotspot de un café, un hotel, el router de una casa o el proveedor de ese enlace. No es lo mismo que los sitios que abres. Esos sitios ven otras cosas, como el idioma del navegador y el tamaño de la pantalla. La [prueba de Wi-Fi](/es/check/wifi) separa las dos.

Para el riesgo extra de una red compartida, lee [¿Es seguro el Wi-Fi público?](/learn/is-public-wifi-safe). Si administras el router, lee [Cómo proteger tu Wi-Fi](/learn/how-to-secure-your-wifi). Este artículo no repite esos pasos. Esas dos guías siguen en inglés.

## Qué pueden ver

- Las direcciones con las que habla tu dispositivo, más los tiempos y cuántos datos se mueven
- El nombre del sitio, cuando el saludo TLS lo manda en texto plano (SNI). El contenido de la página sigue cifrado
- Las consultas DNS, cuando el resolver habla DNS en claro y ellos pueden leerlo. El resolver del proveedor suele funcionar así. Un resolver público puede ir cifrado. "Puede" es la palabra honesta
- Que hay una VPN, porque el tráfico es un túnel hacia el servidor de la VPN, con la dirección de ese servidor y el volumen del túnel
- Los dispositivos que se unen a una red que ellos operan. Los teléfonos suelen aleatorizar la dirección de hardware. Este sitio no puede ver esa lista

## Qué no pueden ver

- Contraseñas, mensajes y el contenido de una página HTTPS
- Consultas que de verdad van cifradas hacia un resolver que ellos no operan. Igual pueden ver que se contactó un resolver
- El nombre de cada sitio, si el navegador y el sitio usan Client Hello cifrado. Eso no es universal, y este sitio no lo afirma para el resto de tus visitas
- Lo que haces dentro del túnel de una VPN, más allá de la dirección del servidor, los tiempos y la cantidad de datos
- Una dirección de calle precisa a partir solo de la señal Wi-Fi. La ubicación por IP es aproximada

## Qué cambia una VPN

Una VPN traslada lo que el dueño del Wi-Fi podía ver hacia el proveedor de la VPN. No borra el hecho de que una red transportó un túnel. Lee [qué significa el registro de una VPN](/learn/vpn-logging-explained) y la [política de privacidad](/privacy) para ver qué dice VeritasVPN que guarda.

VeritasVPN tiene una salida, en Paraguay. Conectarte no abre el catálogo de otro país, y este artículo no afirma que cubra todas las aplicaciones.

## Qué no puede saber nuestra prueba

[¿Qué puede saber esta red Wi-Fi?](/es/check/wifi) lee este navegador y esta conexión. No puede saber el nombre de la red, quién más está conectado, ni qué registró el router. Esos registros, si existen, se quedan en equipos que esta página no ve.
