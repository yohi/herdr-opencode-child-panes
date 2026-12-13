import type { Plugin } from "@opencode/plugin/tui";
import type { RootObservation } from "./ownership-guard.js";
import type { RuntimeDiagnostics } from "./runtime-diagnostics.js";
import { canonicalServerUrl } from "./server-url.js";
import type { PaneInfo } from "./types.js";

export { buildPassiveTuiCommand, createPassiveManagement } from "./passive-attach.js";
export { createRootLaunchRegistry } from "./root-launch.js";
export { consumePassiveTarget } from "./passive-replay.js";
export {
  buildPassiveTargetCommand,
  correlatePassiveTarget,
  decodePassiveTarget,
  encodePassiveTarget,
  issuePassiveTarget,
} from "./passive-target.js";

type Route = ReturnType<Plugin.Context["ui"]["router"]["current"]>;
type Server = Pick<
  Awaited<ReturnType<Plugin.Context["client"]["server"]["info"]>>,
  "pid" | "version" | "urls"
>;
type Session = Pick<
  Awaited<ReturnType<Plugin.Context["client"]["session"]["get"]>>,
  "id" | "parentID" | "time"
>;

/** Read-only inputs; Task 4 supplies actual public API calls and local Herdr context. */
export function createRootObserver(input: {
  readonly route: () => Route;
  readonly serverInfo: () => Promise<Server>;
  readonly sessionGet: (id: string) => Promise<Session>;
  readonly paneGet: (id: string) => Promise<PaneInfo | null>;
  readonly diagnostics?: RuntimeDiagnostics;
  readonly context: {
    readonly herdrSession: string;
    readonly socketPath: string;
    readonly paneId: string;
    readonly passive: boolean;
  };
}): () => Promise<RootObservation | undefined> {
  return async () => {
    const startedAt = performance.now();
    try {
      if (input.context.passive) {
        input.diagnostics?.record("root.observation", "unavailable");
        return;
      }
      const route = input.route();
      if (route.type !== "session") {
        input.diagnostics?.record("root.observation", "route-home");
        return;
      }
      input.diagnostics?.record("root.observation", "route-session");
      const [server, session, pane] = await Promise.all([
        input.serverInfo().then(
          (value) => {
            input.diagnostics?.record("root.observation", "server-available");
            return value;
          },
          (error: unknown) => {
            input.diagnostics?.record("root.observation", "unavailable");
            throw error;
          },
        ),
        input.sessionGet(route.sessionID).then(
          (value) => {
            input.diagnostics?.record("root.observation", "session-found");
            return value;
          },
          (error: unknown) => {
            input.diagnostics?.record("root.observation", "session-unavailable");
            throw error;
          },
        ),
        input.paneGet(input.context.paneId).then(
          (value) => {
            input.diagnostics?.record("root.observation", value ? "pane-found" : "pane-missing");
            return value;
          },
          (error: unknown) => {
            input.diagnostics?.record("root.observation", "pane-missing");
            throw error;
          },
        ),
      ]);
      const latest = input.route();
      if (latest.type !== "session" || latest.sessionID !== route.sessionID) {
        input.diagnostics?.record("root.observation", "route-changed", {
          elapsedMs: performance.now() - startedAt,
        });
        return;
      }
      if (session.id !== route.sessionID) {
        input.diagnostics?.record("root.observation", "unavailable", {
          elapsedMs: performance.now() - startedAt,
        });
        return;
      }
      if (session.parentID !== undefined) {
        input.diagnostics?.record("root.observation", "child-session", {
          elapsedMs: performance.now() - startedAt,
        });
        return;
      }
      input.diagnostics?.record("root.observation", "root-session", {
        elapsedMs: performance.now() - startedAt,
      });
      if (!pane) {
        input.diagnostics?.record("root.observation", "pane-missing", {
          elapsedMs: performance.now() - startedAt,
        });
        return;
      }
      if (
        pane.pane_id !== input.context.paneId ||
        !pane.terminal_id ||
        !pane.workspace_id ||
        !pane.tab_id
      ) {
        input.diagnostics?.record("root.observation", "pane-mismatch", {
          elapsedMs: performance.now() - startedAt,
        });
        return;
      }
      input.diagnostics?.record("root.observation", "observed", {
        elapsedMs: performance.now() - startedAt,
      });
      return {
        // The binding keeps the canonical form so every later identity comparison agrees.
        server: { ...server, urls: server.urls.map((url) => canonicalServerUrl(url) ?? url) },
        route: route.sessionID,
        session: { id: session.id, created: session.time.created, parent: null },
        pane: {
          herdrSession: input.context.herdrSession,
          socketPath: input.context.socketPath,
          paneId: pane.pane_id,
          terminalId: pane.terminal_id,
          workspaceId: pane.workspace_id,
          tabId: pane.tab_id,
        },
        passive: false,
      };
    } catch {
      input.diagnostics?.record("root.observation", "unavailable", {
        elapsedMs: performance.now() - startedAt,
      });
      return;
    }
  };
}
