import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireGuard, resolveRecoveryRoot } from "../src/ownership-guard.js";
import { acquireOwnershipLock } from "../src/ownership-lock.js";
import type { RuntimeDiagnostics } from "../src/runtime-diagnostics.js";

/**
 * Lets a test fail every content write on an exclusively created marker file:
 * the create succeeded, so the inode exists, but its content is unknown.
 */
const markerWriteControls = vi.hoisted(() => ({ failMarkerWrites: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  async function guardOpen(...args: Parameters<typeof actual.open>) {
    const handle = await actual.open(...args);
    if (!markerWriteControls.failMarkerWrites || args[1] !== "wx") return handle;
    return new Proxy(handle, {
      get(target, property) {
        if (property === "writeFile") {
          return async () => {
            throw Object.assign(new Error("injected marker write failure"), { code: "EIO" });
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function"
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }
  return { ...actual, open: guardOpen };
});

const root = {
  server: { pid: 1234, version: "2.3.2", urls: ["http://127.0.0.1:9999"] },
  route: "root",
  session: { id: "root", created: 10, parent: null },
  pane: {
    herdrSession: "h",
    socketPath: "/run/h",
    paneId: "p",
    terminalId: "t",
    workspaceId: "w",
    tabId: "b",
  },
  passive: false,
};
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform !== "linux")("ownership guard", () => {
  it("records fixed owner lock and revocation categories without root identity", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const records: Array<{ event: string; outcome: string }> = [];
    const diagnostics: RuntimeDiagnostics = {
      record(event, outcome) {
        records.push({ event, outcome });
      },
      correlateChild: () => 1,
      flush: async () => {},
      path: () => "",
    };
    let observed = structuredClone(root);
    const guard = await acquireGuard({
      recoveryHome: dir,
      observe: async () => observed,
      diagnostics,
    });
    expect(guard).toBeDefined();
    if (!guard) throw new Error("missing owner");

    observed = { ...observed, pane: { ...observed.pane, terminalId: "changed-terminal" } };
    expect(await guard.validate()).toBe(false);
    expect(records).toContainEqual({ event: "ownership.guard", outcome: "owner-acquired" });
    expect(records).toContainEqual({ event: "ownership.validation", outcome: "pane-mismatch" });
    expect(JSON.stringify(records)).not.toContain(root.session.id);
    await guard.release();
  });

  it("blocks takeover after an unresolved mutation and preserves the marker across server restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    let observed = structuredClone(root);
    const first = await acquireGuard({ recoveryHome: dir, observe: async () => observed });
    expect(first).toBeDefined();
    if (!first) throw new Error("missing owner");
    expect(await first.begin()).toBe(true);
    first.finishUnknown();
    await first.release();
    observed = { ...observed, server: { ...observed.server, pid: 1235 } };
    expect(
      await acquireGuard({ recoveryHome: dir, observe: async () => observed }),
    ).toBeUndefined();
  });

  it("revokes after root pane terminal changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    let observed = structuredClone(root);
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => observed });
    expect(guard).toBeDefined();
    if (!guard) throw new Error("missing owner");
    observed = { ...observed, pane: { ...observed.pane, terminalId: "new" } };
    expect(await guard.validate()).toBe(false);
    observed = structuredClone(root);
    expect(await guard.validate()).toBe(false);
    await guard.release();
  });

  it("rejects concurrent begin and release while an operation is in flight", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    expect(guard).toBeDefined();
    if (!guard) throw new Error("missing owner");
    const begins = await Promise.all([guard.begin(), guard.begin()]);
    expect(begins.filter(Boolean)).toHaveLength(1);
    expect(await guard.validate()).toBe(true);
    expect(await guard.release()).toBe(false);
    guard.finishUnknown();
    expect(await guard.release()).toBe(true);
  });
  it("keeps the marker across known operations and quarantines unknown operations", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    if (!guard) throw new Error("missing owner");
    expect(await guard.begin()).toBe(true);
    guard.finishKnown();
    expect(await guard.begin()).toBe(true);
    guard.finishUnknown();
    expect(await guard.begin()).toBe(false);
    await guard.release();
    expect(await acquireGuard({ recoveryHome: dir, observe: async () => root })).toBeUndefined();
  });
  it("removes its marker and releases only with matching independent empty-state evidence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    if (!guard) throw new Error("missing owner");
    expect(await guard.begin()).toBe(true);
    guard.finishKnown();
    expect(
      await guard.shutdown(async () => ({
        ownerGeneration: guard.generation,
        serverPid: root.server.pid,
        rootSessionId: root.session.id,
        rootIncarnation: root.session.created,
        source: "authoritative-herdr",
        inventoryComplete: true,
        outcomesReconciled: true,
        remainingPanes: [],
        unresolvedOperations: [],
      })),
    ).toBe("released");
    const successor = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    expect(successor).toBeDefined();
    if (successor) await successor.release();
  });
  it("preserves a marker when empty-state evidence is absent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    if (!guard) throw new Error("missing owner");
    expect(await guard.begin()).toBe(true);
    guard.finishKnown();
    expect(await guard.shutdown()).toBe("retained");
    expect(await acquireGuard({ recoveryHome: dir, observe: async () => root })).toBeUndefined();
  });
  it("releases the recovery lock when ownership lock acquisition fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const lock = await acquireOwnershipLock({
      server: {
        pid: root.server.pid,
        version: root.server.version,
        canonicalUrl: root.server.urls[0],
      },
      rootSessionId: root.session.id,
    });
    if (!lock) throw new Error("missing lock");
    try {
      expect(await acquireGuard({ recoveryHome: dir, observe: async () => root })).toBeUndefined();
    } finally {
      await lock.release();
    }
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    expect(guard).toBeDefined();
    await guard?.release();
  });
  it.each(["pane", "unresolved", "foreign", "unknown"] as const)(
    "retains the marker when shutdown sees %s",
    async (condition) => {
      const dir = await mkdtemp(join(tmpdir(), "guard-"));
      dirs.push(dir);
      const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
      if (!guard) throw new Error("missing owner");
      expect(await guard.begin()).toBe(true);
      if (condition === "unknown") guard.finishUnknown();
      else guard.finishKnown();
      if (condition === "foreign")
        await writeFile(
          guard.markerPath,
          JSON.stringify({ version: 1, generation: "other-owner" }),
        );
      expect(
        await guard.shutdown(async () => ({
          source: "authoritative-herdr",
          ownerGeneration: guard.generation,
          serverPid: root.server.pid,
          rootSessionId: root.session.id,
          rootIncarnation: root.session.created,
          inventoryComplete: true,
          outcomesReconciled: true,
          remainingPanes: condition === "pane" ? ["pane"] : [],
          unresolvedOperations: condition === "unresolved" ? ["operation"] : [],
        })),
      ).toBe("retained");
      expect(await readFile(guard.markerPath, "utf8")).toBeTruthy();
      expect(await acquireGuard({ recoveryHome: dir, observe: async () => root })).toBeUndefined();
    },
  );
  it("retains both markers if the clearing path is occupied", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    if (!guard) throw new Error("missing owner");
    expect(await guard.begin()).toBe(true);
    guard.finishKnown();
    await writeFile(`${guard.markerPath}.clearing`, "foreign");
    expect(
      await guard.shutdown(async () => ({
        source: "authoritative-herdr",
        ownerGeneration: guard.generation,
        serverPid: root.server.pid,
        rootSessionId: root.session.id,
        rootIncarnation: root.session.created,
        inventoryComplete: true,
        outcomesReconciled: true,
        remainingPanes: [],
        unresolvedOperations: [],
      })),
    ).toBe("retained");
    expect(await readFile(`${guard.markerPath}.clearing`, "utf8")).toBe("foreign");
    expect(await readFile(guard.markerPath, "utf8")).toBeTruthy();
  });
  it("records and retains a marker whose content write failed after creation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-partial-"));
    dirs.push(dir);
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    if (!guard) throw new Error("missing owner");
    markerWriteControls.failMarkerWrites = true;
    try {
      expect(await guard.begin()).toBe(false);
      expect(await lstat(guard.markerPath)).toBeTruthy();
    } finally {
      markerWriteControls.failMarkerWrites = false;
    }
    expect(await guard.shutdown()).toBe("retained");
    expect(await acquireGuard({ recoveryHome: dir, observe: async () => root })).toBeUndefined();
  });
  it("rejects a begin whose identity validation overlaps shutdown", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    let resolve!: (value: typeof root) => void;
    let delayed = false;
    const guard = await acquireGuard({
      recoveryHome: dir,
      observe: async () =>
        delayed
          ? new Promise<typeof root>((r) => {
              resolve = r;
            })
          : root,
    });
    if (!guard) throw new Error("missing owner");
    delayed = true;
    const begin = guard.begin();
    guard.stopAccepting();
    resolve(root);
    expect(await begin).toBe(false);
    expect(await guard.shutdown()).toBe("released");
  });

  it("rejects corrupt markers, non-root and passive clients", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => root });
    expect(guard).toBeDefined();
    if (!guard) throw new Error("missing owner");
    expect(await guard.begin()).toBe(true);
    const marker = await readFile(guard.markerPath, "utf8");
    expect(marker).not.toContain("http://");
    await writeFile(guard.markerPath, "bad");
    expect(await guard.validate()).toBe(false);
    guard.finishUnknown();
    await guard.release();
    expect(await acquireGuard({ recoveryHome: dir, observe: async () => root })).toBeUndefined();
    expect(
      await acquireGuard({ recoveryHome: dir, observe: async () => ({ ...root, passive: true }) }),
    ).toBeUndefined();
    expect(
      await acquireGuard({
        recoveryHome: dir,
        observe: async () => ({ ...root, session: { ...root.session, parent: "other" } }),
      }),
    ).toBeUndefined();
  });

  it("rejects missing terminal identity and a different routed session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    expect(
      await acquireGuard({
        recoveryHome: dir,
        observe: async () => ({ ...root, pane: { ...root.pane, terminalId: "" } }),
      }),
    ).toBeUndefined();
    expect(
      await acquireGuard({ recoveryHome: dir, observe: async () => ({ ...root, route: "other" }) }),
    ).toBeUndefined();
  });

  it("does not authorize a stale generation or a validation racing release", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    let resolve!: (value: typeof root) => void;
    let delayed = false;
    const guard = await acquireGuard({
      recoveryHome: dir,
      observe: async () =>
        delayed
          ? new Promise<typeof root>((r) => {
              resolve = r;
            })
          : root,
    });
    expect(guard).toBeDefined();
    if (!guard) throw new Error("missing owner");
    expect(await guard.validate("obsolete")).toBe(false);
    delayed = true;
    const check = guard.validate(guard.generation);
    await guard.release();
    resolve(root);
    expect(await check).toBe(false);
  });

  it.each([
    ["server restart", { ...root, server: { ...root.server, pid: 4567 } }],
    ["root route switch", { ...root, route: "elsewhere" }],
    ["pane replacement", { ...root, pane: { ...root.pane, paneId: "other" } }],
  ])("revokes generation on %s", async (_name, changed) => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    let current = root;
    const guard = await acquireGuard({ recoveryHome: dir, observe: async () => current });
    if (!guard) throw new Error("missing owner");
    current = changed;
    expect(await guard.validate(guard.generation)).toBe(false);
    current = root;
    expect(await guard.validate(guard.generation)).toBe(false);
    await guard.release();
  });

  it.each([
    ["empty", ""],
    ["relative", "relative/anchor"],
  ])("fails closed when the recovery anchor is %s", async (_name, anchor) => {
    expect(resolveRecoveryRoot(undefined)).toBeUndefined();
    expect(resolveRecoveryRoot(anchor)).toBeUndefined();
    expect(await acquireGuard({ recoveryHome: anchor, observe: async () => root })).toBeUndefined();
  });

  it("derives the recovery root from the anchor and not from the environment", () => {
    const previousStateHome = process.env.XDG_STATE_HOME;
    const previousHome = process.env.HOME;
    try {
      process.env.XDG_STATE_HOME = "/tmp/env-fragmented-state";
      process.env.HOME = "/tmp/env-fragmented-home";
      expect(resolveRecoveryRoot("/anchor")).toBe(
        "/anchor/.local/state/opencode-herdr-child-panes/recovery",
      );
    } finally {
      // biome-ignore lint/performance/noDelete: assigning undefined leaves the "undefined" string in the environment; removing the key requires delete
      if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = previousStateHome;
      // biome-ignore lint/performance/noDelete: assigning undefined leaves the "undefined" string in the environment; removing the key requires delete
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  });

  it("denies a competing same-root acquisition from a different recovery anchor", async () => {
    // R02: the recovery scope must not fragment across caller-provided anchors.
    const dirA = await mkdtemp(join(tmpdir(), "guard-anchor-a-"));
    const dirB = await mkdtemp(join(tmpdir(), "guard-anchor-b-"));
    dirs.push(dirA, dirB);
    const first = await acquireGuard({ recoveryHome: dirA, observe: async () => root });
    expect(first).toBeDefined();
    if (!first) throw new Error("missing owner");
    expect(await acquireGuard({ recoveryHome: dirB, observe: async () => root })).toBeUndefined();
    await first.release();
    const successor = await acquireGuard({ recoveryHome: dirB, observe: async () => root });
    expect(successor).toBeDefined();
    await successor?.release();
  });
});
