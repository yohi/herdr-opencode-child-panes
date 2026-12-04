import { parseConfig } from "./config.js";
import type { V2Event } from "./v2-events.js";

/**
 * Structural subset of the legacy server-plugin context. Kept only so existing
 * hosts and typings keep loading this entry; nothing here is used to act.
 */
export interface V2PluginContext {
  readonly location: { readonly directory: string };
  readonly options: Readonly<Record<string, unknown>>;
  readonly event: {
    subscribe(options?: { readonly signal?: AbortSignal }): AsyncIterable<V2Event>;
  };
}

/**
 * RETIRED. The server-plugin entry used to subscribe to events and attach child
 * panes with an environment-copying CLI attach command. The
 * Native TUI plugin (`./tui`) is now the only pane manager, so this entry performs
 * no subscription, no Herdr call and no attach. It does not fall back to any older
 * behaviour and cannot manage panes alongside the Native plugin.
 */
export async function setupV2(
  _ctx: V2PluginContext,
  /** @deprecated Kept only for source compatibility; the retired entry ignores it. */
  _legacy?: { readonly herdrClient?: unknown },
): Promise<() => Promise<void>> {
  const wouldHaveActivated =
    Boolean(process.env.HERDR_ENV) &&
    Boolean(process.env.HERDR_PANE_ID?.trim()) &&
    parseConfig().enabled;
  if (wouldHaveActivated) {
    // Constant text only: never print option values, URLs or tokens.
    console.warn(
      "[herdr-child-panes] This server plugin entry no longer manages panes. " +
        "Remove it from the server 'plugin' list and load the native TUI plugin ('./tui') instead; " +
        "see docs/migration-v2.md.",
    );
  }
  return async () => {};
}
