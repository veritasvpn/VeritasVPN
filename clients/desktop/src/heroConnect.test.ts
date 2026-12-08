import { describe, expect, it } from "vitest";
import heroSource from "./HeroConnect.tsx?raw";
import { SERVICE_CARD_ID, describedBy, heroActionName, type HeroPhase } from "./HeroConnect";

const PHASES: HeroPhase[] = ["ready", "upsell", "checking", "connecting", "reconnecting", "protected"];

describe("hero circle action name", () => {
  it("keeps today's names when it is not feedback-only", () => {
    expect(heroActionName("ready")).toBe("Connect");
    expect(heroActionName("upsell")).toBe("Get Premium");
    expect(heroActionName("protected")).toBe("Disconnect");
    expect(heroActionName("reconnecting")).toBe("Disconnect");
    expect(heroActionName("checking")).toBeNull();
    expect(heroActionName("connecting")).toBeNull();
  });

  it("is named Connect, never Disconnect, when a tap can only point at the service card", () => {
    for (const phase of PHASES) {
      expect(heroActionName(phase, true)).toBe("Connect");
    }
    expect(heroActionName("reconnecting", true)).not.toBe("Disconnect");
  });

  it("stays clickable, focusable and pressable in that mode", () => {
    expect(heroSource).toContain("heroActionName(phase, feedbackOnly) != null");
    expect(heroSource).toContain("feedbackOnlyRef.current");
    expect(heroSource).toContain("tabIndex={clickable ? 0 : -1}");
    expect(heroSource).toContain("feedbackOnly = false");
  });
});

describe("hero circle description", () => {
  it("keeps today's descriptions when it is not feedback-only", () => {
    expect(describedBy("protected", false)).toBe("hero-protected-state");
    expect(describedBy("ready", false)).toBe("hero-idle-state");
    expect(describedBy("connecting", false)).toBeUndefined();
    expect(describedBy("reconnecting", false)).toBeUndefined();
    expect(describedBy("upsell", false)).toBeUndefined();
  });

  it("reads Not connected and then the service card when it is feedback-only", () => {
    expect(SERVICE_CARD_ID).toBe("service-health-card");
    expect(describedBy("ready", true)).toBe("hero-idle-state service-health-card");
  });

  it("renders the idle Not connected text and no Reconnecting caption in the ready phase", () => {
    expect(heroSource).toContain('const showNotConnected = phase === "ready"');
    expect(heroSource).toContain("<p>Not connected</p>");
    expect(heroSource).toContain("aria-describedby={describedBy(phase, feedbackOnly)}");
    expect(heroSource).toContain('{phase === "ready" && <span id="hero-idle-state"');
  });
});
