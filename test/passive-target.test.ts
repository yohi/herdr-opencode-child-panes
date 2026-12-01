import { describe, expect, it } from "vitest";
import * as boundary from "../src/root-observer.js";

const now = 1_700_000_000_000;
const target = {
  version: 1,
  launchId: "launch-id",
  launchGeneration: "launch-generation",
  ownerGeneration: "owner-generation",
  issuedAt: now,
  expiresAt: now + 10_000,
  server: { pid: 42, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" },
  root: { sessionId: "root", incarnation: 10 },
  child: {
    sessionId: "child",
    incarnation: 20,
    location: { directory: "/workspace/it's $(not-a-command)", workspaceID: null },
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

describe("non-secret passive target input", () => {
  it("accepts an exact, unexpired binding", () => {
    expect(boundary.decodePassiveTarget(JSON.stringify(target), now)).toEqual(target);
  });

  it.each([
    ["missing", ""],
    ["invalid json", "{"],
    ["unknown version", JSON.stringify({ ...target, version: 2 })],
    ["extra secret field", JSON.stringify({ ...target, password: "secret" })],
    ["missing pane", JSON.stringify({ ...target, pane: undefined })],
    ["expired", JSON.stringify({ ...target, expiresAt: now })],
    ["future", JSON.stringify({ ...target, issuedAt: now + 120_000, expiresAt: now + 130_000 })],
    ["unbounded ttl", JSON.stringify({ ...target, expiresAt: now + 86_400_000 })],
    [
      "credential url",
      JSON.stringify({ ...target, server: { ...target.server, canonicalUrl: "http://u:p@host/" } }),
    ],
  ])("rejects %s", (_name, input) => {
    expect(boundary.decodePassiveTarget(input, now)).toBeUndefined();
  });
});
