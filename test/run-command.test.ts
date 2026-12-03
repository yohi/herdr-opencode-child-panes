import { describe, expect, it } from "vitest";
import { runCommand } from "../src/run-command.js";

const node = (code: string) => [process.execPath, ["-e", code]] as const;

describe("runCommand", () => {
  it("resolves the standard output of a successful command", async () => {
    const [bin, args] = node("process.stdout.write('hello')");
    expect(await runCommand(bin, args, 5_000)).toBe("hello");
  });

  it("keeps the standard output on a non-zero exit, which the Herdr error body relies on", async () => {
    const [bin, args] = node("process.stdout.write('{\"error\":1}'); process.exit(1)");
    await expect(runCommand(bin, args, 5_000)).rejects.toMatchObject({
      code: 1,
      stdout: '{"error":1}',
      killed: false,
    });
  });

  it("keeps the standard error too, since Herdr reports structured errors there", async () => {
    const [bin, args] = node("process.stderr.write('{\"error\":2}'); process.exit(1)");
    await expect(runCommand(bin, args, 5_000)).rejects.toMatchObject({
      code: 1,
      stdout: "",
      stderr: '{"error":2}',
    });
  });

  it("marks a timed-out command as killed", async () => {
    const [bin, args] = node("setTimeout(() => {}, 60000)");
    await expect(runCommand(bin, args, 100)).rejects.toMatchObject({ killed: true });
  });

  it("settles on timeout when a descendant inherits the output pipes", async () => {
    const [bin, args] = node(`
      const { spawn } = require("node:child_process");
      spawn(process.execPath, ["-e", "setTimeout(() => {}, 1500)"], {
        stdio: ["ignore", "inherit", "inherit"],
      });
      setTimeout(() => {}, 60000);
    `);
    const startedAt = Date.now();
    await expect(runCommand(bin, args, 300)).rejects.toMatchObject({ killed: true });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("rejects zero exit while a descendant holds pipes after timeout", async () => {
    const [bin, args] = node(`
      const { spawn } = require("node:child_process");
      process.stdout.write("direct-output");
      process.stderr.write("direct-error");
      spawn(
        process.execPath,
        ["-e", "process.stdout.write('descendant-output'); process.stderr.write('descendant-error'); setTimeout(() => {}, 1500)"],
        { stdio: ["ignore", "inherit", "inherit"] },
      );
      setTimeout(() => process.exit(0), 20);
    `);
    const startedAt = Date.now();

    await expect(runCommand(bin, args, 200)).rejects.toMatchObject({
      code: 0,
      killed: true,
      stdout: expect.stringContaining("descendant-output"),
      stderr: expect.stringContaining("descendant-error"),
    });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("rejects a missing executable with its spawn error code", async () => {
    await expect(runCommand("/nonexistent/herdr-binary", [], 1_000)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("does not hand the child an stdin it could block on", async () => {
    const [bin, args] = node(
      "process.stdin.on('data', () => {}); process.stdin.on('end', () => process.stdout.write('eof'))",
    );
    expect(await runCommand(bin, args, 5_000)).toBe("eof");
  });

  it("bounds how much output it keeps", async () => {
    const [bin, args] = node("process.stdout.write('x'.repeat(5_000_000))");
    const output = await runCommand(bin, args, 10_000);
    expect(output.length).toBeLessThanOrEqual(1_048_576);
  });
});
