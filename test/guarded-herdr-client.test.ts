import { describe, expect, it, vi } from "vitest";
import { createGuardedHerdrClient } from "../src/guarded-herdr-client.js";

describe("guarded Herdr operation boundary", () => {
  it.each(["split", "run", "resize", "close"] as const)(
    "denies %s without independent target evidence",
    async (kind) => {
      const execute = vi.fn(async () => ({ kind: "admitted" as const }));
      const guard = createGuardedHerdrClient({
        authorize: async () => false,
        begin: async () => true,
        validate: async () => true,
        quarantine: () => {},
      });
      expect((await guard.execute(kind, execute, async () => true)).status).toBe("rejected");
      expect(execute).not.toHaveBeenCalled();
    },
  );
  it("quarantines an unknown result and denies later operations without retry", async () => {
    const execute = vi.fn(async () => {
      throw new Error("lost reply");
    });
    const quarantine = vi.fn();
    const guard = createGuardedHerdrClient({
      authorize: async () => true,
      begin: async () => true,
      validate: async () => true,
      quarantine,
    });
    expect((await guard.execute("split", execute, async () => true)).status).toBe("unknown");
    expect((await guard.execute("split", execute, async () => true)).status).toBe("rejected");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(quarantine).toHaveBeenCalledTimes(1);
  });

  it("classifies an applied operation as unknown when ownership changes during dispatch", async () => {
    let current = true;
    const quarantine = vi.fn();
    const guard = createGuardedHerdrClient({
      authorize: async () => true,
      begin: async () => true,
      validate: async () => current,
      quarantine,
    });
    const result = await guard.execute(
      "close",
      async () => {
        current = false;
        return { kind: "admitted" };
      },
      async () => "observed",
    );
    expect(result.status).toBe("unknown");
    expect(quarantine).toHaveBeenCalledOnce();
  });
});
