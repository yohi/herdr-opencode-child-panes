import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type ChildEvidence, createTargetGuardedHerdrClient } from "../src/guarded-herdr-client.js";
import { createTypedHerdrClient } from "../src/herdr-client.js";
import { type RootObservation, acquireGuard } from "../src/ownership-guard.js";
import * as passive from "../src/passive-attach.js";
import * as boundary from "../src/root-observer.js";
import { fixtureAuth } from "../test-support/auth-fixture.js";
import { createPassiveTargetFixture } from "../test-support/passive-target-fixture.js";

vi.mock("../src/auth-catalog.js", async (original) => {
  const actual = await original<typeof import("../src/auth-catalog.js")>();
  const { fixturePolicy } = await import("../test-support/auth-fixture.js");
  return {
    ...actual,
    lookupAuthPolicy: (id: unknown) => fixturePolicy(id) ?? actual.lookupAuthPolicy(id),
  };
});

const replayFixture = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: replayFixture.home }) };
});

const now = 1_700_000_000_000;
const target = createPassiveTargetFixture(now, "/workspace/it's $(not-a-command)");

describe("non-secret passive target input", () => {
  it("accepts an exact, unexpired binding", () => {
    expect(boundary.decodePassiveTarget(JSON.stringify(target), now)).toEqual(target);
  });

  it("starts the packaged child launcher without CLI session flags or credentials", () => {
    const command = boundary.buildPassiveTargetCommand(
      createPassiveTargetFixture(Date.now(), "/workspace/child"),
    );
    expect(command).toContain("passive-launcher.js");
    expect(command).not.toMatch(/\sopencode\s/);
    expect(command).not.toContain("--session");
    expect(command).not.toMatch(/OPENCODE_(?:SERVER_)?PASSWORD/);
  });

  it("forwards only allowlisted XDG and temporary-directory settings to the child pane", () => {
    const command = boundary.buildPassiveTargetCommand(
      createPassiveTargetFixture(Date.now(), "/workspace/child"),
      {
        BUN_TMPDIR: "/work/runtime tmp",
        TMPDIR: "/work/runtime tmp",
        XDG_CONFIG_HOME: "/tmp/oc-config",
        XDG_DATA_HOME: "/tmp/oc-data",
        XDG_STATE_HOME: "/tmp/oc-state",
        XDG_CACHE_HOME: "/tmp/oc-cache",
        XDG_RUNTIME_DIR: "/tmp/oc-runtime",
        HERDR_PANE_ID: "spoofed-pane",
        HERDR_SESSION: "spoofed-session",
        OPENCODE_PASSWORD: "must-not-propagate",
        AWS_SECRET_ACCESS_KEY: "must-not-propagate",
      },
    );
    expect(command).toContain("BUN_TMPDIR='/work/runtime tmp'");
    expect(command).toContain("TMPDIR='/work/runtime tmp'");
    expect(command).toContain("XDG_CONFIG_HOME='/tmp/oc-config'");
    expect(command).toContain("XDG_DATA_HOME='/tmp/oc-data'");
    expect(command).toContain("XDG_STATE_HOME='/tmp/oc-state'");
    expect(command).toContain("XDG_CACHE_HOME='/tmp/oc-cache'");
    expect(command).toContain("XDG_RUNTIME_DIR='/tmp/oc-runtime'");
    expect(command).not.toContain("spoofed-pane");
    expect(command).not.toContain("spoofed-session");
    expect(command).not.toContain("must-not-propagate");
    expect(command).not.toMatch(/OPENCODE_PASSWORD|AWS_SECRET_ACCESS_KEY/);
  });

  it("forwards only an explicit boolean Debug selection to launcher children", () => {
    const command = boundary.buildPassiveTargetCommand(
      createPassiveTargetFixture(Date.now(), "/workspace/child"),
      {
        HERDR_CHILD_PANES_DEBUG: "true",
        OPENCODE_PASSWORD: "must-not-propagate",
      },
      {
        rootCorrelation: 11,
        childCorrelation: 3,
        runtimeInstanceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      },
    );
    const rejected = boundary.buildPassiveTargetCommand(
      createPassiveTargetFixture(Date.now(), "/workspace/child"),
      { HERDR_CHILD_PANES_DEBUG: "true; printf unsafe" },
    );

    expect(command).toContain("HERDR_CHILD_PANES_DEBUG='true' ");
    expect(command).toContain("HERDR_CHILD_PANES_DIAGNOSTIC_ROOT=11 ");
    expect(command).toContain("HERDR_CHILD_PANES_DIAGNOSTIC_CHILD=3 ");
    expect(command).toContain(
      "HERDR_CHILD_PANES_DIAGNOSTIC_INSTANCE='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' ",
    );
    expect(rejected).not.toContain("HERDR_CHILD_PANES_DEBUG");
    expect(command).not.toContain("must-not-propagate");
  });

  it("accepts supplementary-plane identity characters", () => {
    const unicodeTarget = { ...target, launchId: "launch-😀" };
    expect(boundary.decodePassiveTarget(JSON.stringify(unicodeTarget), now)).toEqual(unicodeTarget);
  });

  it("accepts C1 identity characters while rejecting ASCII controls", () => {
    const c1Target = { ...target, launchId: "launch-\u0080" };
    expect(boundary.decodePassiveTarget(JSON.stringify(c1Target), now)).toEqual(c1Target);
  });

  it("rejects control characters in identity fields", () => {
    const invalidTarget = { ...target, launchId: "launch-\u0001" };
    expect(boundary.decodePassiveTarget(JSON.stringify(invalidTarget), now)).toBeUndefined();
  });

  it("rejects an unserializable correlation reference without throwing", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      expect(boundary.correlatePassiveTarget(JSON.stringify(target), target)).toEqual(target);
      expect(() =>
        boundary.correlatePassiveTarget(JSON.stringify(target), circular as never),
      ).not.toThrow();
      expect(
        boundary.correlatePassiveTarget(JSON.stringify(target), circular as never),
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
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
    replayFixture.home = dir;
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
    let owner: Awaited<ReturnType<typeof acquireGuard>> = undefined;
    try {
      owner = await acquireGuard({ observe: async () => root, recoveryHome: dir });
      if (!owner) throw new Error("owner fixture unavailable");
      const childPane = {
        pane_id: "child-pane",
        terminal_id: "ct",
        workspace_id: "w",
        tab_id: "t",
      };
      const rootPane = { pane_id: "root", terminal_id: "rt", workspace_id: "w", tab_id: "t" };
      let panePresent = true;
      let splitCalls = 0;
      const client = createTypedHerdrClient({
        runner: async (_path, args) => {
          if (args[1] === "get" && args[2] === "child-pane" && !panePresent)
            throw Object.assign(new Error("missing"), {
              code: 1,
              stdout: JSON.stringify({
                id: "fixture",
                error: { code: "pane_not_found", message: "missing" },
              }),
            });
          if (args[1] === "get")
            return JSON.stringify({ result: { pane: args[2] === "root" ? rootPane : childPane } });
          if (args[1] === "split") {
            splitCalls++;
            return JSON.stringify({ result: { pane: childPane } });
          }
          if (args[1] === "run") return "";
          if (args[1] === "close") {
            panePresent = false;
            return JSON.stringify({ result: { type: "ok" } });
          }
          throw new Error("unexpected operation");
        },
      });
      let provider: (id: string) => Promise<ChildEvidence | undefined> = async () => undefined;
      const guarded = createTargetGuardedHerdrClient({
        owner,
        client,
        childEvidence: (id) => provider(id),
        resizeBoundary: async () => undefined,
      });
      const auth = fixtureAuth(owner);
      const splitRequest = {
        kind: "split",
        paneId: "root",
        generation: owner.generation,
      } as const;
      expect(
        (await guarded.executeAttachSplit(splitRequest, { ...auth, profile: "socket-password" }))
          .status,
      ).toBe("rejected");
      expect(splitCalls).toBe(0);
      const split = await guarded.executeAttachSplit(splitRequest, auth);
      const child = {
        sessionId: "child",
        incarnation: 20,
        location: { directory: "/tmp/it's $(false)", workspaceID: null },
      };
      const registry = boundary.createRootLaunchRegistry(owner);
      const issued = await registry.issue(split, child, "registered-generation");
      expect(issued).toBeDefined();
      if (!issued) throw new Error("missing issued target");
      let clock = Date.now();
      const clockSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
      try {
        const pulseWrite = registry.publishEvidence(issued.launchId, async (pulse) => {
          clock = pulse.expiresAt + 1;
        });
        expect(await pulseWrite).toBe(false);
      } finally {
        clockSpy.mockRestore();
      }
      const stores = new Map<string, object>();
      const storage = {
        store<Value extends object>(key: string, options: { initial: Value }) {
          if (!stores.has(key)) stores.set(key, structuredClone(options.initial));
          const state = stores.get(key) as Value;
          return [
            state,
            async (update: (draft: Value) => void) => {
              update(state);
            },
          ] as const;
        },
      };
      const channel = passive.createPassiveStorageChannel(storage, issued.launchId);
      const childChannel = passive.createPassiveStorageChannel(storage, issued.launchId);
      expect(await registry.publishEvidence(issued.launchId, channel.writeLaunch)).toBe(true);
      expect(await childChannel.readLaunch()).toEqual(issued);
      await channel.writeLaunch({
        target: issued,
        observedAt: Date.now() + 4000,
        expiresAt: Date.now() + 9000,
      });
      expect(await childChannel.readLaunch()).toBeUndefined();
      expect(await registry.publishEvidence(issued.launchId, channel.writeLaunch)).toBe(true);
      expect(await registry.issue(split, child, "second-generation")).toBeUndefined();
      expect(
        await registry.issue({ status: "unknown", reason: "lost" }, child, "unknown"),
      ).toBeUndefined();
      expect(
        await boundary.createRootLaunchRegistry(owner).issue(split, child, "other-registry"),
      ).toBeUndefined();
      expect(await registry.launchEvidence(issued.launchId)).toEqual(issued);
      expect(await registry.launchEvidence("foreign-launch")).toBeUndefined();
      const startup = await registry.startupAuthority(issued.launchId);
      if (!startup) throw new Error("startup authority missing");
      const startupCommand = boundary.buildPassiveTargetCommand(issued);
      if (!startupCommand) throw new Error("startup command missing");
      const request = {
        kind: "run" as const,
        paneId: issued.pane.paneId,
        generation: owner.generation,
        command: startupCommand,
      };
      expect((await guarded.executeStartup(request, startup)).status).toBe("rejected");
      expect(
        (await guarded.executeStartup(request, startup, { ...auth, profile: "socket-password" }))
          .status,
      ).toBe("rejected");
      expect(
        (await guarded.executeStartup(request, startup, { ...auth, profile: "fixture-other" }))
          .status,
      ).toBe("rejected");
      const wrongServer = {
        ...auth,
        async observe() {
          const value = await auth.observe();
          return value && { ...value, server: { ...value.server, pid: value.server.pid + 1 } };
        },
      };
      expect((await guarded.executeStartup(request, startup, wrongServer)).status).toBe("rejected");
      expect(
        (
          await guarded.executeStartup(
            { ...request, command: `${startupCommand} OPENCODE_PASSWORD=dummy` },
            startup,
            auth,
          )
        ).status,
      ).toBe("rejected");
      let authReads = 0;
      const expiringAuth = {
        ...auth,
        async observe() {
          const value = await auth.observe();
          authReads++;
          return value && authReads === 1 ? value : undefined;
        },
      };
      expect((await guarded.executeStartup(request, startup, expiringAuth)).status).toBe(
        "rejected",
      );
      expect(
        (await guarded.executeStartup({ ...request, command: "arbitrary" }, startup, auth)).status,
      ).toBe("rejected");
      expect(
        (await guarded.executeStartup({ ...request, paneId: root.pane.paneId }, startup, auth))
          .status,
      ).toBe("rejected");
      expect(
        (await guarded.executeStartup({ ...request, generation: "old-generation" }, startup, auth))
          .status,
      ).toBe("rejected");
      expect(
        (
          await guarded.executeStartup(
            { kind: "close", paneId: request.paneId, generation: request.generation },
            startup,
            auth,
          )
        ).status,
      ).toBe("rejected");
      expect(
        (
          await guarded.executeStartup(
            {
              kind: "resize",
              paneId: request.paneId,
              generation: request.generation,
              direction: "down",
              amount: 0.1,
            },
            startup,
            auth,
          )
        ).status,
      ).toBe("rejected");
      expect((await guarded.executeStartup(request, {}, auth)).status).toBe("rejected");
      expect((await guarded.execute(request)).status).toBe("rejected");
      vi.useFakeTimers();
      try {
        vi.setSystemTime(issued.expiresAt + 1);
        expect((await guarded.executeStartup(request, startup, auth)).status).toBe("rejected");
      } finally {
        vi.useRealTimers();
      }
      const attempts = await Promise.all([
        guarded.executeStartup(request, startup, auth),
        guarded.executeStartup(request, startup, auth),
      ]);
      expect(attempts.filter((result) => result.status === "applied")).toHaveLength(1);
      let childTime = 20;
      const observations = {
        client: {
          server: { info: async () => root.server },
          session: {
            get: async ({ sessionID }: { sessionID: string }) => ({
              id: sessionID,
              parentID: sessionID === "child" ? root.session.id : undefined,
              time: { created: sessionID === "child" ? childTime : 10 },
              location: { directory: child.location.directory },
            }),
          },
        },
        location: () => ({ directory: child.location.directory }),
        paneContext: issued.pane,
        paneClient: client,
      };
      let route: { type: "home" } | { type: "session"; sessionID: string } = { type: "home" };
      const childInput = {
        ...observations,
        passive: passive.createPassiveManagement({ HERDR_CHILD_PANES_PASSIVE: "1" }),
        encoded: JSON.stringify(issued),
        launchEvidence: childChannel.readLaunch,
        router: {
          current: () => route,
          navigate: (destination: { type: "session"; sessionID: string }) => {
            route = destination;
          },
        },
      };
      const attached = await passive.showExistingPassiveSession(childInput);
      expect(attached.status).toBe("attached");
      expect(await boundary.consumePassiveTarget(JSON.stringify(issued), issued)).toBeUndefined();
      const completion = passive.createChildCompletion(attached);
      if (!completion) throw new Error("completion missing");
      expect(await passive.publishChildCompletion(attached, childChannel.writeCompletion)).toBe(
        true,
      );
      const corrupt = {
        ...completion,
        target: { ...completion.target, launchGeneration: "wrong" },
      };
      let completionReads = 0;
      expect(
        await registry.confirm(
          issued.launchId,
          async () => (++completionReads === 1 ? completion : corrupt),
          observations,
        ),
      ).toBe(false);
      expect(
        await registry.confirm(
          issued.launchId,
          async () => ({ ...completion, extra: true }),
          observations,
        ),
      ).toBe(false);
      expect(await registry.confirm(issued.launchId, channel.readCompletion, observations)).toBe(
        true,
      );
      expect(await registry.startupAuthority(issued.launchId)).toBeUndefined();
      childTime = 21;
      expect(await registry.confirm(issued.launchId, channel.readCompletion, observations)).toBe(
        false,
      );
      childTime = 20;
      childPane.terminal_id = "replaced";
      expect(await registry.confirm(issued.launchId, channel.readCompletion, observations)).toBe(
        false,
      );
      childPane.terminal_id = "ct";
      expect(await registry.publishEvidence(issued.launchId, channel.writeLaunch)).toBe(true);
      const writeStatus = childChannel.writeStatus;
      expect(await passive.publishChildStatus(attached, childInput, writeStatus)).toBe(true);
      let releaseWrite: () => void = () => {};
      let signalWrite: () => void = () => {};
      const startedWrite = new Promise<void>((resolve) => {
        signalWrite = resolve;
      });
      const heldWrite = new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      const delayedWrite = async (value: Parameters<typeof writeStatus>[0]) => {
        if (value) {
          signalWrite();
          await heldWrite;
        }
        await writeStatus(value);
      };
      const pendingStatus = passive.publishChildStatus(attached, childInput, delayedWrite);
      await startedWrite;
      route = { type: "home" };
      const revokedStatus = passive.publishChildStatus(attached, childInput, writeStatus);
      releaseWrite();
      await Promise.all([pendingStatus, revokedStatus]);
      expect(await channel.readStatus()).toBeNull();
      route = { type: "session", sessionID: "child" };
      expect(await passive.publishChildStatus(attached, childInput, writeStatus)).toBe(true);
      provider = (id) => registry.childEvidence(id, channel.readStatus, observations);
      const firstProof = await provider(issued.pane.paneId);
      expect(firstProof).toBeDefined();
      expect(await provider(issued.pane.paneId)).toEqual(firstProof);
      expect(
        await registry.childEvidence(
          issued.pane.paneId,
          async () => {
            throw new Error("unavailable");
          },
          observations,
        ),
      ).toBeUndefined();
      const statusSlot = [...stores.entries()].find(([key]) => key.endsWith("-status"))?.[1];
      if (!statusSlot) throw new Error("status slot missing");
      const savedStatus = structuredClone(statusSlot);
      const validStatus = await channel.readStatus();
      if (!validStatus || typeof validStatus !== "object" || Array.isArray(validStatus))
        throw new Error("status missing");
      Object.assign(statusSlot, { value: { ...validStatus, extra: true } });
      expect(await provider(issued.pane.paneId)).toBeUndefined();
      Object.assign(statusSlot, savedStatus);
      Object.assign(statusSlot, { value: { invalid: true } });
      expect(await provider(issued.pane.paneId)).toBeUndefined();
      Object.assign(statusSlot, savedStatus);
      const futureStatus = await channel.readStatus();
      if (!futureStatus || typeof futureStatus !== "object") throw new Error("status missing");
      Object.assign(statusSlot, {
        value: { ...futureStatus, observedAt: Date.now() + 4000, expiresAt: Date.now() + 9000 },
      });
      expect(await provider(issued.pane.paneId)).toBeUndefined();
      Object.assign(statusSlot, savedStatus);
      expect(
        (
          await guarded.execute({
            kind: "run",
            paneId: issued.pane.paneId,
            generation: owner.generation,
            command: "fixture-only",
          })
        ).status,
      ).toBe("applied");
      childTime = 21;
      expect(await provider(issued.pane.paneId)).toBeUndefined();
      childTime = 20;
      childPane.terminal_id = "replaced";
      expect(await provider(issued.pane.paneId)).toBeUndefined();
      childPane.terminal_id = "ct";
      vi.useFakeTimers();
      try {
        vi.setSystemTime(issued.expiresAt + 1);
        expect(await provider(issued.pane.paneId)).toBeUndefined();
        expect(await registry.publishEvidence(issued.launchId, channel.writeLaunch)).toBe(true);
        expect(await passive.publishChildStatus(attached, childInput, writeStatus)).toBe(true);
        expect(await provider(issued.pane.paneId)).toBeDefined();
      } finally {
        vi.useRealTimers();
      }
      route = { type: "home" };
      expect(await registry.publishEvidence(issued.launchId, channel.writeLaunch)).toBe(true);
      expect(await passive.publishChildStatus(attached, childInput, writeStatus)).toBe(false);
      expect(await provider(issued.pane.paneId)).toBeUndefined();
      expect(
        (
          await guarded.execute({
            kind: "run",
            paneId: issued.pane.paneId,
            generation: owner.generation,
            command: "fixture-only",
          })
        ).status,
      ).toBe("rejected");
      route = { type: "session", sessionID: "child" };
      expect(await registry.publishEvidence(issued.launchId, channel.writeLaunch)).toBe(true);
      expect(await passive.publishChildStatus(attached, childInput, writeStatus)).toBe(true);
      expect(
        (
          await guarded.execute({
            kind: "close",
            paneId: issued.pane.paneId,
            generation: owner.generation,
          })
        ).status,
      ).toBe("applied");
      expect(await provider(issued.pane.paneId)).toBeUndefined();
      expect(await registry.confirm("not-issued", async () => completion, observations)).toBe(
        false,
      );
      expect(await registry.confirm(issued.launchId, async () => corrupt, observations)).toBe(
        false,
      );
      expect(await registry.confirm(issued.launchId, async () => undefined, observations)).toBe(
        false,
      );
      expect(
        await registry.confirm(
          issued.launchId,
          async () => ({ ...completion, completedAt: issued.expiresAt }),
          observations,
        ),
      ).toBe(false);
      childTime = 21;
      expect(await registry.confirm(issued.launchId, async () => completion, observations)).toBe(
        false,
      );
      childTime = 20;
      issued.child.sessionId = "tampered";
      expect((await registry.launchEvidence(issued.launchId))?.child.sessionId).toBe("child");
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
      const script = `node() { printf '%s' "$HERDR_CHILD_PANES_TARGET"; }; ${command ?? "false"}`;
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
      expect(await registry.activeEvidence(issued.launchId)).toBeUndefined();
      expect(await registry.confirm(issued.launchId, async () => completion, observations)).toBe(
        false,
      );
      expect(await boundary.issuePassiveTarget(owner, split, child, "launch-gen")).toBeUndefined();
    } finally {
      await owner?.release();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
