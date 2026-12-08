// Windows service health for the desktop window. Linux and Android never
// call this. The classifier lives in Rust; this module only decides when a
// reading is worth showing, and the words on the card.

export const SERVICE_POLL_MS = 5_000;
/** Two polls in a row before a stable outage is shown. */
export const HARD_POLLS = 2;
/**
 * Covers the service recovery delays (1s, then 5s, then 30s) and the
 * moment the app and the service both start at login.
 */
export const GRACE_MS = 45_000;

export type ServiceReading =
  | "ok"
  | "starting"
  | "stopped"
  | "disabled"
  | "missing"
  | "denied"
  | "unresponsive";

const READINGS: readonly ServiceReading[] = [
  "ok",
  "starting",
  "stopped",
  "disabled",
  "missing",
  "denied",
  "unresponsive",
];

export type ServiceAction = "restart" | "enable";

export type ServiceCard = {
  reading: Exclude<ServiceReading, "ok">;
  body: string;
  action: ServiceAction | null;
  actionLabel: string | null;
  permissionHint: string | null;
  internet: string | null;
  restore: boolean;
  restoreLabel: string | null;
  /** The window was Protected. The hero leaves that look. The peer stays. */
  holdProtected: boolean;
};

export type HealthTrack = {
  streakReading: ServiceReading | null;
  streak: number;
  graceReading: ServiceReading | null;
  graceSinceMs: number;
  seenOk: boolean;
  bootAtMs: number;
  heldFromProtected: boolean;
  /** A Connect tap shows the card immediately and keeps it until the service is ok. */
  pinned: boolean;
};

export type HealthAdvance = {
  card: ServiceCard | null;
  /** Latest reading is not ok, even when the card is still hidden by the grace. */
  degraded: boolean;
  autoConnect: false;
  switchMode: false;
  revokePeer: false;
  track: HealthTrack;
};

export function initialHealthTrack(nowMs: number): HealthTrack {
  return {
    streakReading: null,
    streak: 0,
    graceReading: null,
    graceSinceMs: 0,
    seenOk: false,
    bootAtMs: nowMs,
    heldFromProtected: false,
    pinned: false,
  };
}

export function parseServiceReading(raw: string | null | undefined): ServiceReading {
  const text = (raw ?? "").trim().toLowerCase();
  if ((READINGS as readonly string[]).includes(text)) return text as ServiceReading;
  // An unknown answer is not proof the service stopped.
  return "ok";
}

const STOPPED_BODY =
  "The VeritasVPN service has stopped. VeritasVPN can't protect you while its background service is off, and Windows may be blocking your internet to keep you safe. Restart the service to continue.";
const STARTING_BODY = "Starting the VeritasVPN service…";
const UNRESPONSIVE_BODY = "The VeritasVPN service isn't responding. Restart it to continue.";
const DISABLED_BODY = "The VeritasVPN service is turned off in Windows. Turn it back on to use VeritasVPN.";
const MISSING_BODY = "VeritasVPN isn't fully installed on this PC. Run the VeritasVPN installer again to repair it.";
const DENIED_BODY = "VeritasVPN was set up for a different Windows account. Run the installer again while signed in to the account you use.";

const RESTART_LABEL = "Restart VPN service";
const ENABLE_LABEL = "Turn on VPN service";
const RESTORE_LABEL = "Restore internet";
const PERMISSION_HINT = "Windows will ask for permission.";
const INTERNET_BLOCKED = "Your internet is blocked by leftover VeritasVPN network settings.";
const INTERNET_MAYBE = "If your internet isn't working, tap Restore internet.";

const TAP_STOPPED = "You tapped Connect. VeritasVPN can't connect until the VPN service is running again.";
const TAP_DISABLED = "You tapped Connect. VeritasVPN can't connect until the VPN service is turned on again.";
const TAP_MISSING = "You tapped Connect. VeritasVPN can't connect until it is repaired with the installer.";
const TAP_DENIED = "You tapped Connect. VeritasVPN can't connect from this Windows account.";
const TAP_STARTING = "You tapped Connect. The VPN service is still starting. Try again in a moment.";
const TAP_UNRESPONSIVE = "You tapped Connect. The VeritasVPN service isn't responding yet. Try again in a moment.";

export const RESTART_BUSY = "Restarting…";
export const RESTORE_BUSY = "Restoring…";

const LINUX_TUNNEL_MISSING = "WireGuard is unavailable in this build.";

function bodyFor(reading: Exclude<ServiceReading, "ok">): string {
  switch (reading) {
    case "stopped":
      return STOPPED_BODY;
    case "starting":
      return STARTING_BODY;
    case "unresponsive":
      return UNRESPONSIVE_BODY;
    case "disabled":
      return DISABLED_BODY;
    case "missing":
      return MISSING_BODY;
    case "denied":
      return DENIED_BODY;
  }
}

function actionFor(reading: Exclude<ServiceReading, "ok">): { action: ServiceAction; label: string } | null {
  if (reading === "stopped" || reading === "unresponsive") return { action: "restart", label: RESTART_LABEL };
  if (reading === "disabled") return { action: "enable", label: ENABLE_LABEL };
  return null;
}

/** Restore internet needs an elevated repair when the pipe cannot do it. */
function offersRestore(reading: Exclude<ServiceReading, "ok">): boolean {
  return reading === "stopped" || reading === "disabled" || reading === "unresponsive" || reading === "denied";
}

export function buildCard(reading: Exclude<ServiceReading, "ok">, wasProtected: boolean): ServiceCard {
  const action = actionFor(reading);
  const restore = offersRestore(reading);
  return {
    reading,
    body: bodyFor(reading),
    action: action?.action ?? null,
    actionLabel: action?.label ?? null,
    permissionHint: action || restore ? PERMISSION_HINT : null,
    internet: restore ? (wasProtected ? INTERNET_BLOCKED : INTERNET_MAYBE) : null,
    restore,
    restoreLabel: restore ? RESTORE_LABEL : null,
    holdProtected: wasProtected,
  };
}

/**
 * The short line a Connect tap adds to the card while the service is down.
 * It stays until the service answers. Nothing here connects or changes mode.
 */
export function connectTapLineFor(reading: ServiceReading): string | null {
  switch (reading) {
    case "stopped":
      return TAP_STOPPED;
    case "disabled":
      return TAP_DISABLED;
    case "missing":
      return TAP_MISSING;
    case "denied":
      return TAP_DENIED;
    case "starting":
      return TAP_STARTING;
    case "unresponsive":
      return TAP_UNRESPONSIVE;
    case "ok":
      return null;
  }
}

/**
 * Two classes with the same pulse under different names, so the next tap
 * restarts the animation without remounting the card (and its focus).
 */
export function serviceAttentionClass(taps: number): "" | "is-attention-a" | "is-attention-b" {
  if (taps <= 0) return "";
  return taps % 2 === 1 ? "is-attention-a" : "is-attention-b";
}

/**
 * The window was Protected when the service went down and the orange card is
 * showing. The hero says Not connected and the tray must not disconnect.
 */
export function serviceHeldFromProtected(card: ServiceCard | null): boolean {
  return card?.holdProtected === true;
}

export type TrayAction = "connect" | "disconnect" | "service-feedback";

/**
 * What the tray's middle item does. While the service is down after
 * Protected it only points at the card, exactly like the circle. It never
 * connects, disconnects, or changes Direct or Stealth.
 */
export function trayToggleAction(connected: boolean, heldFromProtected: boolean): TrayAction {
  if (heldFromProtected) return "service-feedback";
  return connected ? "disconnect" : "connect";
}

/** The tray's middle item. Mirrors `tray_toggle_label` in the Rust shell. */
export function trayToggleLabel(connected: boolean, heldFromProtected: boolean): "Connect" | "Disconnect" {
  return connected && !heldFromProtected ? "Disconnect" : "Connect";
}

export function followupFor(which: "restart" | "enable" | "restore", outcome: "declined" | "failed"): string {
  if (outcome === "failed") {
    if (which === "restore") return "Couldn't restore internet. Run the VeritasVPN installer again to repair it.";
    return "Couldn't restart the service. Run the VeritasVPN installer again to repair it.";
  }
  if (which === "enable") return "Windows didn't give permission. Tap Turn on VPN service to try again.";
  if (which === "restore") return "Windows didn't give permission. Tap Restore internet to try again.";
  return "Windows didn't give permission. Tap Restart VPN service to try again.";
}

/**
 * Linux still uses its own sentence when the tunnel program is missing.
 * Windows never does: a failed pipe is a service problem, and the card says so.
 */
export function unavailableTunnelMessage(os: string): string {
  if (os === "windows") return UNRESPONSIVE_BODY;
  return LINUX_TUNNEL_MISSING;
}

function isGrace(reading: ServiceReading): boolean {
  return reading === "starting" || reading === "unresponsive";
}

/**
 * Poll about every 5 seconds. stopped, disabled, missing, and denied show
 * after two polls in a row. starting and unresponsive stay hidden for 45
 * seconds, which is long enough for Windows to restart the service after a
 * crash and for the pipe to come up when the app starts at login. A clean
 * stop during that first 45 seconds, before this window has ever seen the
 * service running, stays hidden too so login does not flash a warning.
 * Nothing here connects, switches Direct or Stealth, or revokes a peer.
 */
export function advanceServiceHealth(
  track: HealthTrack,
  reading: ServiceReading,
  nowMs: number,
  protectedNow: boolean,
): HealthAdvance {
  const quiet = { autoConnect: false as const, switchMode: false as const, revokePeer: false as const };
  if (reading === "ok") {
    return {
      card: null,
      degraded: false,
      ...quiet,
      track: {
        ...initialHealthTrack(track.bootAtMs),
        seenOk: true,
        bootAtMs: track.bootAtMs,
      },
    };
  }

  const held = track.heldFromProtected || protectedNow;
  let next: HealthTrack;
  if (isGrace(reading)) {
    const same = track.graceReading === reading;
    next = {
      ...track,
      streakReading: null,
      streak: 0,
      graceReading: reading,
      graceSinceMs: same ? track.graceSinceMs : nowMs,
      heldFromProtected: held,
    };
  } else {
    const same = track.streakReading === reading;
    next = {
      ...track,
      streakReading: reading,
      streak: same ? track.streak + 1 : 1,
      graceReading: null,
      graceSinceMs: 0,
      heldFromProtected: held,
    };
  }

  let visible = true;
  if (!track.pinned) {
    if (isGrace(reading)) {
      visible = nowMs - next.graceSinceMs >= GRACE_MS;
    } else {
      const boot = reading === "stopped" && !track.seenOk && nowMs - track.bootAtMs < GRACE_MS;
      visible = !boot && next.streak >= HARD_POLLS;
    }
  }

  return {
    card: visible ? buildCard(reading, held) : null,
    degraded: true,
    ...quiet,
    track: next,
  };
}

/** Connect, reconnect, and the tray Connect action show the card on the first bad reading. */
export function pinServiceHealth(
  track: HealthTrack,
  reading: ServiceReading,
  nowMs: number,
  protectedNow: boolean,
): HealthAdvance {
  return advanceServiceHealth({ ...track, pinned: true }, reading, nowMs, protectedNow);
}

/** Every sentence and button the Windows service card can show. */
export function userFacingServiceLines(): string[] {
  const lines = new Set<string>();
  const shown: Exclude<ServiceReading, "ok">[] = [
    "starting",
    "stopped",
    "disabled",
    "missing",
    "denied",
    "unresponsive",
  ];
  for (const reading of shown) {
    for (const held of [false, true]) {
      const card = buildCard(reading, held);
      lines.add(card.body);
      if (card.actionLabel) lines.add(card.actionLabel);
      if (card.permissionHint) lines.add(card.permissionHint);
      if (card.internet) lines.add(card.internet);
      if (card.restoreLabel) lines.add(card.restoreLabel);
    }
    const tap = connectTapLineFor(reading);
    if (tap) lines.add(tap);
  }
  for (const which of ["restart", "enable", "restore"] as const) {
    for (const outcome of ["declined", "failed"] as const) {
      lines.add(followupFor(which, outcome));
    }
  }
  lines.add(RESTART_BUSY);
  lines.add(RESTORE_BUSY);
  lines.add(unavailableTunnelMessage("windows"));
  return [...lines];
}
