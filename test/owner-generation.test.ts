import { describe, expect, it } from "vitest";
import { createOwnerGeneration } from "../src/owner-generation.js";

describe("owner generation", () => {
  it("rejects stale requests after revocation and never reuses a generation", () => {
    const first = createOwnerGeneration();
    const second = createOwnerGeneration();
    expect(first.id).not.toBe(second.id);
    expect(first.isCurrent(first.id)).toBe(true);
    expect(first.isCurrent(second.id)).toBe(false);
    first.revoke();
    expect(first.isCurrent(first.id)).toBe(false);
    expect(second.isCurrent(second.id)).toBe(true);
  });
});
