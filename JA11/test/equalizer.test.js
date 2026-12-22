import test from "node:test";
import assert from "node:assert/strict";
import { curves, responseAt } from "../equalizer.js";
import { validatePeqSnapshot } from "../protocol.js";

test("every local template round-trips through JA11 configuration validation", () => {
  for (const curve of Object.values(curves)) {
    const imported = validatePeqSnapshot(JSON.parse(JSON.stringify(curve)));
    assert.deepEqual(imported, curve);
    for (let i = 0; i <= 100; i++) {
      assert.ok(Number.isFinite(responseAt(imported, 20 * 10 ** (i * 0.03))));
    }
  }
});

test("a flat response includes only the preamp across the plotted range", () => {
  for (const freq of [20, 100, 1000, 20000]) {
    assert.equal(responseAt(curves.flat, freq), 0);
    assert.equal(responseAt({ ...curves.flat, masterGain: -4.5 }, freq), -4.5);
  }
});

test("peaks and shelves contribute their expected gain at the control frequency", () => {
  for (const [type, expected] of [["PK", 6], ["LSC", 3], ["HSC", 3]]) {
    const curve = structuredClone(curves.flat);
    curve.bands[2] = { type, gain: 6, freq: 1000, q: 1 };
    assert.ok(Math.abs(responseAt(curve, 1000) - expected) < 1e-8);
  }
});

test("combined gain is not clipped to the single-band parameter limits", () => {
  const curve = structuredClone(curves.flat);
  curve.masterGain = 6;
  curve.bands[2].gain = 10;
  assert.ok(Math.abs(responseAt(curve, 1000) - 16) < 1e-8);
});
