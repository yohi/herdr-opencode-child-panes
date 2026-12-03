import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn };
});

import { runCommand } from "../src/run-command.js";

afterEach(() => {
  vi.clearAllMocks();
});

describe("runCommand timeout settlement", () => {
  it("rejects when a timed-out child never emits an exit event", async () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      pid: undefined,
      kill: vi.fn(() => true),
    });
    spawn.mockReturnValue(child);

    let outcome:
      | { readonly status: "resolved" }
      | { readonly status: "rejected"; readonly error: unknown }
      | undefined;
    void runCommand("fake-herdr", [], 20).then(
      () => {
        outcome = { status: "resolved" };
      },
      (error: unknown) => {
        outcome = { status: "rejected", error };
      },
    );
    child.stdout.write("partial stdout");
    child.stderr.write("partial stderr");

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(outcome?.status).toBe("rejected");
    if (outcome?.status !== "rejected") return;
    expect(outcome.error).toMatchObject({
      killed: true,
      stdout: "partial stdout",
      stderr: "partial stderr",
    });
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  });
});
