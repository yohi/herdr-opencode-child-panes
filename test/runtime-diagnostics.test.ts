import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntimeDiagnostics } from "../src/runtime-diagnostics.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function createDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "herdr-diagnostics-"));
  directories.push(directory);
  return directory;
}

describe("createRuntimeDiagnostics", () => {
  it("does not create output while disabled", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({ enabled: false, directory });

    diagnostics.record("management.start", "started");
    await diagnostics.flush();

    await expect(lstat(diagnostics.path())).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("writes only fixed fields and opaque correlations to private files", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({ enabled: true, directory });
    const childCorrelation = diagnostics.correlateChild("private-session-id");

    diagnostics.record("child.registration", "registered", { childCorrelation, elapsedMs: 12 });
    await diagnostics.flush();

    const logPath = diagnostics.path();
    const [line] = (await readFile(logPath, "utf8")).trim().split("\n");
    const record: unknown = JSON.parse(line);
    expect(record).toMatchObject({
      event: "child.registration",
      outcome: "registered",
      childCorrelation: 1,
      elapsedMs: 12,
    });
    expect(record).toMatchObject({
      rootCorrelation: expect.any(Number),
    });
    expect(line).not.toContain("private-session-id");
    expect((await lstat(join(directory, "instances"))).mode & 0o777).toBe(0o700);
    expect((await lstat(dirname(logPath))).mode & 0o777).toBe(0o700);
    expect((await lstat(logPath)).mode & 0o777).toBe(0o600);
  });

  it("keeps the log within its configured byte limit", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({ enabled: true, directory, maxBytes: 120 });

    diagnostics.record("event.normalization", "accepted");
    diagnostics.record("event.normalization", "accepted");
    await diagnostics.flush();

    expect((await lstat(diagnostics.path())).size).toBeLessThanOrEqual(120);
  });

  it("bounds pending records while the quota lock is held", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({
      enabled: true,
      directory,
      maxPendingBytes: 1_024,
    });
    await mkdir(join(directory, ".quota-lock"), { mode: 0o700 });

    for (let index = 0; index < 1_000; index += 1) {
      diagnostics.record("activation.setup", "root", { count: index });
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    await rm(join(directory, ".quota-lock"), { recursive: true });
    await diagnostics.flush();

    const log = await readFile(diagnostics.path(), "utf8");
    expect(Buffer.byteLength(log)).toBeLessThanOrEqual(1_024);
    expect(log.split("\n").filter(Boolean).length).toBeLessThan(10);
  });

  it("reserves pending capacity for important records when summaries are queued", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({
      enabled: true,
      directory,
      maxPendingBytes: 1_024,
    });
    await mkdir(join(directory, ".quota-lock"), { mode: 0o700 });

    for (let index = 0; index < 100; index += 1) {
      diagnostics.record("diagnostic.summary", "noise-suppressed", {
        count: index,
        category: "event.normalization:unsupported",
      });
    }
    diagnostics.record("activation.setup", "root");
    await rm(join(directory, ".quota-lock"), { recursive: true });
    await diagnostics.flush();

    const log = await readFile(diagnostics.path(), "utf8");
    expect(log).toContain('"event":"activation.setup"');
    expect(Buffer.byteLength(log)).toBeLessThanOrEqual(1_024);
  });

  it("releases pending accounting after a write failure", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({
      enabled: true,
      directory,
      maxPendingBytes: 1_024,
    });
    const logPath = diagnostics.path();
    await mkdir(dirname(logPath), { mode: 0o700, recursive: true });
    await mkdir(logPath, { mode: 0o700 });

    diagnostics.record("activation.setup", "root");
    await diagnostics.flush();

    await rm(logPath, { recursive: true });
    diagnostics.record("activation.setup", "root");
    await diagnostics.flush();

    expect((await readFile(logPath, "utf8")).match(/"event":"activation\.setup"/g)).toHaveLength(1);
  });

  it("does not propagate diagnostic warning failures to its caller", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({
      enabled: true,
      directory,
      maxPendingBytes: 0,
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {
      throw new Error("diagnostic warning sink failed");
    });

    try {
      expect(() => diagnostics.record("activation.setup", "root")).not.toThrow();
      await expect(diagnostics.flush()).resolves.toBeUndefined();
    } finally {
      warning.mockRestore();
    }
  });

  it("assigns each process a unique runtime instance and records process and build identity", async () => {
    const directory = await createDirectory();
    const first = createRuntimeDiagnostics({
      enabled: true,
      directory,
      buildIdentity: "sha256:first-build",
      processStartedAt: "2026-12-14T00:00:00.000Z",
    });
    const second = createRuntimeDiagnostics({
      enabled: true,
      directory,
      buildIdentity: "sha256:second-build",
      processStartedAt: "2026-12-14T00:00:01.000Z",
    });

    first.record("activation.setup", "root");
    second.record("activation.setup", "root");
    await Promise.all([first.flush(), second.flush()]);

    expect(first.instanceId()).not.toBe(second.instanceId());
    const firstLog = await readFile(first.path(), "utf8");
    const secondLog = await readFile(second.path(), "utf8");
    expect(firstLog).toContain(first.instanceId());
    expect(firstLog).toContain("sha256:first-build");
    expect(firstLog).toContain("processId");
    expect(firstLog).toContain("2026-12-14T00:00:00.000Z");
    expect(secondLog).toContain("sha256:second-build");
    expect(secondLog).not.toContain("sha256:first-build");
  });

  it("keeps root and child correlation in the same inherited runtime instance", async () => {
    const directory = await createDirectory();
    const root = createRuntimeDiagnostics({
      enabled: true,
      directory,
      runtimeInstanceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      rootCorrelation: 9,
    });
    const child = createRuntimeDiagnostics({
      enabled: true,
      directory,
      runtimeInstanceId: root.instanceId(),
      rootCorrelation: root.rootCorrelation(),
      childCorrelation: 3,
    });

    root.record("split.result", "applied");
    child.record("attach.result", "passive-attached", { childCorrelation: 3 });
    await Promise.all([root.flush(), child.flush()]);

    expect(root.path()).toBe(child.path());
    const lines = (await readFile(root.path(), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => JSON.parse(line).runtimeInstanceId)).toEqual([
      root.instanceId(),
      root.instanceId(),
    ]);
    expect(lines.map((line) => JSON.parse(line).rootCorrelation)).toEqual([9, 9]);
  });

  it("aggregates noisy non-target events without losing the refusal category", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({ enabled: true, directory });

    for (let index = 0; index < 200; index += 1) {
      diagnostics.record("event.normalization", "unsupported");
      diagnostics.record("event.normalization", "missing-session-id");
    }
    diagnostics.record("split.result", "rejected");
    await diagnostics.flush();

    const lines = (await readFile(diagnostics.path(), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(5);
    expect(lines.some((line) => line.includes('"event":"event.normalization"'))).toBe(false);
    expect(lines).toContainEqual(expect.stringContaining('"event":"diagnostic.summary"'));
    expect(lines).toContainEqual(
      expect.stringContaining('"category":"event.normalization:unsupported"'),
    );
    expect(lines).toContainEqual(
      expect.stringContaining('"category":"event.normalization:missing-session-id"'),
    );
    expect(lines).toContainEqual(expect.stringContaining('"event":"split.result"'));
  });

  it("enforces one total byte limit across concurrent runtime instances", async () => {
    const directory = await createDirectory();
    const diagnostics = Array.from({ length: 12 }, () =>
      createRuntimeDiagnostics({
        enabled: true,
        directory,
        maxBytes: 10_000,
        maxTotalBytes: 900,
      }),
    );

    for (const [index, instance] of diagnostics.entries()) {
      for (let event = 0; event < 10; event += 1) {
        instance.record("activation.setup", "root", { count: index });
      }
    }
    await Promise.all(diagnostics.map((instance) => instance.flush()));

    const instanceDirectories = await readdir(join(directory, "instances"), {
      withFileTypes: true,
    });
    const files = await Promise.all(
      instanceDirectories
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const path = join(directory, "instances", entry.name, "runtime-diagnostics.jsonl");
          const entries = await readdir(join(directory, "instances", entry.name), {
            withFileTypes: true,
          });
          return entries.some((file) => file.isFile() && file.name === "runtime-diagnostics.jsonl")
            ? readFile(path, "utf8")
            : "";
        }),
    );
    expect(files.some((file) => file.length > 0)).toBe(true);
    const log = files.join("");
    expect(Buffer.byteLength(log)).toBeLessThanOrEqual(900);
    for (const line of log.trim().split("\n")) expect(() => JSON.parse(line)).not.toThrow();
  });

  it("keeps concurrent process writes complete and inside the shared directory quota", async () => {
    const directory = await createDirectory();
    const instanceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const writer = join(process.cwd(), "test-support", "runtime-diagnostics-writer.ts");
    const viteNode = join(process.cwd(), "node_modules", "vite-node", "vite-node.mjs");
    const writers = Array.from({ length: 4 }, () =>
      spawn(process.execPath, [viteNode, writer], {
        env: {
          ...process.env,
          HERDR_DIAGNOSTICS_TEST_DIRECTORY: directory,
          HERDR_DIAGNOSTICS_TEST_INSTANCE: instanceId,
          HERDR_DIAGNOSTICS_TEST_WRITES: "20",
          HERDR_DIAGNOSTICS_TEST_MAX_TOTAL_BYTES: "4096",
        },
        stdio: ["ignore", "ignore", "pipe"],
      }),
    );
    const outcomes = await Promise.all(
      writers.map(async (writerProcess) => {
        let stderr = "";
        writerProcess.stderr?.setEncoding("utf8");
        writerProcess.stderr?.on("data", (chunk: string) => {
          stderr += chunk;
        });
        const [code] = (await once(writerProcess, "exit")) as [number | null];
        return { code, stderr };
      }),
    );

    expect(outcomes.map(({ code }) => code)).toEqual(outcomes.map(() => 0));
    for (const { stderr } of outcomes) {
      expect(stderr.trim()).toMatch(
        /^(|herdr-opencode-child-panes: Runtime diagnostics paused after reaching a configured storage quota\. Pane management continues\.)$/,
      );
    }
    const logPath = join(directory, "instances", instanceId, "runtime-diagnostics.jsonl");
    expect((await stat(logPath)).size).toBeLessThanOrEqual(4096);
    const lines = (await readFile(logPath, "utf8")).trim().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
      expect(JSON.parse(line).runtimeInstanceId).toBe(instanceId);
    }
  });

  it("preserves existing diagnostic files when the aggregate quota is already exhausted", async () => {
    const directory = await createDirectory();
    const historicalLog = join(directory, "runtime-diagnostics.jsonl");
    const priorContent = `${"historical-record\n".repeat(20)}`;
    await writeFile(historicalLog, priorContent, { mode: 0o600 });
    const diagnostics = createRuntimeDiagnostics({
      enabled: true,
      directory,
      maxTotalBytes: 64,
    });

    diagnostics.record("ownership.validation", "valid");
    await diagnostics.flush();

    expect(await readFile(historicalLog, "utf8")).toBe(priorContent);
    expect((await stat(diagnostics.path())).size).toBe(0);
  });

  it("refuses a symbolic link at the per-instance directory without following it", async () => {
    const directory = await createDirectory();
    const instanceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const instancesDirectory = join(directory, "instances");
    const outsideDirectory = await createDirectory();
    await mkdir(instancesDirectory, { mode: 0o700 });
    await symlink(outsideDirectory, join(instancesDirectory, instanceId));
    const diagnostics = createRuntimeDiagnostics({
      enabled: true,
      directory,
      runtimeInstanceId: instanceId,
    });

    diagnostics.record("ownership.validation", "valid");
    await diagnostics.flush();

    await expect(readdir(outsideDirectory)).resolves.toEqual([]);
  });

  it("accepts launcher attestation classifications but rejects arbitrary outcomes", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({ enabled: true, directory });

    diagnostics.record("launcher.attestation", "spawned-mismatch");
    diagnostics.record("launcher.attestation", "raw-executable-path-/private/path");
    await diagnostics.flush();

    const log = await readFile(diagnostics.path(), "utf8");
    expect(log).toContain('"outcome":"spawned-mismatch"');
    expect(log).not.toContain("/private/path");
    expect(log.split("\n").filter(Boolean)).toHaveLength(1);
  });

  it("does not throw when diagnostic storage is unavailable", async () => {
    const diagnostics = createRuntimeDiagnostics({
      enabled: true,
      directory: join(tmpdir(), "missing-parent", "not-a-directory", "child"),
    });

    expect(() => diagnostics.record("management.start", "started")).not.toThrow();
    await expect(diagnostics.flush()).resolves.toBeUndefined();
  });

  it("stops retrying a residual quota lock after a bounded wait", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({
      enabled: true,
      directory,
      quotaLockAttempts: 2,
      quotaLockRetryMs: 1,
    });
    await mkdir(join(directory, ".quota-lock"), { mode: 0o700 });

    diagnostics.record("activation.setup", "root");
    await diagnostics.flush();
    await expect(lstat(join(directory, ".quota-lock"))).resolves.toBeDefined();
    await rm(join(directory, ".quota-lock"), { recursive: true });
    diagnostics.record("activation.setup", "root");
    await diagnostics.flush();

    await expect(lstat(diagnostics.path())).rejects.toMatchObject({ code: "ENOENT" });
  });
});
