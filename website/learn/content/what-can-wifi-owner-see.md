---
title: What a Wi-Fi owner can and cannot see
description: What the person who runs a Wi-Fi network can observe, what stays hidden, and what a VPN moves rather than erases.
category: threats
slug: what-can-wifi-owner-see
related: [is-public-wifi-safe, how-to-secure-your-wifi, vpn-logging-explained, what-is-dns-leak]
updated: 2026-12-09
lede: The network operator sees metadata about your connection. They do not get a window into every app, and a website cannot list the other devices in the room.
---

## Who this is about

"Wi-Fi owner" here means whoever runs the access point and, on the way out, the ISP that carries the traffic. A café, a hotel, a school, or the admin of your own router. It is not a claim about every stranger sitting nearby unless the network is open. For that risk, read [is public Wi-Fi safe?](/learn/is-public-wifi-safe.html). For locking down a network you administer, read [how to secure your Wi-Fi](/learn/how-to-secure-your-wifi.html). This page does not repeat those steps.

## What they can see

- **That you joined**, and roughly how much data you move and when
- **Destination addresses** of connections that are not inside a VPN tunnel
- **The site name**, often, because TLS still sends the server name (SNI) in plain text unless the browser uses Encrypted Client Hello
- **DNS lookups**, when the resolver speaks plain DNS. An ISP resolver is likely in that category. A public resolver may be encrypted, depending on the device. "Likely" is the honest word
- **The address your traffic uses** once it leaves the network, which sites on that path can also see

## What they cannot see

- The contents of an HTTPS page
- Your Wi-Fi name, from a website. This site cannot read it
- A list of other devices, or the router's logs. Those stay on hardware this page cannot open
- What you typed inside an encrypted app, beyond the fact that a connection happened

## What a VPN changes

A VPN moves much of that view from the Wi-Fi operator to the VPN operator. The café sees a tunnel to the VPN server. The VPN server sees the traffic the tunnel carries, within the limits of what that provider actually logs. Read [VPN logging explained](/learn/vpn-logging-explained.html) and the [privacy policy](/privacy.html) instead of a slogan.

VeritasVPN has one live exit, in Paraguay. Connecting does not place you in another country. This article does not claim that any particular site behaves a certain way over the tunnel.

## Check this connection

[What does this Wi-Fi know about you?](/check/wifi.html) runs the checks this site already has: address, resolvers, WebRTC, and whether this request sent the site name in plain text. Connect and run it again if you want a before-and-after. It is a snapshot, not a full guarantee.

En español: [qué puede ver quien controla el Wi-Fi](/es/learn/what-can-wifi-owner-see.html).
