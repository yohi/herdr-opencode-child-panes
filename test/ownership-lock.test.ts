import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { acquireOwnershipLock } from "../src/ownership-lock.js";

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
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      const output = await new Promise<string>((resolve, reject) => {
        child.stdout.once("data", (data: Buffer) => resolve(data.toString()));
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`child exited early: ${code}`)));
      });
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
