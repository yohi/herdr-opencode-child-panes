import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin, { setupV2 } from "../src/index.js";
import type { V2Event } from "../src/v2-events.js";
import type { V2PluginContext } from "../src/v2-plugin.js";

const directory = "/project";

function context(events: V2Event[] = [], serverUrl: unknown = "http://localhost:4096") {
  const subscribeSpy = vi.fn();
  const ctx: V2PluginContext = {
    location: { directory },
    options: { serverUrl },
    event: {
      subscribe: (options) => {
        subscribeSpy(options);
        return {
          async *[Symbol.asyncIterator]() {
            for (const event of events) yield event;
          },
        };
      },
    },
  };
  return { ctx, subscribeSpy };
}

const childEvents: V2Event[] = [
  {
    type: "session.created",
    data: { sessionID: "ses_child", parentID: "ses_root", location: { directory } },
  },
  { type: "session.execution.started", data: { sessionID: "ses_child" } },
];

describe("legacy server plugin entry (retired)", () => {
  beforeEach(() => {
    process.env.HERDR_ENV = "1";
    process.env.HERDR_PANE_ID = "pane-root";
    process.env.HERDR_CHILD_PANES_SERVER_URL = "http://localhost:4096";
  });
  afterEach(() => {
    for (const key of [
      "HERDR_ENV",
      "HERDR_PANE_ID",
      "HERDR_CHILD_PANES",
      "HERDR_CHILD_PANES_SERVER_URL",
    ])
      Reflect.deleteProperty(process.env, key);
    vi.restoreAllMocks();
  });

  it("still exports only a V2 setup function to the host", () => {
    expect(plugin).toEqual({ id: "herdr-opencode-child-panes", setup: setupV2 });
    expect(plugin).not.toHaveProperty("server");
  });

  it("never subscribes to events or manages panes, whatever the configuration", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const serverUrl of ["http://localhost:4096", undefined, "file:///forbidden"]) {
      const { ctx, subscribeSpy } = context(childEvents, serverUrl);
      const cleanup = await setupV2(ctx);
      expect(subscribeSpy).not.toHaveBeenCalled();
      await cleanup();
      await cleanup();
    }
  });

  it("points the user at the native TUI plugin with one constant warning per setup", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await (await setupV2(context().ctx))();
    expect(warn).toHaveBeenCalledTimes(1);
    const text = String(warn.mock.calls[0][0]);
    expect(text).toContain("no longer manages panes");
    expect(text).toContain("./tui");
    // The configured URL is never echoed.
    expect(text).not.toContain("localhost:4096");
  });

  it("stays silent when it would not have activated anyway", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    Reflect.deleteProperty(process.env, "HERDR_ENV");
    await (await setupV2(context().ctx))();
    process.env.HERDR_ENV = "1";
    process.env.HERDR_CHILD_PANES = "false";
    await (await setupV2(context().ctx))();
    expect(warn).not.toHaveBeenCalled();
  });
});
