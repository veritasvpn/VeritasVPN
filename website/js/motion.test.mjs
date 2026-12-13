import assert from "node:assert/strict";
import test from "node:test";
import { motionTier, currentMotionTier } from "./motion.js";

test("reduced motion always wins", () => {
  assert.equal(motionTier({ reduced: true, deviceMemory: 8, cores: 8 }), "reduced");
  assert.equal(motionTier({ reduced: true, saveData: true }), "reduced");
});

test("Data Saver and low memory devices get the lite tier", () => {
  assert.equal(motionTier({ saveData: true, deviceMemory: 8 }), "lite");
  assert.equal(motionTier({ deviceMemory: 4, cores: 8 }), "lite");
  assert.equal(motionTier({ deviceMemory: 2 }), "lite");
  assert.equal(motionTier({ cores: 2 }), "lite");
});

test("capable or unknown devices get full motion", () => {
  assert.equal(motionTier({ deviceMemory: 8, cores: 8 }), "full");
  assert.equal(motionTier({ cores: 4 }), "full"); // Safari: no deviceMemory, masked cores
  assert.equal(motionTier({}), "full");
  assert.equal(motionTier(), "full");
});

test("importing outside a browser does not touch the DOM", () => {
  assert.equal(currentMotionTier(), "full");
});
