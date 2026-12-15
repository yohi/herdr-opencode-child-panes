import type { Plugin } from "@opencode/plugin/tui";
import { setupTui } from "./tui-plugin.js";

/**
 * Isolated Runtime Lab TUI entry. It is built into `dist-lab/` by `npm run build:lab`,
 * is not part of the package `files` or `exports`, and exists only so the Lab can
 * exercise automatic Idle Close. The Idle Close lifecycle and every guard are the
 * shared product implementation; this entry only marks the Lab as the caller.
 * The Lab still needs the exact `HERDR_CHILD_PANES_LAB_IDLE_CLOSE=1` opt-in and a
 * valid `HERDR_RUNTIME_LAB_ID`.
 */
const definition = {
  id: "herdr-opencode-child-panes",
  setup: (context) => setupTui(context, { labIdleCloseEntry: true }),
} satisfies Plugin.Definition;

export default definition;
