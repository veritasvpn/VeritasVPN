---
title: What a Wi-Fi owner can and cannot see
description: What the network operator can read from a connection, what HTTPS and a VPN change, and what the check on this site cannot know.
category: threats
slug: what-can-wifi-owner-see
related: [is-public-wifi-safe, how-to-secure-your-wifi, vpn-logging-explained]
updated: 2026-12-09
lede: The Wi-Fi owner, or the ISP behind that network, sees part of a connection. They do not see all of it. This page draws that line without repeating the café-safety or home-router guides.
---

## Who "the Wi-Fi owner" is

It is whoever carries the packets: a café hotspot, a hotel, a home router, or the ISP that link uses. They are not the websites you open. Those sites see other things, such as your browser language and screen size. The [Wi-Fi check](/check/wifi) separates the two.

For the extra risk on a shared café network, read [Is public Wi-Fi safe?](/learn/is-public-wifi-safe). For a router you administer, read [How to secure your Wi-Fi](/learn/how-to-secure-your-wifi). This article does not repeat those steps.

## What they can see

- The addresses your device talks to, plus timing and how much data moves
- The site name, when the TLS handshake sends it in plaintext (SNI). Page contents stay encrypted
- DNS lookups, when the resolver speaks plain DNS they can read. An ISP resolver often works that way. A public resolver may be encrypted. "May" is the honest word
- That a VPN is in use, because the traffic is a tunnel to the VPN server, with that server's address and the volume of the tunnel
- Devices that join a network they operate. Phones often randomize the hardware address. This site cannot see that list

## What they cannot see

- Passwords, messages, and page contents on an HTTPS site
- Lookups that really are encrypted to a resolver they do not operate. They may still see that a resolver was contacted
- The name of every site, if the browser and the site both use Encrypted Client Hello. That is not universal, and this site does not claim it for your other visits
- What you do inside a VPN tunnel, beyond the VPN server's address, the timing, and the amount of data
- A precise street address from the Wi-Fi signal alone. An IP location is approximate

## What a VPN changes

A VPN moves what the Wi-Fi owner could see to the VPN provider. It does not erase the fact that a network carried a tunnel. Read [VPN logging explained](/learn/vpn-logging-explained) and the [privacy policy](/privacy) for what VeritasVPN says it stores.

VeritasVPN has one exit, in Paraguay. Connecting does not unlock another country's library, and this article does not claim that every app is covered.

## What our check cannot know

[What does this Wi-Fi know?](/check/wifi) reads this browser and this connection. It cannot know the Wi-Fi name, who else is on the network, or what the router logged. Those records, if they exist, stay on equipment this page cannot see.
