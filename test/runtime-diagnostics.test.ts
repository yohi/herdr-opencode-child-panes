import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

    await expect(lstat(join(directory, "runtime-diagnostics.jsonl"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("writes only fixed fields and opaque correlations to private files", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({ enabled: true, directory });
    const childCorrelation = diagnostics.correlateChild("private-session-id");

    diagnostics.record("child.registration", "registered", { childCorrelation, elapsedMs: 12 });
    await diagnostics.flush();

    const logPath = join(directory, "runtime-diagnostics.jsonl");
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
    expect((await lstat(directory)).mode & 0o777).toBe(0o700);
    expect((await lstat(logPath)).mode & 0o777).toBe(0o600);
  });

  it("keeps the log within its configured byte limit", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({ enabled: true, directory, maxBytes: 120 });

    diagnostics.record("event.normalization", "accepted");
    diagnostics.record("event.normalization", "accepted");
    await diagnostics.flush();

    expect((await lstat(join(directory, "runtime-diagnostics.jsonl"))).size).toBeLessThanOrEqual(
      120,
    );
  });

  it("accepts launcher attestation classifications but rejects arbitrary outcomes", async () => {
    const directory = await createDirectory();
    const diagnostics = createRuntimeDiagnostics({ enabled: true, directory });

    diagnostics.record("launcher.attestation", "spawned-mismatch");
    diagnostics.record("launcher.attestation", "raw-executable-path-/private/path");
    await diagnostics.flush();

    const log = await readFile(join(directory, "runtime-diagnostics.jsonl"), "utf8");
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
});
