import { describe, it, expect } from "vitest";
import { quantizeV3Stability } from "../elevenlabs";

describe("quantizeV3Stability", () => {
  it("defaults to 0.5 when undefined", () => {
    expect(quantizeV3Stability()).toBe(0.5);
  });

  it("quantizes low values to 0.0", () => {
    expect(quantizeV3Stability(0.1)).toBe(0);
  });

  it("quantizes mid values to 0.5", () => {
    expect(quantizeV3Stability(0.31)).toBe(0.5);
    expect(quantizeV3Stability(0.7)).toBe(0.5);
  });

  it("quantizes high values to 1.0", () => {
    expect(quantizeV3Stability(0.9)).toBe(1);
  });
});

