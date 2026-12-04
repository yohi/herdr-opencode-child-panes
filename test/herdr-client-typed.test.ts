import { describe, expect, it, vi } from "vitest";
import { type Runner, createTypedHerdrClient } from "../src/herdr-client.js";

const pane = { pane_id: "child", terminal_id: "terminal" };
const splitReply = JSON.stringify({ result: { pane } });
const request = (kind: "split" | "run" | "resize" | "close", paneId: string) => ({
  kind,
  paneId,
  command: "echo test",
  direction: "down" as const,
  amount: 0.1,
});

describe("typed Herdr client", () => {
  it.each(["split", "run", "resize", "close"] as const)(
    "%s rejects invalid input before dispatch",
    async (kind) => {
      const runner = vi.fn<Runner>();
      const client = createTypedHerdrClient({ runner });
      const result = await client.mutate(request(kind, ""), async () => true);
      expect(result.status).toBe("rejected");
      expect(runner).not.toHaveBeenCalled();
    },
  );
  it.each(["split", "run", "resize", "close"] as const)(
    "%s requires verification and never retries on an ambiguous failure",
    async (kind) => {
      const output =
        kind === "split"
          ? splitReply
          : kind === "run"
            ? ""
            : kind === "close"
              ? JSON.stringify({ result: { type: "ok" } })
              : JSON.stringify({
                  result: {
                    type: "pane_resize",
                    resize: {
                      pane_id: "p",
                      changed: true,
                      focused_pane_id: "p",
                      layout: {
                        workspace_id: "w",
                        tab_id: "tab",
                        zoomed: false,
                        focused_pane_id: "p",
                        area: { x: 0, y: 0, width: 80, height: 24 },
                        panes: [],
                        splits: [],
                      },
                    },
                  },
                });
      const runner = vi.fn<Runner>().mockResolvedValue(output);
      const client = createTypedHerdrClient({ runner });
      const result = await client.mutate(request(kind, "p"), async () => true);
      expect(result.status).toBe("applied");
      expect(runner).toHaveBeenCalledTimes(1);
      const noEvidence = await client.mutate(request(kind, "p"), async () => false);
      expect(noEvidence.status).toBe("unknown");
      expect(runner).toHaveBeenCalledTimes(2);
      runner.mockRejectedValueOnce(new Error("timeout"));
      expect((await client.mutate(request(kind, "p"), async () => true)).status).toBe("unknown");
      expect(runner).toHaveBeenCalledTimes(3);
    },
  );
  it("returns unknown for malformed split output even when verification claims success", async () => {
    const runner = vi.fn<Runner>().mockResolvedValue("not-json");
    expect(
      (
        await createTypedHerdrClient({ runner }).mutate(
          { kind: "split", paneId: "p" },
          async () => true,
        )
      ).status,
    ).toBe("unknown");
  });
  it.each(["resize", "close"] as const)("%s rejects malformed output as unknown", async (kind) => {
    const runner = vi.fn<Runner>().mockResolvedValue("not-json");
    expect(
      (await createTypedHerdrClient({ runner }).mutate(request(kind, "p"), async () => true))
        .status,
    ).toBe("unknown");
  });
  it("does not accept an incomplete resize layout", async () => {
    const runner = vi.fn<Runner>().mockResolvedValue(
      JSON.stringify({
        result: {
          type: "pane_resize",
          resize: {
            pane_id: "p",
            changed: true,
            focused_pane_id: "p",
            layout: { area: { width: 80, height: 24 }, panes: [], splits: [] },
          },
        },
      }),
    );
    expect(
      (await createTypedHerdrClient({ runner }).mutate(request("resize", "p"), async () => true))
        .status,
    ).toBe("unknown");
  });
  it("does not treat command admission as child TUI startup", async () => {
    const runner = vi.fn<Runner>().mockResolvedValue("");
    const result = await createTypedHerdrClient({ runner }).mutate(
      request("run", "p"),
      async () => true,
    );
    expect(result).toMatchObject({
      status: "applied",
      value: { kind: "run", phase: "command-admission" },
    });
  });
  it("rejects option-shaped pane ids before dispatch", async () => {
    const runner = vi.fn<Runner>();
    expect(
      (
        await createTypedHerdrClient({ runner }).mutate(
          request("close", "--help"),
          async () => true,
        )
      ).status,
    ).toBe("rejected");
    expect(runner).not.toHaveBeenCalled();
  });
  it("does not accept a split response that identifies the original pane", async () => {
    const runner = vi
      .fn<Runner>()
      .mockResolvedValue(JSON.stringify({ result: { pane: { pane_id: "p", terminal_id: "t" } } }));
    expect(
      (await createTypedHerdrClient({ runner }).mutate(request("split", "p"), async () => true))
        .status,
    ).toBe("unknown");
  });
  it("passes split layout options without env or command arguments", async () => {
    const runner = vi.fn<Runner>().mockResolvedValue(splitReply);
    const client = createTypedHerdrClient({ runner });
    const result = await client.mutate(
      { kind: "split", paneId: "p", direction: "right", ratio: 2 / 3, noFocus: true },
      async () => true,
    );
    expect(result.status).toBe("applied");
    expect(runner.mock.calls[0]?.[1]).toEqual([
      "pane",
      "split",
      "--pane",
      "p",
      "--direction",
      "right",
      "--ratio",
      String(2 / 3),
      "--no-focus",
    ]);
  });
  it("treats a killed process with pane_not_found output as unknown, not absent", async () => {
    const runner = vi.fn<Runner>().mockRejectedValue(
      Object.assign(new Error("killed"), {
        code: 1,
        killed: true,
        stdout: JSON.stringify({ id: "1", error: { code: "pane_not_found", message: "missing" } }),
      }),
    );
    expect((await createTypedHerdrClient({ runner }).getPane("p")).status).toBe("unknown");
  });
  describe("confirmed absence as the real Herdr reports it (error JSON on standard error)", () => {
    const body = JSON.stringify({
      id: "cli:pane:get",
      error: { code: "pane_not_found", message: "pane p not found" },
    });
    const failing = (extra: Record<string, unknown>) =>
      createTypedHerdrClient({
        runner: vi
          .fn<Runner>()
          .mockRejectedValue(Object.assign(new Error("failed"), { code: 1, stdout: "", ...extra })),
      });
    it("is absent when exit 1 carries the pane_not_found body on stderr", async () => {
      expect((await failing({ stderr: body }).getPane("p")).status).toBe("absent");
    });
    it.each([
      ["empty stderr", { stderr: "" }],
      ["a non-JSON stderr", { stderr: "boom" }],
      ["a different error code", { stderr: body.replace("pane_not_found", "internal") }],
      ["a killed process", { stderr: body, killed: true }],
      ["a signalled process", { stderr: body, signal: "SIGKILL" }],
      ["a non-1 exit code", { stderr: body, code: 2 }],
    ])("stays unknown for %s", async (_name, extra) => {
      expect((await failing(extra).getPane("p")).status).toBe("unknown");
    });
  });
  it("treats a valid unchanged resize as confirmed not applied", async () => {
    const output = JSON.stringify({
      result: {
        type: "pane_resize",
        resize: {
          pane_id: "p",
          changed: false,
          focused_pane_id: "p",
          layout: {
            workspace_id: "w",
            tab_id: "tab",
            zoomed: false,
            focused_pane_id: "p",
            area: { x: 0, y: 0, width: 80, height: 24 },
            panes: [],
            splits: [],
          },
        },
      },
    });
    const runner = vi.fn<Runner>().mockResolvedValue(output);
    const verify = vi.fn(async () => true);
    expect(
      (await createTypedHerdrClient({ runner }).mutate(request("resize", "p"), verify)).status,
    ).toBe("rejected");
    expect(verify).not.toHaveBeenCalled();
  });
  it("distinguishes a found pane, confirmed absence, and an unreadable response", async () => {
    const runner = vi
      .fn<Runner>()
      .mockResolvedValueOnce(JSON.stringify({ result: { pane } }))
      .mockRejectedValueOnce(
        Object.assign(new Error("missing"), {
          code: 1,
          stdout: JSON.stringify({
            id: "1",
            error: { code: "pane_not_found", message: "not found" },
          }),
        }),
      )
      .mockRejectedValueOnce(new Error("timeout"));
    const client = createTypedHerdrClient({ runner });
    expect((await client.getPane("child")).status).toBe("found");
    expect((await client.getPane("child")).status).toBe("absent");
    expect((await client.getPane("child")).status).toBe("unknown");
  });
});
