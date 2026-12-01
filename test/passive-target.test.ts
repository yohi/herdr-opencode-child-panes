import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTargetGuardedHerdrClient } from "../src/guarded-herdr-client.js";
import { createTypedHerdrClient } from "../src/herdr-client.js";
import { type RootObservation, acquireGuard } from "../src/ownership-guard.js";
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

  it("rejects an unserializable correlation reference without throwing", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() =>
      boundary.correlatePassiveTarget(JSON.stringify(target), circular as never),
    ).not.toThrow();
    expect(
      boundary.correlatePassiveTarget(JSON.stringify(target), circular as never),
    ).toBeUndefined();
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

it.skipIf(process.platform !== "linux")(
  "issues a target only for an active owner and confirmed split",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "handoff-owner-"));
    const root: RootObservation = {
      server: { pid: 41391, version: "2.3.2", urls: ["http://127.0.0.1:3000/"] },
      route: "handoff-test-root",
      session: { id: "handoff-test-root", created: 10, parent: null },
      pane: {
        herdrSession: "fixture",
        socketPath: "/tmp/herdr-test.sock",
        paneId: "root",
        terminalId: "rt",
        workspaceId: "w",
        tabId: "t",
      },
      passive: false,
    };
    const owner = await acquireGuard({ observe: async () => root, recoveryHome: dir });
    if (!owner) throw new Error("owner fixture unavailable");
    const childPane = { pane_id: "child-pane", terminal_id: "ct", workspace_id: "w", tab_id: "t" };
    const rootPane = { pane_id: "root", terminal_id: "rt", workspace_id: "w", tab_id: "t" };
    const client = createTypedHerdrClient({
      runner: async (_path, args) => {
        if (args[1] === "get")
          return JSON.stringify({ result: { pane: args[2] === "root" ? rootPane : childPane } });
        if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
        throw new Error("unexpected operation");
      },
    });
    const guarded = createTargetGuardedHerdrClient({
      owner,
      client,
      childEvidence: async () => undefined,
      resizeBoundary: async () => undefined,
    });
    const split = await guarded.execute({
      kind: "split",
      paneId: "root",
      generation: owner.generation,
    });
    const child = {
      sessionId: "child",
      incarnation: 20,
      location: { directory: "/tmp/it's $(false)", workspaceID: null },
    };
    try {
      expect(
        await boundary.issuePassiveTarget(owner, structuredClone(split), child, "launch-gen"),
      ).toBeUndefined();
      Object.assign(owner.binding.server, { pid: 12345 });
      const first = await boundary.issuePassiveTarget(owner, split, child, "launch-gen");
      expect(first).toBeDefined();
      expect(first?.server.pid).toBe(41391);
      const second = await boundary.issuePassiveTarget(owner, split, child, "launch-gen");
      expect(second?.launchId).not.toEqual(first?.launchId);
      if (!first) throw new Error("missing target");
      const encoded = boundary.encodePassiveTarget(first);
      expect(boundary.correlatePassiveTarget(encoded, first)).toEqual(first);
      expect(
        boundary.correlatePassiveTarget(encoded, { ...first, ownerGeneration: "wrong" }),
      ).toBeUndefined();
      expect(
        boundary.correlatePassiveTarget(encoded, { ...first, launchGeneration: "wrong" }),
      ).toBeUndefined();
      expect(
        boundary.correlatePassiveTarget(encoded, {
          ...first,
          pane: { ...first.pane, terminalId: "wrong" },
        }),
      ).toBeUndefined();
      const command = boundary.buildPassiveTargetCommand(first);
      expect(command).toBeDefined();
      const script = `opencode() { printf '%s' "$HERDR_CHILD_PANES_TARGET"; }; ${command ?? "false"}`;
      expect(execFileSync("sh", ["-c", script], { encoding: "utf8" })).toBe(encoded);
      let urlReads = 0;
      const changing = {
        ...first,
        server: {
          ...first.server,
          get canonicalUrl() {
            urlReads++;
            return urlReads === 1 ? first.server.canonicalUrl : "http://user:secret@host/";
          },
        },
      };
      expect(boundary.buildPassiveTargetCommand(changing)).not.toContain("secret");
      expect(
        await boundary.issuePassiveTarget(
          owner,
          { status: "unknown", reason: "lost" },
          child,
          "launch-gen",
        ),
      ).toBeUndefined();
      await owner.release();
      expect(await boundary.issuePassiveTarget(owner, split, child, "launch-gen")).toBeUndefined();
    } finally {
      await owner.release();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
