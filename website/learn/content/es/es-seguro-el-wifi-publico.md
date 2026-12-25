---
title: ¿Es seguro el Wi-Fi público? Riesgos reales y cómo protegerte
description: Qué puede ver un Wi-Fi de café, hotel o aeropuerto, qué protege HTTPS hoy y cuándo conviene usar una VPN con seguridad DNS.
category: threats
slug: es-seguro-el-wifi-publico
en_slug: is-public-wifi-safe
related: [what-can-wifi-owner-see, que-es-una-fuga-dns, que-es-veritas-shield]
updated: 2026-12-21
lede: El Wi-Fi público ya no es tan frágil como hace diez años gracias a HTTPS, pero el operador de la red y otros equipos en el mismo enlace todavía pueden ver más de lo que imaginas.
---

## Qué protege HTTPS — y qué deja visible

Cuando visitas un sitio con HTTPS, el contenido de la página, tus contraseñas y tus mensajes viajan cifrados. El dueño del café no puede leer tu correo ni tus formularios bancarios.

Sin embargo, sin una VPN, la red Wi-Fi todavía puede observar:

- **Consultas DNS en claro**, si tu dispositivo usa el resolutor del router.
- **Nombres de dominio en el saludo TLS (SNI)**, que indican a qué servidor te conectas.
- **Metadatos de tráfico**: direcciones IP de destino, horarios y volumen de datos.
- **Portales cautivos falsos o redes gemelas (evil twin)** con un nombre idéntico al del aeropuerto o hotel.

## Comprueba qué ve tu Wi-Fi ahora mismo

Ejecuta nuestra [prueba de privacidad Wi-Fi](/es/check/wifi) para separar lo que ve el operador de la red de lo que ven los sitios web que abres.

## Pasos prácticos en redes compartidas

1. **Activa una VPN de túnel completo** antes de trabajar o iniciar sesiones sensibles: cifra el tráfico hasta el servidor de salida y oculta tus destinos al router local.
2. **Usa DNS cifrado dentro del túnel** como [Veritas Shield](/es/learn/que-es-veritas-shield) para evitar que el Wi-Fi lea o manipule consultas DNS.
3. **Desactiva la conexión automática a redes abiertas** y evita compartir archivos en red local cuando estés fuera de casa.
4. **Activa el kill switch** para que tu tráfico no caiga a la red abierta si el túnel se interrumpe.

Antes de un viaje, la [lista para preparar tu VPN antes de viajar](/es/check/preparar-viaje) repasa el Wi-Fi de hoteles y aeropuertos, las redes que bloquean las VPN, la banca y el streaming.
