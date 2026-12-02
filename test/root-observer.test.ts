import { describe, expect, it } from "vitest";
import { createRootObserver } from "../src/root-observer.js";

const pane = { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "tab" };
const server = { pid: 123, version: "2.3.2", urls: ["http://127.0.0.1:3000"] };
const session = { id: "root", time: { created: 123 } };

describe("public root observer", () => {
  it("uses server-advertised identity and the public session and router", async () => {
    const observe = createRootObserver({
      route: () => ({ type: "session", sessionID: "root" }),
      serverInfo: async () => server,
      sessionGet: async () => session,
      paneGet: async () => pane,
      context: { herdrSession: "h", socketPath: "/s", paneId: "p", passive: false },
    });
    expect(await observe()).toMatchObject({
      server: { ...server, urls: ["http://127.0.0.1:3000/"] },
      route: "root",
      session: { id: "root", created: 123, parent: null },
      pane: { terminalId: "t" },
    });
  });
  it("canonicalises the server URL a real server advertises without a trailing slash", async () => {
    const observe = createRootObserver({
      route: () => ({ type: "session", sessionID: "root" }),
      serverInfo: async () => ({ ...server, urls: ["http://127.0.0.1:49374"] }),
      sessionGet: async () => session,
      paneGet: async () => pane,
      context: { herdrSession: "h", socketPath: "/s", paneId: "p", passive: false },
    });
    expect((await observe())?.server.urls[0]).toBe("http://127.0.0.1:49374/");
  });
  it("rejects a changed route, non-root or missing pane identity", async () => {
    let route = "root";
    const observe = createRootObserver({
      route: () => ({ type: "session", sessionID: route }),
      serverInfo: async () => server,
      sessionGet: async () => {
        route = "other";
        return session;
      },
      paneGet: async () => pane,
      context: { herdrSession: "h", socketPath: "/s", paneId: "p", passive: false },
    });
    expect(await observe()).toBeUndefined();
  });
  it("rejects a non-root session, a missing terminal and passive clients", async () => {
    const base = {
      route: () => ({ type: "session" as const, sessionID: "root" }),
      serverInfo: async () => server,
      sessionGet: async () => session,
      paneGet: async () => pane,
      context: { herdrSession: "h", socketPath: "/s", paneId: "p", passive: false },
    };
    expect(
      await createRootObserver({
        ...base,
        sessionGet: async () => ({ ...session, parentID: "parent" }),
      })(),
    ).toBeUndefined();
    expect(
      await createRootObserver({
        ...base,
        paneGet: async () => ({ ...pane, terminal_id: undefined }),
      })(),
    ).toBeUndefined();
    expect(
      await createRootObserver({ ...base, context: { ...base.context, passive: true } })(),
    ).toBeUndefined();
  });
});
