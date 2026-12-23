import { describe, expect, test } from "bun:test";
import { canStartPayoutProcessing } from "../src/payout-control.js";

describe("payout emergency stop", () => {
  test("allows processing when the operator pause is off", () => {
    expect(canStartPayoutProcessing(false)).toBe(true);
  });

  test("blocks processing before payout workers acquire a lease when paused", () => {
    expect(canStartPayoutProcessing(true)).toBe(false);
  });
});
