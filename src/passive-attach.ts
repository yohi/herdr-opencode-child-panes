import { acquireGuard } from "./ownership-guard.js";
import { quoteShell } from "./shell-quote.js";

export {
  createChildCompletion,
  publishChildCompletion,
  publishChildStatus,
  showExistingPassiveSession,
} from "./passive-existing.js";
export { createPassiveStorageChannel } from "./passive-channel.js";
export type { PassiveSessionInput, PassiveSessionResult } from "./passive-existing.js";

const PASSIVE_MARKER = "HERDR_CHILD_PANES_PASSIVE";
// Preserve a startup marker even if another component later changes its
// process environment or the TUI reloads this boundary.
const processStartedPassive = Object.hasOwn(process.env, PASSIVE_MARKER);
type GuardOptions = Parameters<typeof acquireGuard>[0];
type Owner = NonNullable<Awaited<ReturnType<typeof acquireGuard>>>;

/**
 * Build only the non-secret command prefix. This does not authorize a Herdr
 * run; the caller must not place credentials in the executable or arguments.
 */
export function buildPassiveTuiCommand(executable: string, args: readonly string[]): string {
  return `${PASSIVE_MARKER}=1 ${[executable, ...args].map(quoteShell).join(" ")}`;
}

/**
 * Capture once at TUI setup. Any present marker, including a malformed one,
 * permanently denies management in this instance. Handoff and route changes
 * cannot change the captured state.
 */
export function createPassiveManagement(env: Readonly<NodeJS.ProcessEnv> = process.env) {
  const passive = processStartedPassive || Object.hasOwn(env, PASSIVE_MARKER);
  return Object.freeze({
    passive,
    async start(
      options: GuardOptions,
      startManagement: (owner: Owner) => void | Promise<void>,
    ): Promise<Owner | undefined> {
      if (passive) return;
      const owner = await acquireGuard(options);
      if (!owner) return;
      try {
        if (!(await owner.validate())) {
          return (await owner.release()) ? undefined : owner;
        }
        await startManagement(owner);
        return owner;
      } catch {
        try {
          return (await owner.release()) ? undefined : owner;
        } catch {
          return owner;
        }
      }
    },
  });
}
