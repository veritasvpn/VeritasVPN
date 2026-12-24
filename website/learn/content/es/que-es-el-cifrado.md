---
title: ¿Qué es el cifrado?
description: Confidencialidad, integridad y autenticidad, sin las palabras de moda que ocultan los matices.
category: basics
slug: que-es-el-cifrado
en_slug: what-is-encryption
related: [como-funciona-una-vpn, que-es-wireguard, politica-sin-registros-vpn]
updated: 2026-12-24
lede: El cifrado transforma los datos para que solo quienes tienen las claves correctas puedan leerlos o verificarlos, y así protege el tráfico en tránsito y los archivos almacenados.
---

## Tres propiedades que se suelen confundir

- **Confidencialidad**: quien está fuera no puede leer el contenido.
- **Integridad**: cualquier manipulación se puede detectar.
- **Autenticidad**: sabes con quién estás hablando (dentro del modelo de confianza).

TLS en tu navegador y los túneles VPN modernos buscan las tres en los tramos que cubren.

## Simétrico frente a clave pública

- Los algoritmos **simétricos** usan la misma clave para cifrar y descifrar (rápidos para grandes volúmenes de datos).
- La criptografía de **clave pública** usa pares de claves para establecer confianza y compartir secretos sin una contraseña previa en cada paquete.

Las VPN suelen usar apretones de manos de clave pública y luego cifrado simétrico para el flujo de datos.

## Lo que el cifrado no arregla por arte de magia

Los canales cifrados todavía pueden filtrar **metadatos de tiempo, tamaño y destino** a algunos observadores. Los extremos (apps, cuentas, malware) pueden delatarte después del descifrado. Una VPN cifra el camino hasta su servidor; no cifra todo internet más allá de ese servidor.

## Algoritmos frente a marketing

«Grado militar» no es una especificación. Prefiere protocolos con nombre y revisados (WireGuard, TLS 1.3) y una gestión de claves clara, antes que adjetivos. VeritasVPN usa WireGuard para el túnel; ver [¿Qué es WireGuard?](/es/learn/que-es-wireguard).
