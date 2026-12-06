import type { Plugin } from "@opencode/plugin/tui";
import { setupTui } from "./tui-plugin.js";

/**
 * Native OpenCode 2.3.2 TUI plugin entry (`./tui` package subpath).
 *
 * Root supervision, passive existing-session attachment and guarded orchestration
 * are wired. Built-in pane management requires explicit opt-in to a catalogued
 * profile that is both VERIFIED and APPROVED; candidate-a-local-service qualifies
 * per evidence-2026-12-06-child-flow-observed with defaultEnabled false.
 * The retired server-plugin entry is a no-op and is not a fallback.
 */
const definition = {
  id: "herdr-opencode-child-panes",
  setup: (context) => setupTui(context),
} satisfies Plugin.Definition;

export default definition;
