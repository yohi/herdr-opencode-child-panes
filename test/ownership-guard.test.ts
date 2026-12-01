import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireGuard } from "../src/ownership-guard.js";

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
  it("blocks takeover after an unresolved mutation and preserves the marker across server restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    let observed = structuredClone(root);
    const first = await acquireGuard({ directory: dir, observe: async () => observed });
    expect(first).toBeDefined();
    if (!first) throw new Error("missing owner");
    expect(await first.begin()).toBe(true);
    first.finishUnknown();
    await first.release();
    observed = { ...observed, server: { ...observed.server, pid: 1235 } };
    expect(await acquireGuard({ directory: dir, observe: async () => observed })).toBeUndefined();
  });

  it("revokes after root pane terminal changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    let observed = structuredClone(root);
    const guard = await acquireGuard({ directory: dir, observe: async () => observed });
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
    const guard = await acquireGuard({ directory: dir, observe: async () => root });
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
    const guard = await acquireGuard({ directory: dir, observe: async () => root });
    if (!guard) throw new Error("missing owner");
    expect(await guard.begin()).toBe(true);
    guard.finishKnown();
    expect(await guard.begin()).toBe(true);
    guard.finishUnknown();
    expect(await guard.begin()).toBe(false);
    await guard.release();
    expect(await acquireGuard({ directory: dir, observe: async () => root })).toBeUndefined();
  });

  it("rejects corrupt markers, non-root and passive clients", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    const guard = await acquireGuard({ directory: dir, observe: async () => root });
    expect(guard).toBeDefined();
    if (!guard) throw new Error("missing owner");
    expect(await guard.begin()).toBe(true);
    const marker = await readFile(guard.markerPath, "utf8");
    expect(marker).not.toContain("http://");
    await writeFile(guard.markerPath, "bad");
    expect(await guard.validate()).toBe(false);
    guard.finishUnknown();
    await guard.release();
    expect(await acquireGuard({ directory: dir, observe: async () => root })).toBeUndefined();
    expect(
      await acquireGuard({ directory: dir, observe: async () => ({ ...root, passive: true }) }),
    ).toBeUndefined();
    expect(
      await acquireGuard({
        directory: dir,
        observe: async () => ({ ...root, session: { ...root.session, parent: "other" } }),
      }),
    ).toBeUndefined();
  });

  it("rejects missing terminal identity and a different routed session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    expect(
      await acquireGuard({
        directory: dir,
        observe: async () => ({ ...root, pane: { ...root.pane, terminalId: "" } }),
      }),
    ).toBeUndefined();
    expect(
      await acquireGuard({ directory: dir, observe: async () => ({ ...root, route: "other" }) }),
    ).toBeUndefined();
  });

  it("does not authorize a stale generation or a validation racing release", async () => {
    const dir = await mkdtemp(join(tmpdir(), "guard-"));
    dirs.push(dir);
    let resolve!: (value: typeof root) => void;
    let delayed = false;
    const guard = await acquireGuard({
      directory: dir,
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
    const guard = await acquireGuard({ directory: dir, observe: async () => current });
    if (!guard) throw new Error("missing owner");
    current = changed;
    expect(await guard.validate(guard.generation)).toBe(false);
    current = root;
    expect(await guard.validate(guard.generation)).toBe(false);
    await guard.release();
  });
});
