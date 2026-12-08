import { describe, expect, it } from "vitest";
import appSource from "./App.tsx?raw";
import {
  GRACE_MS,
  HARD_POLLS,
  advanceServiceHealth,
  buildCard,
  connectTapLineFor,
  followupFor,
  initialHealthTrack,
  parseServiceReading,
  pinServiceHealth,
  serviceAttentionClass,
  serviceHeldFromProtected,
  trayToggleAction,
  trayToggleLabel,
  unavailableTunnelMessage,
  userFacingServiceLines,
  type HealthTrack,
  type ServiceReading,
} from "./serviceHealth";

const READINGS: ServiceReading[] = [
  "ok",
  "starting",
  "stopped",
  "disabled",
  "missing",
  "denied",
  "unresponsive",
];

function step(track: HealthTrack, reading: ServiceReading, nowMs: number, protectedNow = false) {
  return advanceServiceHealth(track, reading, nowMs, protectedNow);
}

describe("service health gate", () => {
  it("shows a clean stop only on the second poll", () => {
    let view = step(initialHealthTrack(0), "ok", 0);
    view = step(view.track, "stopped", 5_000, true);
    expect(view.card).toBeNull();
    expect(view.degraded).toBe(true);
    view = step(view.track, "stopped", 10_000, true);
    expect(view.card?.reading).toBe("stopped");
    expect(view.card?.holdProtected).toBe(true);
    expect(view.card?.actionLabel).toBe("Restart VPN service");
  });

  it("keeps the peer and never connects or switches mode", () => {
    let track = initialHealthTrack(0);
    for (const reading of READINGS) {
      const view = step(track, reading, GRACE_MS + HARD_POLLS * 5_000, true);
      expect(view.autoConnect).toBe(false);
      expect(view.switchMode).toBe(false);
      expect(view.revokePeer).toBe(false);
      track = view.track;
    }
  });

  it("hides starting and unresponsive through the recovery grace", () => {
    for (const reading of ["starting", "unresponsive"] as const) {
      let view = step(initialHealthTrack(0), "ok", 0);
      view = step(view.track, reading, 5_000, true);
      expect(view.card).toBeNull();
      view = step(view.track, reading, 5_000 + GRACE_MS - 1, true);
      expect(view.card).toBeNull();
      view = step(view.track, reading, 5_000 + GRACE_MS, true);
      expect(view.card?.reading).toBe(reading);
    }
  });

  it("does not flash stopped while the app is still opening at login", () => {
    let view = step(initialHealthTrack(0), "stopped", 1_000);
    expect(view.card).toBeNull();
    view = step(view.track, "stopped", 6_000);
    expect(view.card).toBeNull();
    view = step(view.track, "stopped", GRACE_MS);
    expect(view.card?.reading).toBe("stopped");
    expect(view.card?.holdProtected).toBe(false);
  });

  it("shows disabled, missing, and denied after two polls, including at login", () => {
    for (const reading of ["disabled", "missing", "denied"] as const) {
      let view = step(initialHealthTrack(0), reading, 1_000);
      expect(view.card).toBeNull();
      view = step(view.track, reading, 6_000);
      expect(view.card?.reading).toBe(reading);
    }
  });

  it("clears the card as soon as the service answers", () => {
    let view = step(initialHealthTrack(0), "ok", 0);
    view = step(view.track, "stopped", 5_000, true);
    view = step(view.track, "stopped", 10_000, true);
    expect(view.card).not.toBeNull();
    view = step(view.track, "ok", 15_000, true);
    expect(view.card).toBeNull();
    expect(view.degraded).toBe(false);
    expect(view.track.heldFromProtected).toBe(false);
    expect(view.track.seenOk).toBe(true);
  });

  it("resets the stop count when the reading changes", () => {
    let view = step(initialHealthTrack(0), "ok", 0);
    view = step(view.track, "stopped", 5_000);
    view = step(view.track, "disabled", 10_000);
    expect(view.card).toBeNull();
    view = step(view.track, "disabled", 15_000);
    expect(view.card?.reading).toBe("disabled");
  });

  it("shows the card immediately when Connect is tapped", () => {
    const view = pinServiceHealth(initialHealthTrack(0), "stopped", 1_000, false);
    expect(view.card?.reading).toBe("stopped");
    expect(view.autoConnect).toBe(false);
    const next = step(view.track, "starting", 2_000, false);
    expect(next.card?.reading).toBe("starting");
    expect(next.card?.actionLabel).toBeNull();
  });

  it("remembers that the window was Protected until the service is back", () => {
    let view = step(initialHealthTrack(0), "ok", 0, true);
    view = step(view.track, "unresponsive", 5_000, true);
    view = step(view.track, "unresponsive", 5_000 + GRACE_MS, false);
    expect(view.card?.holdProtected).toBe(true);
    expect(view.card?.internet).toMatch(/leftover VeritasVPN network settings/);
    expect(view.revokePeer).toBe(false);
  });

  it("uses the softer internet line when the window was not Protected", () => {
    let view = step(initialHealthTrack(0), "ok", 0, false);
    view = step(view.track, "stopped", 5_000, false);
    view = step(view.track, "stopped", 10_000, false);
    expect(view.card?.internet).toBe("If your internet isn't working, tap Restore internet.");
    expect(view.card?.holdProtected).toBe(false);
    expect(view.card?.restoreLabel).toBe("Restore internet");
  });

  it("ignores an answer it does not understand", () => {
    expect(parseServiceReading("error 5")).toBe("ok");
    expect(parseServiceReading("")).toBe("ok");
    expect(parseServiceReading("STOPPED")).toBe("stopped");
  });
});

describe("service health copy", () => {
  it("stays in plain words", () => {
    for (const line of userFacingServiceLines()) {
      expect(line, line).not.toMatch(/\d/);
      expect(line.toLowerCase(), line).not.toContain("error");
      expect(line.toLowerCase(), line).not.toContain("os error");
    }
    expect(followupFor("restart", "declined")).toBe(
      "Windows didn't give permission. Tap Restart VPN service to try again.",
    );
    expect(followupFor("restart", "failed")).toBe(
      "Couldn't restart the service. Run the VeritasVPN installer again to repair it.",
    );
  });

  it("does not tell a Windows user that WireGuard is unavailable", () => {
    for (const reading of READINGS) {
      expect(reading).toBeTruthy();
      expect(unavailableTunnelMessage("windows")).not.toContain("WireGuard is unavailable");
    }
    expect(unavailableTunnelMessage("linux")).toBe("WireGuard is unavailable in this build.");
    expect(appSource).not.toContain("WireGuard is unavailable");
  });
});

describe("Connect tap feedback", () => {
  it("has one plain line for every reading except ok", () => {
    expect(connectTapLineFor("stopped")).toBe(
      "You tapped Connect. VeritasVPN can't connect until the VPN service is running again.",
    );
    expect(connectTapLineFor("disabled")).toBe(
      "You tapped Connect. VeritasVPN can't connect until the VPN service is turned on again.",
    );
    expect(connectTapLineFor("missing")).toBe(
      "You tapped Connect. VeritasVPN can't connect until it is repaired with the installer.",
    );
    expect(connectTapLineFor("denied")).toBe(
      "You tapped Connect. VeritasVPN can't connect from this Windows account.",
    );
    expect(connectTapLineFor("starting")).toBe(
      "You tapped Connect. The VPN service is still starting. Try again in a moment.",
    );
    expect(connectTapLineFor("unresponsive")).toBe(
      "You tapped Connect. The VeritasVPN service isn't responding yet. Try again in a moment.",
    );
    expect(connectTapLineFor("ok")).toBeNull();
    const lines = READINGS.map((reading) => connectTapLineFor(reading)).filter((line) => line !== null);
    expect(new Set(lines).size).toBe(6);
  });

  it("lists every tap line in the plain-words check", () => {
    const shown = userFacingServiceLines();
    for (const reading of READINGS) {
      const line = connectTapLineFor(reading);
      if (line) expect(shown).toContain(line);
    }
    for (const line of shown) {
      expect(line, line).not.toMatch(/\d/);
      expect(line.toLowerCase(), line).not.toContain("error");
    }
  });

  it("shows the card on the first bad reading and clears it when the service answers", () => {
    let view = pinServiceHealth(initialHealthTrack(0), "stopped", 1_000, false);
    expect(view.card?.reading).toBe("stopped");
    expect(view.track.pinned).toBe(true);
    expect(view.autoConnect).toBe(false);
    expect(view.switchMode).toBe(false);
    view = step(view.track, "ok", 6_000, false);
    expect(view.card).toBeNull();
    expect(view.degraded).toBe(false);
    expect(view.track.pinned).toBe(false);
  });

  it("alternates two pulse classes so each tap restarts the animation", () => {
    expect(serviceAttentionClass(0)).toBe("");
    expect(serviceAttentionClass(1)).toBe("is-attention-a");
    expect(serviceAttentionClass(2)).toBe("is-attention-b");
    expect(serviceAttentionClass(3)).toBe("is-attention-a");
  });
});

describe("Connect tap feedback wiring", () => {
  const between = (from: string, to: string) => {
    const start = appSource.indexOf(from);
    expect(start, from).toBeGreaterThanOrEqual(0);
    const end = appSource.indexOf(to, start + from.length);
    expect(end, to).toBeGreaterThan(start);
    return appSource.slice(start, end);
  };

  it("lets the Reconnecting circle give feedback instead of going inert", () => {
    expect(appSource).toMatch(/const onClick = serviceHold\s*\?\s*onServiceBlockedTap/);
    expect(appSource).not.toMatch(/const onClick = serviceHold \|\|/);
    expect(appSource).toContain("feedbackOnly={serviceHold}");
  });

  it("never connects or disconnects from the feedback-only tap", () => {
    expect(appSource).toContain("onServiceBlockedTap={() => { void blockIfServiceDown(true); }}");
    const tap = appSource.match(/onServiceBlockedTap=\{[^\n]*\}/)?.[0] ?? "";
    expect(tap).not.toMatch(/handleConnect|handleDisconnect|connectVpn/);
  });

  it("counts a Connect tap in handleConnect, and never a background reconnect", () => {
    const handle = between("const handleConnect = useCallback(", "handleConnectRef.current = handleConnect;");
    expect(handle).toContain("blockIfServiceDown(true)");
    expect(handle).toContain("noteConnectTap()");
    const reconnect = between("const attemptReconnect = useCallback(", "attemptReconnectRef.current = attemptReconnect;");
    expect(reconnect).not.toContain("blockIfServiceDown(true)");
    expect(reconnect).not.toContain("noteConnectTap");
    expect(appSource).toContain("blockIfServiceDown(!opts?.isReconnect)");
  });

  it("shows the line in the card and clears it with the card", () => {
    expect(appSource).toContain("serviceAttentionClass(serviceAttention)");
    expect(appSource).toContain("connectTapLineFor(shownServiceCard.reading)");
    expect(appSource).toContain('className="service-health-tap"');
    const tick = between("if (!view.degraded) {", "void tick();");
    expect(tick).toContain("setServiceAttention(0)");
    expect(tick).toContain("setServiceTapNoted(false)");
  });

  it("does not switch Direct or Stealth or pick a network from a tap", () => {
    const tapState = between("const noteConnectTap = useCallback(", "const connectVpn = useCallback(");
    expect(tapState).not.toMatch(/stealthModeRef|writeStealthChoice|applyStealthNow|setTransport|handleConnect/);
  });
});

describe("tray toggle while the service is down", () => {
  it("knows when the card holds a Protected window", () => {
    expect(serviceHeldFromProtected(null)).toBe(false);
    expect(serviceHeldFromProtected(buildCard("stopped", false))).toBe(false);
    for (const reading of ["stopped", "disabled", "missing", "denied", "starting", "unresponsive"] as const) {
      expect(serviceHeldFromProtected(buildCard(reading, true)), reading).toBe(true);
    }
  });

  it("only points at the card in the held state, and never disconnects there", () => {
    expect(trayToggleAction(false, false)).toBe("connect");
    expect(trayToggleAction(true, false)).toBe("disconnect");
    expect(trayToggleAction(true, true)).toBe("service-feedback");
    expect(trayToggleAction(false, true)).toBe("service-feedback");
  });

  it("labels the item Connect unless it can really disconnect", () => {
    expect(trayToggleLabel(false, false)).toBe("Connect");
    expect(trayToggleLabel(true, false)).toBe("Disconnect");
    expect(trayToggleLabel(true, true)).toBe("Connect");
    expect(trayToggleLabel(false, true)).toBe("Connect");
    for (const connected of [true, false]) {
      for (const held of [true, false]) {
        const label = trayToggleLabel(connected, held);
        expect(label === "Disconnect", `${connected}/${held}`).toBe(trayToggleAction(connected, held) === "disconnect");
      }
    }
  });
});

describe("hero and tray wiring while the service is down", () => {
  const between = (from: string, to: string) => {
    const start = appSource.indexOf(from);
    expect(start, from).toBeGreaterThanOrEqual(0);
    const end = appSource.indexOf(to, start + from.length);
    expect(end, to).toBeGreaterThan(start);
    return appSource.slice(start, end);
  };

  it("shows Not connected, not Reconnecting, when the service holds a Protected window", () => {
    expect(appSource).toMatch(/const phase: HeroPhase = serviceHold\s*\?\s*"ready"/);
    const stage = between("function HomeStage(", "function App()");
    expect(stage).not.toMatch(/serviceHold\s*\?\s*\(\s*<p className="home-kicker is-connecting">Reconnecting/);
    expect(stage).toMatch(/\(connected \|\| connecting\) && !serviceHold/);
    // A real network-change reconnect keeps both of its texts.
    expect(stage).toContain('reconnectHold ? "Reconnecting…" : copy.title');
    expect(stage).toContain("The network changed. The VPN will reconnect on its own.");
    expect(stage).toMatch(/serviceHold && \/\^reconnecting\/i\.test\(statusMsg\)/);
  });

  it("routes the tray through the click-time decision and never disconnects from feedback", () => {
    const listener = between('listen("tray-toggle"', "if (cancel) stop();");
    expect(listener).toContain("trayToggleAction(connectedRef.current, serviceHeldRef.current)");
    const feedback = listener
      .slice(listener.indexOf('action === "service-feedback"'), listener.indexOf("return;"))
      .replace(/\/\/.*$/gm, "");
    expect(feedback).toContain("blockIfServiceDownRef.current(true)");
    expect(feedback).not.toMatch(/handleConnect|handleDisconnect|connectVpn|Stealth/);
    expect(listener).toContain('if (action === "disconnect") void handleDisconnectRef.current();');
  });

  it("tells the shell about the held state, and closing to the tray still follows connected only", () => {
    expect(appSource).toContain('invoke("set_tray_service_hold", { held: serviceHeld })');
    expect(appSource).toContain('invoke("set_session_resident", { connected })');
    expect(appSource).toContain("id={SERVICE_CARD_ID}");
  });
});
