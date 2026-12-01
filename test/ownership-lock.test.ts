import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { acquireOwnershipLock, acquireRecoveryScopeLock } from "../src/ownership-lock.js";
import { readFirstStdout, spawnNodeScript } from "../test-support/herdr-child-process.js";

const server = { pid: 12345, version: "2.3.2", canonicalUrl: "http://127.0.0.1:4096" };
const leases: Array<{ release(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(leases.splice(0).map((lease) => lease.release()));
});

describe.skipIf(process.platform !== "linux")("Linux abstract ownership lock", () => {
  it("excludes a competing owner and permits independent roots and reacquisition", async () => {
    const key = { server, rootSessionId: "ses_root_test" };
    const first = await acquireOwnershipLock(key);
    expect(first).toBeDefined();
    if (!first) throw new Error("first lock unavailable");
    expect(first.isHeld()).toBe(true);
    leases.push(first);
    expect(await acquireOwnershipLock(key)).toBeUndefined();
    expect(
      await acquireOwnershipLock({
        ...key,
        server: { ...server, canonicalUrl: "http://localhost:4096" },
      }),
    ).toBeUndefined();
    const other = await acquireOwnershipLock({ server, rootSessionId: "ses_other_test" });
    expect(other).toBeDefined();
    if (!other) throw new Error("other lock unavailable");
    leases.push(other);
    await first.release();
    expect(first.isHeld()).toBe(false);
    await first.release();
    const successor = await acquireOwnershipLock(key);
    expect(successor).toBeDefined();
    if (successor) leases.push(successor);
  });

  it("excludes an independent process and releases the OS lock after abrupt exit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "herdr-lock-test-"));
    const source = await readFile(new URL("../src/ownership-lock.ts", import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const modulePath = join(directory, "lock.mjs");
    await writeFile(modulePath, compiled);
    const key = { server, rootSessionId: `ses_process_${process.pid}` };
    const script = `
      import { acquireOwnershipLock } from ${JSON.stringify(pathToFileURL(modulePath).href)};
      const lock = await acquireOwnershipLock(${JSON.stringify(key)});
      console.log(lock ? "ACQUIRED" : "DENIED");
      if (lock) process.stdin.resume();
    `;
    const child = spawnNodeScript(script);
    try {
      const output = await readFirstStdout(child, (code) => `child exited early: ${code}`);
      expect(output.trim()).toBe("ACQUIRED");
      expect(await acquireOwnershipLock(key)).toBeUndefined();
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGKILL");
      await exited;
      const successor = await acquireOwnershipLock(key);
      expect(successor).toBeDefined();
      if (successor) leases.push(successor);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform !== "linux")("Linux recovery scope lock", () => {
  it("excludes competing callers for the same root session regardless of marker path", async () => {
    const first = await acquireRecoveryScopeLock("ses_recovery_scope");
    expect(first).toBeDefined();
    if (!first) throw new Error("first recovery lock unavailable");
    leases.push(first);
    expect(await acquireRecoveryScopeLock("ses_recovery_scope")).toBeUndefined();
    const other = await acquireRecoveryScopeLock("ses_recovery_other");
    expect(other).toBeDefined();
    if (other) leases.push(other);
    await first.release();
    const successor = await acquireRecoveryScopeLock("ses_recovery_scope");
    expect(successor).toBeDefined();
    if (successor) leases.push(successor);
  });

  it("rejects a missing or empty root session id", async () => {
    expect(await acquireRecoveryScopeLock("")).toBeUndefined();
    expect(await acquireRecoveryScopeLock("   ")).toBeUndefined();
  });
});
