import { describe, expect, it } from "vitest";
import heroSource from "./HeroConnect.tsx?raw";
import { heroActionName, type HeroPhase } from "./HeroConnect";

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
