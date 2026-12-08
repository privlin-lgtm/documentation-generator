import { describe, expect, it } from "vitest";
import {
  GENERATED_MARKER,
  hasGeneratedMarker,
  withGeneratedMarker,
} from "../src/core/generated-marker.js";

describe("generated README marker", () => {
  it("puts the marker on the first line of the README", () => {
    const out = withGeneratedMarker("# demo\n");
    expect(out.split("\n")[0]).toBe(GENERATED_MARKER);
    expect(out).toContain("# demo");
  });

  it("does not add a second marker when one is already there", () => {
    const once = withGeneratedMarker("# demo\n");
    expect(withGeneratedMarker(once)).toBe(once);
  });

  it("recognises a README docgen wrote and rejects a hand-written one", () => {
    expect(hasGeneratedMarker(withGeneratedMarker("# demo\n"))).toBe(true);
    expect(hasGeneratedMarker("# My carefully written README\n")).toBe(false);
  });
});
