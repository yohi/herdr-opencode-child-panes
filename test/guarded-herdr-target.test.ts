import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AuthRequest } from "../src/auth-profile.js";
import { type ChildEvidence, createTargetGuardedHerdrClient } from "../src/guarded-herdr-client.js";
import { type Runner, createTypedHerdrClient } from "../src/herdr-client.js";
import { type ObserveRoot, acquireGuard } from "../src/ownership-guard.js";
import { buildPassiveTargetCommand } from "../src/passive-target.js";
import { fixtureAuth } from "../test-support/auth-fixture.js";

vi.mock("../src/auth-catalog.js", async (original) => {
  const actual = await original<typeof import("../src/auth-catalog.js")>();
  const { fixturePolicy } = await import("../test-support/auth-fixture.js");
  return {
    ...actual,
    lookupAuthPolicy: (id: unknown) => fixturePolicy(id) ?? actual.lookupAuthPolicy(id),
  };
});
import { consumeStartupAuthority, createRootLaunchRegistry } from "../src/root-launch.js";

const rootPane = { pane_id: "root-pane", terminal_id: "rt", workspace_id: "w", tab_id: "tab" };
const childPane = { pane_id: "child", terminal_id: "ct", workspace_id: "w", tab_id: "tab" };
const observation = {
  server: { pid: 2222, version: "2.3.2", urls: ["http://127.0.0.1:3000"] },
  route: "target-root",
  session: { id: "target-root", created: 1, parent: null },
  pane: {
    herdrSession: "h",
    socketPath: "/s",
    paneId: "root-pane",
    terminalId: "rt",
    workspaceId: "w",
    tabId: "tab",
  },
  passive: false,
};

type Owner = NonNullable<Awaited<ReturnType<typeof acquireGuard>>>;

/** Creates a fresh ownership marker directory and guarantees cleanup after `run`. */
async function withOwner(
  prefix: string,
  run: (fixture: { dir: string; owner: Owner }) => Promise<void>,
  options: { observe?: ObserveRoot; teardown?: (owner: Owner) => void | Promise<void> } = {},
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const owner = await acquireGuard({
    recoveryHome: dir,
    observe: options.observe ?? (async () => observation),
  });
  if (!owner) throw new Error("missing owner");
  try {
    await run({ dir, owner });
  } finally {
    await options.teardown?.(owner);
    await owner.release();
    await rm(dir, { recursive: true, force: true });
  }
}

function makeProof(owner: Owner, overrides: Partial<ChildEvidence> = {}): ChildEvidence {
  return {
    rootSessionId: "target-root",
    rootIncarnation: 1,
    serverPid: 2222,
    serverVersion: "2.3.2",
    serverUrl: "http://127.0.0.1:3000",
    herdrSession: "h",
    socketPath: "/s",
    expiresAt: Date.now() + 60000,
    ownerGeneration: owner.generation,
    paneId: "child",
    terminalId: "ct",
    workspaceId: "w",
    tabId: "tab",
    launchId: "launch",
    launchGeneration: "generation",
    sessionId: "session",
    sessionIncarnation: 1,
    dedicated: true,
    valid: true,
    ...overrides,
  };
}

function createGuard(
  owner: Owner,
  runner: Runner,
  hooks: {
    childEvidence?: (paneId: string) => Promise<ChildEvidence | undefined>;
    resizeBoundary?: (
      paneId: string,
    ) => Promise<{ readonly complete: boolean; readonly affected: readonly string[] } | undefined>;
  } = {},
) {
  return createTargetGuardedHerdrClient({
    owner,
    client: createTypedHerdrClient({ runner }),
    childEvidence: hooks.childEvidence ?? (async () => undefined),
    resizeBoundary: hooks.resizeBoundary ?? (async () => undefined),
  });
}

const splitInput = (owner: Owner) => ({
  kind: "split" as const,
  paneId: "root-pane",
  generation: owner.generation,
});

const rootPaneReply = JSON.stringify({ result: { pane: rootPane } });

/** Split dispatch parks until the test releases it; the request then fails. */
function createSplitHangRunner() {
  let fail!: (error: Error) => void;
  let dispatched!: () => void;
  const started = new Promise<void>((resolve) => {
    dispatched = resolve;
  });
  const runner = vi.fn<Runner>(async (_path, args) => {
    if (args[1] === "get") return JSON.stringify({ result: { pane: rootPane } });
    if (args[1] === "split") {
      dispatched();
      return new Promise<string>((_resolve, reject) => {
        fail = reject;
      });
    }
    throw new Error("unexpected");
  });
  return {
    runner,
    started,
    rejectSplit: (error: Error) => {
      fail(error);
    },
  };
}

/** Parked pane reads: `ready` resolves on hold, `open` releases the held read. */
function createDeferredBridge() {
  let release!: (data: string) => void;
  let signal!: () => void;
  const ready = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return {
    ready,
    open(data: string): void {
      release(data);
    },
    hold(): Promise<string> {
      signal();
      return new Promise<string>((resolve) => {
        release = resolve;
      });
    },
  };
}

/** Parks the second pane read; every later read answers immediately. */
function createSecondGetGateBridgeRunner(
  bridge: ReturnType<typeof createDeferredBridge>,
  reply: string,
) {
  let count = 0;
  return vi.fn<Runner>(async (_path, args) => {
    if (args[1] !== "get") throw new Error("must not dispatch");
    count++;
    if (count === 2) return bridge.hold();
    return reply;
  });
}

describe.skipIf(process.platform !== "linux")(
  "target-aware guard with real typed Herdr response parser",
  () => {
    it("quarantines an unknown startup and never dispatches it twice", async () => {
      await withOwner(
        "startup-unknown-",
        async ({ owner }) => {
          const runner = vi.fn<Runner>(async (_path, args) => {
            if (args[1] === "get")
              return JSON.stringify({
                result: { pane: args[2] === "root-pane" ? rootPane : childPane },
              });
            if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
            if (args[1] === "run") throw new Error("lost reply");
            throw new Error("unexpected command");
          });
          const guard = createGuard(owner, runner);
          const split = await guard.executeAttachSplit(splitInput(owner), fixtureAuth(owner));
          const registry = createRootLaunchRegistry(owner);
          const target = await registry.issue(
            split,
            {
              sessionId: "child-session",
              incarnation: 2,
              location: { directory: "/work", workspaceID: null },
            },
            "launch-gen",
          );
          if (!target) throw new Error("target missing");
          const authority = await registry.startupAuthority(target.launchId);
          const command = buildPassiveTargetCommand(target);
          if (!authority || !command) throw new Error("authority missing");
          const request = {
            kind: "run" as const,
            paneId: "child",
            command,
            generation: owner.generation,
          };
          expect((await guard.executeStartup(request, authority)).status).toBe("rejected");
          expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(0);
          expect((await guard.executeStartup(request, authority, fixtureAuth(owner))).status).toBe(
            "unknown",
          );
          expect((await guard.executeStartup(request, authority, fixtureAuth(owner))).status).toBe(
            "rejected",
          );
          expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
        },
        {
          observe: async () => ({
            ...observation,
            server: { ...observation.server, urls: ["http://127.0.0.1:3000/"] },
          }),
        },
      );
    });
    it("settles a consumed startup rejection without quarantining an unsent request", async () => {
      let consumeDuringOwnerValidation = () => {};
      let ownerValidations = 0;
      let armed = false;
      await withOwner(
        "startup-consumed-",
        async ({ owner }) => {
          const runner = vi.fn<Runner>(async (_path, args) => {
            if (args[1] === "get")
              return JSON.stringify({
                result: { pane: args[2] === "root-pane" ? rootPane : childPane },
              });
            if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
            if (args[1] === "run") return "";
            throw new Error("unexpected command");
          });
          const guard = createGuard(owner, runner);
          const auth = fixtureAuth(owner);
          const split = await guard.executeAttachSplit(splitInput(owner), auth);
          const registry = createRootLaunchRegistry(owner);
          const target = await registry.issue(
            split,
            {
              sessionId: "child-session",
              incarnation: 2,
              location: { directory: "/work", workspaceID: null },
            },
            "launch-gen",
          );
          if (!target) throw new Error("target missing");
          const authority = await registry.startupAuthority(target.launchId);
          const command = buildPassiveTargetCommand(target);
          if (!authority || !command) throw new Error("authority missing");
          const request = {
            kind: "run" as const,
            paneId: target.pane.paneId,
            command,
            generation: owner.generation,
          };

          consumeDuringOwnerValidation = () => {
            expect(consumeStartupAuthority(owner, authority, request, auth.profile)).toBe(true);
          };
          armed = true;
          const result = await guard.executeStartup(request, authority, auth);
          expect(result.status).toBe("rejected");
          if (result.status !== "rejected") throw new Error("unexpected result");
          expect(result.reason).toBe("startup-consumed");
          expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(0);
          expect(await owner.validate()).toBe(true);
        },
        {
          observe: async () => {
            if (armed && ++ownerValidations === 2) consumeDuringOwnerValidation();
            return {
              ...observation,
              server: { ...observation.server, urls: ["http://127.0.0.1:3000/"] },
            };
          },
        },
      );
    });
    it("allows only the verified root split and checks the returned child identity", async () => {
      await withOwner(
        "target-guard-",
        async ({ owner }) => {
          const runner = vi.fn<Runner>(async (_path, args) => {
            if (args[1] === "get")
              return JSON.stringify({
                result: { pane: args[2] === "root-pane" ? rootPane : childPane },
              });
            if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
            throw new Error("unexpected command");
          });
          const guard = createGuard(owner, runner);
          const denied = await guard.execute({
            kind: "split",
            paneId: "foreign",
            generation: owner.generation,
          });
          expect(denied.status).toBe("rejected");
          expect(denied.status).toBe("rejected");
          const applied = await guard.execute({
            kind: "split",
            paneId: "root-pane",
            generation: owner.generation,
          });
          expect(applied.status).toBe("applied");
          expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(1);
        },
        { teardown: (owner) => owner.finishUnknown() },
      );
    });

    it("allows a verified dedicated child run, not root or stale terminal", async () => {
      await withOwner(
        "target-run-",
        async ({ owner }) => {
          let terminal = "ct";
          const expiry = Date.now() + 60000;
          const runner = vi.fn<Runner>(async (_path, args) => {
            if (args[1] === "get")
              return JSON.stringify({ result: { pane: { ...childPane, terminal_id: terminal } } });
            if (args[1] === "run") return "";
            throw new Error("unexpected");
          });
          const proof = makeProof(owner, {
            expiresAt: expiry,
            launchGeneration: "launch-gen",
            sessionId: "child-session",
          });
          const guard = createGuard(owner, runner, { childEvidence: async () => proof });
          expect(
            (
              await guard.execute({
                kind: "run",
                paneId: "root-pane",
                generation: owner.generation,
                command: "echo x",
              })
            ).status,
          ).toBe("rejected");
          terminal = "replaced";
          expect(
            (
              await guard.execute({
                kind: "run",
                paneId: "child",
                generation: owner.generation,
                command: "echo x",
              })
            ).status,
          ).toBe("rejected");
          terminal = "ct";
          expect(
            (
              await guard.execute({
                kind: "run",
                paneId: "child",
                generation: owner.generation,
                command: "echo x",
              })
            ).status,
          ).toBe("applied");
          expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
        },
        { teardown: (owner) => owner.finishUnknown() },
      );
    });

    it.each(["resize", "close"] as const)(
      "guards %s against unknown ownership and allows a proven child",
      async (kind) => {
        await withOwner(
          "target-child-",
          async ({ owner }) => {
            let closed = false;
            const missing = Object.assign(new Error("missing"), {
              code: 1,
              stdout: JSON.stringify({
                id: "1",
                error: { code: "pane_not_found", message: "missing" },
              }),
            });
            let foreignPresent = true;
            const layout = () => ({
              workspace_id: "w",
              tab_id: "tab",
              zoomed: false,
              focused_pane_id: "root-pane",
              area: { x: 0, y: 0, width: 80, height: 24 },
              panes: ["root-pane", "child", ...(foreignPresent ? ["foreign"] : [])].map(
                (pane_id) => ({
                  pane_id,
                  focused: false,
                  rect: { x: 0, y: 0, width: 40, height: 24 },
                }),
              ),
              splits: [],
            });
            const runner = vi.fn<Runner>(async (_path, args) => {
              if (args[1] === "get") {
                if (args[2] === "child" && closed) throw missing;
                return JSON.stringify({
                  result: { pane: args[2] === "root-pane" ? rootPane : childPane },
                });
              }
              if (args[1] === "layout") return JSON.stringify({ result: { layout: layout() } });
              if (args[1] === "close") {
                closed = true;
                return JSON.stringify({ result: { type: "ok" } });
              }
              if (args[1] === "resize")
                return JSON.stringify({
                  result: {
                    type: "pane_resize",
                    resize: {
                      pane_id: "child",
                      changed: true,
                      focused_pane_id: "root-pane",
                      layout: layout(),
                    },
                  },
                });
              throw new Error("unexpected");
            });
            const proof = makeProof(owner);
            let boundaryKnown = false;
            const guard = createGuard(owner, runner, {
              childEvidence: async (id) => (id === "child" ? proof : undefined),
              resizeBoundary: async () =>
                boundaryKnown ? { complete: true, affected: ["root-pane", "child"] } : undefined,
            });
            const input = {
              kind,
              paneId: "child",
              generation: owner.generation,
              direction: "down" as const,
              amount: 0.1,
            };
            expect((await guard.execute({ ...input, paneId: "root-pane" })).status).toBe(
              "rejected",
            );
            expect((await guard.execute({ ...input, paneId: "unrelated" })).status).toBe(
              "rejected",
            );
            if (kind === "resize") expect((await guard.execute(input)).status).toBe("rejected");
            boundaryKnown = true;
            if (kind === "resize") {
              expect((await guard.execute(input)).status).toBe("rejected");
              foreignPresent = false;
            }
            expect((await guard.execute(input)).status).toBe("applied");
            expect(runner.mock.calls.filter((call) => call[1][1] === kind)).toHaveLength(1);
          },
          { teardown: (owner) => owner.finishUnknown() },
        );
      },
    );
    it("rejects child evidence from another Herdr socket or expired launch", async () => {
      await withOwner("target-evidence-", async ({ owner }) => {
        const runner = vi.fn<Runner>(async () => JSON.stringify({ result: { pane: childPane } }));
        let socketPath = "/wrong";
        let expiresAt = Date.now() + 60000;
        const guard = createGuard(owner, runner, {
          childEvidence: async () => makeProof(owner, { socketPath, expiresAt }),
        });
        const input = {
          kind: "run" as const,
          paneId: "child",
          command: "echo x",
          generation: owner.generation,
        };
        expect((await guard.execute(input)).status).toBe("rejected");
        socketPath = "/s";
        expiresAt = Date.now() - 1;
        expect((await guard.execute(input)).status).toBe("rejected");
        expect(runner).not.toHaveBeenCalled();
      });
    });
    it("accepts a live child when heartbeat refreshes only the evidence expiry", async () => {
      await withOwner("target-heartbeat-refresh-", async ({ owner }) => {
        const runner = vi.fn<Runner>(async (_path, args) => {
          if (args[1] === "get") return JSON.stringify({ result: { pane: childPane } });
          if (args[1] === "run") return "";
          throw new Error("unexpected command");
        });
        let refresh = 0;
        const guard = createGuard(owner, runner, {
          childEvidence: async () =>
            makeProof(owner, { expiresAt: Date.now() + 60_000 + refresh++ }),
        });

        const result = await guard.execute({
          kind: "run",
          paneId: "child",
          generation: owner.generation,
          command: "fixture-only",
        });

        expect(result.status).toBe("applied");
        expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
      });
    });
    it("rejects evidence that expires while the final preflight is stalled", async () => {
      await withOwner("target-expiry-window-", async ({ owner }) => {
        const bridge = createDeferredBridge();
        const runner = createSecondGetGateBridgeRunner(
          bridge,
          JSON.stringify({ result: { pane: childPane } }),
        );
        let now = Date.now();
        const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
        try {
          const proof = makeProof(owner, { expiresAt: now + 60000 });
          const guard = createGuard(owner, runner, { childEvidence: async () => proof });
          const operation = guard.execute({
            kind: "run" as const,
            paneId: "child",
            command: "echo x",
            generation: owner.generation,
          });
          await bridge.ready;
          now += 70000;
          bridge.open(JSON.stringify({ result: { pane: childPane } }));
          const result = await operation;
          expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(0);
          expect(result.status).toBe("rejected");
          if (result.status !== "rejected") throw new Error("unexpected status");
          expect(result.reason).toBe("precondition-lost");
        } finally {
          clock.mockRestore();
        }
      });
    });
    it("binds matching and dispatch to the request captured at execute time", async () => {
      await withOwner(
        "target-input-capture-",
        async ({ owner }) => {
          const runner = vi.fn<Runner>(async (_path, args) => {
            if (args[1] === "get") return JSON.stringify({ result: { pane: childPane } });
            if (args[1] === "run") return "";
            throw new Error("unexpected");
          });
          const proof = makeProof(owner);
          const guard = createGuard(owner, runner, { childEvidence: async () => proof });
          const input = {
            kind: "run" as const,
            paneId: "child",
            command: "echo x",
            generation: owner.generation,
          };
          const pending = guard.execute(input);
          // The caller keeps mutating its object after dispatching; the queued
          // preflight must stay bound to the request as captured.
          input.paneId = "unrelated";
          input.command = "echo replaced";
          const result = await pending;
          expect(result.status).toBe("applied");
          const dispatched = runner.mock.calls.filter((call) => call[1][1] === "run");
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0][1]).toEqual(["pane", "run", "child", "echo x"]);
        },
        { teardown: (owner) => owner.finishUnknown() },
      );
    });
    it("does not dispatch run without child attribution", async () => {
      await withOwner("target-no-proof-", async ({ owner }) => {
        const runner = vi.fn<Runner>();
        const guard = createGuard(owner, runner);
        const result = await guard.execute({
          kind: "run",
          paneId: "child",
          command: "echo x",
          generation: owner.generation,
        });
        expect(result.status).toBe("rejected");
        expect(runner).not.toHaveBeenCalled();
      });
    });
    it("quarantines unknown split results and rejects queued work without retry", async () => {
      await withOwner("target-unknown-", async ({ owner }) => {
        const { runner, rejectSplit, started } = createSplitHangRunner();
        const guard = createGuard(owner, runner);
        const input = splitInput(owner);
        const first = guard.execute(input);
        await started;
        const queued = guard.execute(input);
        rejectSplit(new Error("lost"));
        expect((await first).status).toBe("unknown");
        expect((await queued).status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(1);
      });
    });
    it("rejects stale generation and marker failure before dispatch", async () => {
      await withOwner("target-marker-", async ({ owner, dir }) => {
        const runner = vi.fn<Runner>(async () => JSON.stringify({ result: { pane: rootPane } }));
        const guard = createGuard(owner, runner);
        expect((await guard.execute({ ...splitInput(owner), generation: "stale" })).status).toBe(
          "rejected",
        );
        await rm(dir, { recursive: true, force: true });
        expect((await guard.execute(splitInput(owner))).status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(0);
      });
    });
    it("quarantines a result when the root changes during dispatch", async () => {
      let current = observation;
      await withOwner(
        "target-revoke-",
        async ({ owner }) => {
          const runner = vi.fn<Runner>(async (_path, args) => {
            if (args[1] === "get")
              return JSON.stringify({
                result: { pane: args[2] === "root-pane" ? rootPane : childPane },
              });
            if (args[1] === "split") {
              current = { ...current, route: "other" };
              return JSON.stringify({ result: { pane: childPane } });
            }
            throw new Error("unexpected");
          });
          const guard = createGuard(owner, runner);
          const input = splitInput(owner);
          expect((await guard.execute(input)).status).toBe("unknown");
          current = observation;
          expect((await guard.execute(input)).status).toBe("rejected");
          expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(1);
        },
        { observe: async () => current },
      );
    });
    it("rejects rollback requests whose kind changes through an accessor", async () => {
      await withOwner("target-rollback-accessor-", async ({ owner }) => {
        const runner = vi.fn<Runner>(async (_path, args) => {
          if (args[1] === "get")
            return JSON.stringify({
              result: { pane: args[2] === "root-pane" ? rootPane : childPane },
            });
          if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
          if (args[1] === "run") return "";
          throw new Error("unexpected");
        });
        const guard = createGuard(owner, runner);
        const split = await guard.execute(splitInput(owner));
        expect(split.status).toBe("applied");

        let kindReads = 0;
        const input = Object.defineProperties(
          { paneId: "child", generation: owner.generation, command: "echo unauthorized" },
          {
            kind: {
              enumerable: true,
              get: () => (kindReads++ === 0 ? "close" : "run"),
            },
          },
        );
        const result = await guard.executeRollbackClose(input as never, split);

        expect(result.status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(0);
        expect(runner.mock.calls.filter((call) => call[1][1] === "close")).toHaveLength(0);
      });
    });
    it("never calls a failed child read a successful close", async () => {
      await withOwner("target-close-unknown-", async ({ owner }) => {
        let dispatched = false;
        const runner = vi.fn<Runner>(async (_path, args) => {
          if (args[1] === "close") {
            dispatched = true;
            return JSON.stringify({ result: { type: "ok" } });
          }
          if (args[1] === "get") {
            if (dispatched) throw new Error("read timeout");
            return JSON.stringify({ result: { pane: childPane } });
          }
          throw new Error("unexpected");
        });
        const proof = makeProof(owner);
        const guard = createGuard(owner, runner, { childEvidence: async () => proof });
        const input = { kind: "close" as const, paneId: "child", generation: owner.generation };
        expect((await guard.execute(input)).status).toBe("unknown");
        expect((await guard.execute(input)).status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "close")).toHaveLength(1);
      });
    });
    it("classifies an applied close from the pre-operation proof, not post-close evidence", async () => {
      await withOwner(
        "target-close-proof-",
        async ({ owner }) => {
          let closed = false;
          const missing = Object.assign(new Error("missing"), {
            code: 1,
            stdout: JSON.stringify({
              id: "1",
              error: { code: "pane_not_found", message: "missing" },
            }),
          });
          const runner = vi.fn<Runner>(async (_path, args) => {
            if (args[1] === "get") {
              if (args[2] === "child" && closed) throw missing;
              return JSON.stringify({ result: { pane: childPane } });
            }
            if (args[1] === "close") {
              closed = true;
              return JSON.stringify({ result: { type: "ok" } });
            }
            throw new Error("unexpected");
          });
          const proof = makeProof(owner);
          const guard = createGuard(owner, runner, {
            // A real provider resolves the pane, so its evidence vanishes with the pane.
            childEvidence: async (id) => (id === "child" && !closed ? proof : undefined),
          });
          const result = await guard.execute({
            kind: "close" as const,
            paneId: "child",
            generation: owner.generation,
          });
          expect(result.status).toBe("applied");
          expect(runner.mock.calls.filter((call) => call[1][1] === "close")).toHaveLength(1);
        },
        { teardown: (owner) => owner.finishUnknown() },
      );
    });
    it("stops new and queued operations while shutdown waits for an in-flight result", async () => {
      await withOwner("target-shutdown-", async ({ owner, dir }) => {
        const { runner, rejectSplit, started } = createSplitHangRunner();
        const guard = createGuard(owner, runner);
        const input = splitInput(owner);
        const first = guard.execute(input);
        await started;
        const queued = guard.execute(input);
        const shutdown = guard.shutdown();
        expect((await guard.execute(input)).status).toBe("rejected");
        rejectSplit(new Error("lost"));
        expect((await first).status).toBe("unknown");
        expect((await queued).status).toBe("rejected");
        expect(await shutdown).toBe("retained");
        expect(
          await acquireGuard({ recoveryHome: dir, observe: async () => observation }),
        ).toBeUndefined();
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(1);
      });
    });
    it("does not dispatch an operation whose preflight overlaps shutdown", async () => {
      await withOwner("target-preflight-stop-", async ({ owner }) => {
        const bridge = createDeferredBridge();
        const runner = vi.fn<Runner>(async (_path, args) => {
          if (args[1] !== "get") throw new Error("must not dispatch");
          return bridge.hold();
        });
        const guard = createGuard(owner, runner);
        const operation = guard.execute(splitInput(owner));
        await bridge.ready;
        const stopped = guard.shutdown();
        bridge.open(rootPaneReply);
        expect((await operation).status).toBe("rejected");
        expect(await stopped).toBe("released");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(0);
      });
    });
    it("does not dispatch after the recovery marker is recorded if shutdown starts during the final target check", async () => {
      await withOwner("target-post-marker-stop-", async ({ owner }) => {
        const bridge = createDeferredBridge();
        const runner = createSecondGetGateBridgeRunner(bridge, rootPaneReply);
        const guard = createGuard(owner, runner);
        const operation = guard.execute(splitInput(owner));
        await bridge.ready;
        const shutdown = guard.shutdown();
        bridge.open(rootPaneReply);
        expect((await operation).status).toBe("rejected");
        expect(await shutdown).toBe("retained");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(0);
      });
    });
    it("does not dispatch when the owner itself starts shutdown during final preflight", async () => {
      await withOwner("target-owner-stop-", async ({ owner }) => {
        const bridge = createDeferredBridge();
        const runner = createSecondGetGateBridgeRunner(bridge, rootPaneReply);
        const guard = createGuard(owner, runner);
        const operation = guard.execute(splitInput(owner));
        await bridge.ready;
        expect(await owner.shutdown()).toBe("pending");
        bridge.open(rootPaneReply);
        expect((await operation).status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(0);
      });
    });
    it("does not dispatch rollback close when shutdown starts during final validation", async () => {
      await withOwner("target-rollback-stop-", async ({ owner }) => {
        let closeDispatches = 0;
        const runner = vi.fn<Runner>(async (_path, args) => {
          if (args[1] === "get")
            return JSON.stringify({
              result: { pane: args[2] === "root-pane" ? rootPane : childPane },
            });
          if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
          if (args[1] === "close") {
            closeDispatches += 1;
            return JSON.stringify({ result: { type: "ok" } });
          }
          throw new Error("unexpected");
        });
        const guard = createGuard(owner, runner);
        const split = await guard.execute(splitInput(owner));
        expect(split.status).toBe("applied");

        let releaseValidation!: () => void;
        const validationHeld = new Promise<void>((resolve) => {
          releaseValidation = resolve;
        });
        let notifyValidationStarted!: () => void;
        const validationStarted = new Promise<void>((resolve) => {
          notifyValidationStarted = resolve;
        });
        const rollback = guard.executeRollbackClose(
          { kind: "close", paneId: "child", generation: owner.generation },
          split,
          async () => {
            notifyValidationStarted();
            await validationHeld;
            return true;
          },
        );
        await validationStarted;
        const shutdown = guard.shutdown();
        releaseValidation();

        expect((await rollback).status).toBe("rejected");
        expect(closeDispatches).toBe(0);
        await shutdown;
      });
    });
    it("does not release the owner while a queued request is still in preflight", async () => {
      await withOwner("target-owner-preflight-", async ({ owner }) => {
        const bridge = createDeferredBridge();
        const runner = vi.fn<Runner>(async () => bridge.hold());
        const guard = createGuard(owner, runner);
        const operation = guard.execute(splitInput(owner));
        await bridge.ready;
        expect(await owner.shutdown()).toBe("pending");
        bridge.open(rootPaneReply);
        expect((await operation).status).toBe("rejected");
        expect(await owner.shutdown()).toBe("released");
      });
    });
  },
);

const observation251 = {
  ...observation,
  // The product Root observer canonicalizes server URLs into `URL.href` form
  // before guarding; fixtures must present the same canonical shape.
  server: { ...observation.server, version: "2.5.1", urls: ["http://127.0.0.1:3000/"] },
};
const observation232 = {
  ...observation,
  server: { ...observation.server, urls: ["http://127.0.0.1:3000/"] },
};

type LimitedOverrides = {
  readonly optIn?: boolean;
  readonly version?: string;
  readonly herdr?: string;
  readonly credential?: "present" | "missing" | "unknown";
  readonly authentication?: "authenticated" | "unauthenticated" | "failed" | "unknown";
  readonly onObserve?: () => void;
};

/** Real catalog policy `candidate-a-local-service-2.5.1` with valid non-secret evidence. */
function limitedAuth(owner: Owner, overrides: LimitedOverrides = {}): AuthRequest {
  const base: AuthRequest = {
    profile: "candidate-a-local-service-2.5.1",
    limitedUseOptIn: true,
    async observe() {
      const server = owner.getBinding().server;
      overrides.onObserve?.();
      return {
        server: {
          pid: server.pid,
          version: overrides.version ?? server.version,
          canonicalUrl: server.urls[0] ?? "",
        },
        herdrVersion: overrides.herdr ?? "0.9.4",
        protocolVersion: 22,
        credential: overrides.credential ?? "present",
        authentication: overrides.authentication ?? "authenticated",
      };
    },
  };
  if (overrides.optIn === false) return { ...base, limitedUseOptIn: false };
  return base;
}

function createSplitRunner() {
  return vi.fn<Runner>(async (_path, args) => {
    if (args[1] === "get")
      return JSON.stringify({
        result: { pane: args[2] === "root-pane" ? rootPane : childPane },
      });
    if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
    if (args[1] === "run") return "";
    throw new Error("unexpected command");
  });
}

describe.skipIf(process.platform !== "linux")(
  "limited-use auth capture in guarded mutations",
  () => {
    it("admits a guarded split for the opted-in 2.5.1 candidate through the pre-mutation re-auth", async () => {
      await withOwner(
        "limited-split-",
        async ({ owner }) => {
          let observes = 0;
          const auth = limitedAuth(owner, {
            optIn: true,
            onObserve: () => {
              observes += 1;
            },
          });
          const guard = createGuard(owner, createSplitRunner());
          expect(await guard.executeAttachSplit(splitInput(owner), auth)).toEqual({
            status: "applied",
            value: expect.objectContaining({ kind: "split" }),
          });
          expect(observes).toBeGreaterThanOrEqual(2);
        },
        { observe: async () => observation251 },
      );
    });

    it("admits a limited-use startup authority after a verified split", async () => {
      await withOwner(
        "limited-startup-",
        async ({ owner }) => {
          const runner = createSplitRunner();
          const guard = createGuard(owner, runner);
          const auth = limitedAuth(owner);
          const split = await guard.executeAttachSplit(splitInput(owner), auth);
          expect(split.status).toBe("applied");
          const registry = createRootLaunchRegistry(owner);
          const target = await registry.issue(
            split,
            {
              sessionId: "child-session",
              incarnation: 2,
              location: { directory: "/work", workspaceID: null },
            },
            "launch-gen",
          );
          if (!target) throw new Error("target missing");
          const authority = await registry.startupAuthority(target.launchId);
          const command = buildPassiveTargetCommand(target);
          if (!authority || !command) throw new Error("authority missing");
          const request = {
            kind: "run" as const,
            paneId: target.pane.paneId,
            command,
            generation: owner.generation,
          };
          expect((await guard.executeStartup(request, authority, auth)).status).toBe("applied");
          expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
        },
        { observe: async () => observation251 },
      );
    });

    it("keeps the captured limited-use decision when the caller mutates its auth afterwards", async () => {
      await withOwner(
        "limited-capture-",
        async ({ owner }) => {
          const guard = createGuard(owner, createSplitRunner());
          const auth = limitedAuth(owner);
          const pending = guard.executeAttachSplit(splitInput(owner), auth);
          (auth as { limitedUseOptIn?: boolean }).limitedUseOptIn = false;
          expect((await pending).status).toBe("applied");
        },
        { observe: async () => observation251 },
      );
    });

    it("rejects limited-use mutations without the exact opt-in flag", async () => {
      await withOwner(
        "limited-optin-",
        async ({ owner }) => {
          const runner = vi.fn<Runner>(async () => {
            throw new Error("must not dispatch");
          });
          const guard = createGuard(owner, runner);
          const { limitedUseOptIn: _omitted, ...withoutFlag } = limitedAuth(owner);
          expect(await guard.executeAttachSplit(splitInput(owner), withoutFlag)).toEqual({
            status: "rejected",
            reason: "auth-denied",
          });
          expect(
            await guard.executeAttachSplit(splitInput(owner), limitedAuth(owner, { optIn: false })),
          ).toEqual({ status: "rejected", reason: "auth-denied" });
          expect(runner.mock.calls).toHaveLength(0);
        },
        { observe: async () => observation251 },
      );
    });

    it("rejects limited-use mutations on invalid authentication evidence", async () => {
      await withOwner(
        "limited-evidence-",
        async ({ owner }) => {
          const runner = vi.fn<Runner>(async () => {
            throw new Error("must not dispatch");
          });
          const guard = createGuard(owner, runner);
          const cases = [
            limitedAuth(owner, { optIn: true, version: "2.3.2" }),
            limitedAuth(owner, { optIn: true, herdr: "0.9.3" }),
            limitedAuth(owner, { optIn: true, credential: "missing" }),
            limitedAuth(owner, { optIn: true, authentication: "failed" }),
          ];
          for (const auth of cases) {
            expect(await guard.executeAttachSplit(splitInput(owner), auth)).toEqual({
              status: "rejected",
              reason: "auth-denied",
            });
          }
          expect(runner.mock.calls).toHaveLength(0);
        },
        { observe: async () => observation251 },
      );
    });

    it("rejects limited-use mutations when ownership validation fails", async () => {
      let poisoned = false;
      await withOwner(
        "limited-owner-",
        async ({ owner }) => {
          // Acquisition is complete before `run` executes; only the validation
          // reads below see a moved pane identity.
          poisoned = true;
          const runner = vi.fn<Runner>(async () => {
            throw new Error("must not dispatch");
          });
          const guard = createGuard(owner, runner);
          const result = await guard.executeAttachSplit(splitInput(owner), limitedAuth(owner));
          expect(result.status).toBe("rejected");
          if (result.status !== "rejected") throw new Error("unexpected status");
          expect(result.reason).toBe("owner-invalid");
          expect(runner.mock.calls).toHaveLength(0);
        },
        {
          observe: async () =>
            poisoned
              ? { ...observation251, pane: { ...observation251.pane, paneId: "moved" } }
              : observation251,
        },
      );
    });

    it("keeps the 2.4.2 candidate and approved-profile contracts unchanged", async () => {
      await withOwner(
        "limited-contract-",
        async ({ owner }) => {
          const runner = createSplitRunner();
          const guard = createGuard(owner, runner);
          expect(
            await guard.executeAttachSplit(splitInput(owner), {
              ...limitedAuth(owner),
              profile: "candidate-a-local-service-2.4.2",
            }),
          ).toEqual({ status: "rejected", reason: "auth-denied" });
          expect(runner.mock.calls).toHaveLength(0);
        },
        { observe: async () => observation251 },
      );
      await withOwner(
        "limited-approved-",
        async ({ owner }) => {
          const guard = createGuard(owner, createSplitRunner());
          const approved = await guard.executeAttachSplit(splitInput(owner), fixtureAuth(owner));
          expect(approved.status).toBe("applied");
        },
        { observe: async () => observation232 },
      );
    });
  },
);

/**
 * Shared fixture for startup-authority command consistency: the authority record
 * and the dispatched command must be built from the same env snapshot and
 * diagnostic correlation, as the real attach path does.
 */
async function issueStartupFixture(
  owner: Owner,
  environment: Readonly<NodeJS.ProcessEnv>,
  diagnosticCorrelation?: {
    readonly rootCorrelation: number;
    readonly childCorrelation: number;
    readonly runtimeInstanceId?: string;
  },
) {
  const runner = createSplitRunner();
  const guard = createGuard(owner, runner);
  const auth = limitedAuth(owner);
  const split = await guard.executeAttachSplit(splitInput(owner), auth);
  expect(split.status).toBe("applied");
  const registry = createRootLaunchRegistry(owner);
  const target = await registry.issue(
    split,
    {
      sessionId: "child-session",
      incarnation: 2,
      location: { directory: "/work", workspaceID: null },
    },
    "launch-gen",
  );
  if (!target) throw new Error("target missing");
  const authority = await registry.startupAuthority(
    target.launchId,
    environment,
    diagnosticCorrelation,
  );
  const command = buildPassiveTargetCommand(target, environment, diagnosticCorrelation);
  if (!authority || !command) throw new Error("authority missing");
  return { runner, guard, auth, target, authority, command };
}

function startupRequest(
  target: { readonly pane: { readonly paneId: string } },
  command: string,
  owner: Owner,
) {
  return {
    kind: "run" as const,
    paneId: target.pane.paneId,
    command,
    generation: owner.generation,
  };
}

const debugEnvironment = { HERDR_CHILD_PANES_DEBUG: "1" };
const startupCorrelation = {
  rootCorrelation: 1,
  childCorrelation: 4,
  runtimeInstanceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

describe.skipIf(process.platform !== "linux")("startup authority command consistency", () => {
  it("admits a debug-enabled correlated 2.5.1 startup built from the same command snapshot", async () => {
    await withOwner(
      "startup-debug-",
      async ({ owner }) => {
        const { runner, guard, auth, target, authority, command } = await issueStartupFixture(
          owner,
          debugEnvironment,
          startupCorrelation,
        );
        // The launched child command must carry the diagnostic correlation.
        expect(command).toContain("HERDR_CHILD_PANES_DIAGNOSTIC_ROOT=1");
        expect(command).toContain("HERDR_CHILD_PANES_DIAGNOSTIC_CHILD=4");
        expect(command).toContain(
          "HERDR_CHILD_PANES_DIAGNOSTIC_INSTANCE='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'",
        );
        expect(
          (await guard.executeStartup(startupRequest(target, command, owner), authority, auth))
            .status,
        ).toBe("applied");
        expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
      },
      { observe: async () => observation251 },
    );
  });

  it("rejects a dispatch command tampered after authority issuance", async () => {
    await withOwner(
      "startup-tamper-",
      async ({ owner }) => {
        const { runner, guard, auth, target, authority, command } = await issueStartupFixture(
          owner,
          debugEnvironment,
          startupCorrelation,
        );
        expect(
          await guard.executeStartup(
            startupRequest(target, `${command} echo tampered`, owner),
            authority,
            auth,
          ),
        ).toEqual({ status: "rejected", reason: "startup-invalid" });
        expect(
          (await guard.executeStartup(startupRequest(target, command, owner), authority, auth))
            .status,
        ).toBe("applied");
        expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
      },
      { observe: async () => observation251 },
    );
  });

  it("keeps the one-use startup authority consumed after a debug-enabled startup", async () => {
    await withOwner(
      "startup-replay-",
      async ({ owner }) => {
        const { runner, guard, auth, target, authority, command } = await issueStartupFixture(
          owner,
          debugEnvironment,
          startupCorrelation,
        );
        const request = startupRequest(target, command, owner);
        expect((await guard.executeStartup(request, authority, auth)).status).toBe("applied");
        expect(await guard.executeStartup(request, authority, auth)).toEqual({
          status: "rejected",
          reason: "startup-invalid",
        });
        expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
      },
      { observe: async () => observation251 },
    );
  });

  it("keeps the debug-disabled identical-command path working", async () => {
    await withOwner(
      "startup-plain-",
      async ({ owner }) => {
        const { runner, guard, auth, target, authority, command } = await issueStartupFixture(
          owner,
          process.env,
        );
        expect(command).not.toContain("HERDR_CHILD_PANES_DIAGNOSTIC_ROOT");
        expect(
          (await guard.executeStartup(startupRequest(target, command, owner), authority, auth))
            .status,
        ).toBe("applied");
        expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
      },
      { observe: async () => observation251 },
    );
  });
});
