---
title: ¿Puede una VPN ver tu historial?
description: Qué pueden observar los operadores de VPN por diseño y cómo leer las promesas sobre registros sin hacerse ilusiones.
category: threats
slug: puede-una-vpn-ver-tu-historial
en_slug: can-vpn-see-your-history
related: [politica-sin-registros-vpn, que-es-una-vpn, puede-tu-proveedor-ver-el-trafico-vpn]
updated: 2026-12-24
lede: El tráfico que entra en una VPN se descifra en el servidor del proveedor antes de salir a internet, así que el operador puede ver mucho, salvo que reduzca los datos a propósito.
---

## La física de la salida

Tu túnel termina en el servidor VPN. Para reenviar los paquetes, el servidor maneja los **destinos internos**. Un proveedor *podría* registrar cada host, cada hora y cada cantidad de bytes. Que lo *haga* o no es una decisión de política e ingeniería, no una ley de la criptografía.

## Qué debería significar «sin registros»

Los productos claros definen:

- Qué se guarda (facturación de la cuenta, ancho de banda agregado, nada sobre destinos…)
- Durante cuánto tiempo se guarda
- Cómo se maneja el DNS

Un vago «nos tomamos la privacidad en serio» no es una medida de protección. Lee [la política sin registros en una VPN](/es/learn/politica-sin-registros-vpn).

## DNS hacia terceros

Si la VPN reenvía el DNS a terceros (algo común), esos resolutores ven los nombres de dominio de las consultas que responden, aunque la propia VPN no guarde registros de consultas. VeritasVPN documenta este equilibrio en sus materiales de privacidad y en las explicaciones de Veritas Shield.

## Confía, pero verifica

- Prefiere clientes con código disponible y declaraciones honestas sobre la jurisdicción.
- Prefiere pagos que reduzcan el vínculo con tu identidad cuando eso te importe.
- Recuerda que las cuentas, los navegadores y las apps crean historial fuera de la VPN.

Una VPN traslada la confianza; no la elimina.
