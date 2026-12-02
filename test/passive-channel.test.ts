import { describe, expect, it } from "vitest";
import { createPassiveStorageChannel } from "../src/passive-channel.js";

const launchId = "launch-id";
const now = Date.now();
const target = {
  version: 1,
  launchId,
  launchGeneration: "launch-generation",
  ownerGeneration: "owner-generation",
  issuedAt: now,
  expiresAt: now + 10_000,
  server: { pid: 42, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" },
  root: { sessionId: "root", incarnation: 10 },
  child: {
    sessionId: "child",
    incarnation: 20,
    location: { directory: "/workspace", workspaceID: null },
  },
  pane: {
    paneId: "pane",
    terminalId: "terminal",
    herdrSession: "session",
    socketPath: "/run/herdr.sock",
    workspaceId: "herdr-workspace",
    tabId: "tab",
  },
};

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
