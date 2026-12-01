import { describe, expect, it } from "vitest";
import { classifyMutation } from "../src/mutation-result.js";

describe("mutation result classification", () => {
  it("never treats an admission response as final application", async () => {
    expect(
      await classifyMutation(
        async () => ({ kind: "admitted" }),
        async () => undefined,
      ),
    ).toEqual({
      status: "unknown",
      reason: "unverified",
    });
  });
  it("uses positive effect evidence for applied and explicit no-effect for rejected", async () => {
    expect(
      await classifyMutation(
        async () => ({ kind: "admitted" }),
        async () => "verified",
      ),
    ).toEqual({
      status: "applied",
      value: "verified",
    });
    expect(
      await classifyMutation(
        async () => ({ kind: "not-applied" }),
        async () => "ignored",
      ),
    ).toEqual({
      status: "rejected",
      reason: "confirmed-not-applied",
    });
  });
  it("classifies lost responses and verification errors as unknown", async () => {
    expect(
      (
        await classifyMutation(
          async () => {
            throw new Error("timeout");
          },
          async () => true,
        )
      ).status,
    ).toBe("unknown");
    expect(
      (
        await classifyMutation(
          async () => ({ kind: "admitted" }),
          async () => {
            throw new Error("read failed");
          },
        )
      ).status,
    ).toBe("unknown");
  });
});
