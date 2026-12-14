import { describe, expect, it, vi } from "vitest";
import type { RuntimeDiagnostics } from "../src/runtime-diagnostics.js";
import { normalizeV2Event } from "../src/v2-events.js";

const directory = "/project";

describe("OpenCode V2 event normalization", () => {
  it("records a fixed rejection category without forwarding event data", () => {
    const record = vi.fn();
    const diagnostics = {
      record,
      correlateChild: vi.fn(() => 1),
      rootCorrelation: vi.fn(() => 1),
      isEnabled: vi.fn(() => true),
      flush: vi.fn(async () => {}),
      path: vi.fn(() => ""),
    } satisfies RuntimeDiagnostics;

    expect(
      normalizeV2Event(
        {
          type: "session.created",
          data: {
            sessionID: "private-session-id",
            parentID: "private-parent-id",
            location: { directory: "/private/path" },
          },
        },
        directory,
        diagnostics,
      ),
    ).toBeUndefined();
    expect(record).toHaveBeenCalledWith("event.normalization", "directory-mismatch", {
      childCorrelation: 1,
    });
    expect(JSON.stringify(record.mock.calls)).not.toContain("private-session-id");
  });

  it("registers only explicitly parented, same-location children", () => {
    expect(
      normalizeV2Event(
        {
          type: "session.created",
          data: { sessionID: "ses_child", parentID: "ses_root", location: { directory } },
        },
        directory,
      ),
    ).toEqual({
      type: "session.created",
      properties: { info: { id: "ses_child", parentID: "ses_root" } },
    });
    expect(
      normalizeV2Event(
        {
          type: "session.created",
          data: { sessionID: "ses_child", parentID: "ses_root", location: { directory: "/other" } },
        },
        directory,
      ),
    ).toBeUndefined();
    expect(
      normalizeV2Event(
        {
          type: "session.created",
          data: { sessionID: "ses_child", location: { directory } },
        },
        directory,
      ),
    ).toBeUndefined();
  });

  it("maps execution/part activity and ignores raw busy status", () => {
    for (const type of [
      "session.execution.started",
      "session.step.started",
      "session.text.started",
      "session.reasoning.started",
      "session.tool.called",
    ]) {
      expect(normalizeV2Event({ type, data: { sessionID: "ses_child" } })).toEqual({
        type: "session.status",
        properties: { sessionID: "ses_child", status: { type: "busy" } },
      });
    }
    expect(
      normalizeV2Event({
        type: "session.status",
        data: { sessionID: "ses_child", status: { type: "busy" } },
      }),
    ).toBeUndefined();
  });

  it.each([
    ["session.execution.succeeded", {}],
    ["session.execution.failed", { error: { type: "unknown" } }],
    ["session.execution.interrupted", { reason: "user" }],
    ["session.execution.interrupted", { reason: "superseded" }],
    ["session.execution.interrupted", { reason: "inactivity" }],
  ] as const)("maps settled V2.3.2 execution %s to idle", (type, data) => {
    expect(normalizeV2Event({ type, data: { ...data, sessionID: "ses_child" } })).toEqual({
      type: "session.idle",
      properties: { sessionID: "ses_child" },
    });
    expect(normalizeV2Event({ type, data })).toBeUndefined();
  });

  it.each(["shutdown", "unknown", undefined, null, ["user"]])(
    "does not close on an unconfirmed or restart-continuable interruption: %s",
    (reason) => {
      expect(
        normalizeV2Event({
          type: "session.execution.interrupted",
          data: { sessionID: "ses_child", reason },
        }),
      ).toBeUndefined();
    },
  );

  it("recognizes both idle forms and terminal deletion without guessing", () => {
    expect(
      normalizeV2Event({
        type: "session.status",
        data: { sessionID: "ses_child", status: { type: "idle" } },
      }),
    ).toEqual({
      type: "session.status",
      properties: { sessionID: "ses_child", status: { type: "idle" } },
    });
    expect(
      normalizeV2Event({
        type: "session.idle",
        data: { sessionID: "ses_child" },
      }),
    ).toEqual({ type: "session.idle", properties: { sessionID: "ses_child" } });
    expect(
      normalizeV2Event({
        type: "session.deleted",
        data: { sessionID: "ses_child" },
      }),
    ).toEqual({ type: "session.deleted", properties: { info: { id: "ses_child" } } });
    expect(
      normalizeV2Event({ type: "session.deleted", data: { info: { id: "ses_child" } } }),
    ).toBeUndefined();
    expect(
      normalizeV2Event({ type: "session.execution.started", data: { sessionID: "" } }),
    ).toBeUndefined();
    expect(
      normalizeV2Event({ type: "message.updated", data: { sessionID: "ses_child" } }),
    ).toBeUndefined();
  });
});
