import type { Plugin } from "@opencode/plugin/tui";
import type { RootObservation } from "./ownership-guard.js";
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
  readonly context: {
    readonly herdrSession: string;
    readonly socketPath: string;
    readonly paneId: string;
    readonly passive: boolean;
  };
}): () => Promise<RootObservation | undefined> {
  return async () => {
    try {
      if (input.context.passive) return;
      const route = input.route();
      if (route.type !== "session") return;
      const [server, session, pane] = await Promise.all([
        input.serverInfo(),
        input.sessionGet(route.sessionID),
        input.paneGet(input.context.paneId),
      ]);
      const latest = input.route();
      if (
        latest.type !== "session" ||
        latest.sessionID !== route.sessionID ||
        session.id !== route.sessionID ||
        session.parentID !== undefined ||
        !pane ||
        pane.pane_id !== input.context.paneId ||
        !pane.terminal_id ||
        !pane.workspace_id ||
        !pane.tab_id
      )
        return;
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
      return;
    }
  };
}
