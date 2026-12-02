import { describe, expect, it } from "vitest";
import { createPassiveStorageChannel } from "../src/passive-channel.js";
import { createPassiveTargetFixture } from "../test-support/passive-target-fixture.js";

const launchId = "launch-id";
const now = Date.now();
const target = createPassiveTargetFixture(now, "/workspace");

describe("passive storage channel", () => {
  it("returns undefined when the stored snapshot cannot be structured-cloned", async () => {
    const state = { value: { callback: () => undefined } };
    const storage = {
      store: () => [state, async () => {}] as const,
    };
    const channel = createPassiveStorageChannel(storage, "launch-id");

    await expect(channel.readCompletion()).resolves.toBeUndefined();
  });

  it("reads values held in a proxy-backed store", async () => {
    const value = new Proxy({ target, observedAt: now, expiresAt: now + 5_000 }, {});
    const state = new Proxy({ value }, {});
    const storage = { store: () => [state, async () => {}] as const };
    const channel = createPassiveStorageChannel(storage, launchId);

    await expect(channel.readLaunch()).resolves.toEqual(target);
  });

  it("rejects launch pulses with unexpected keys", async () => {
    const state = {
      value: { target, observedAt: now, expiresAt: now + 5_000, extra: true },
    };
    const storage = {
      store: () => [state, async () => {}] as const,
    };
    const channel = createPassiveStorageChannel(storage, launchId);

    await expect(channel.readLaunch()).resolves.toBeUndefined();
  });
});
