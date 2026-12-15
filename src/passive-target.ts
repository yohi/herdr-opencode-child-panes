import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isVerifiedGuardedSplit } from "./guarded-herdr-client.js";
import type { TypedMutationEvidence } from "./herdr-client.js";
import type { MutationResult } from "./mutation-result.js";
import type { acquireGuard } from "./ownership-guard.js";
import {
  DIAGNOSTIC_CHILD_CORRELATION_ENV,
  DIAGNOSTIC_INSTANCE_ENV,
  DIAGNOSTIC_ROOT_CORRELATION_ENV,
} from "./runtime-diagnostics.js";
import { quoteShell } from "./shell-quote.js";

// This is only the untrusted-input boundary. A parsed target is not proof of
// ownership, pane creation, launch freshness, or session existence.
const identity = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      value.trim() === value &&
      [...value].every((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code >= 32 && code !== 127;
      }),
  );
const absolutePath = identity.refine((value) => value.startsWith("/"));
const incarnation = z.number().finite().nonnegative();
const canonicalUrl = identity.refine((value) => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.href === value
    );
  } catch {
    return false;
  }
});

const targetSchema = z.strictObject({
  version: z.literal(1),
  launchId: identity,
  launchGeneration: identity,
  ownerGeneration: identity,
  issuedAt: z.number().finite().nonnegative(),
  expiresAt: z.number().finite().nonnegative(),
  server: z.strictObject({
    pid: z.number().int().positive().safe(),
    version: identity,
    canonicalUrl,
  }),
  root: z.strictObject({ sessionId: identity, incarnation }),
  child: z.strictObject({
    sessionId: identity,
    incarnation,
    location: z.strictObject({ directory: absolutePath, workspaceID: identity.nullable() }),
  }),
  pane: z.strictObject({
    paneId: identity,
    terminalId: identity,
    herdrSession: identity,
    socketPath: absolutePath,
    workspaceId: identity,
    tabId: identity,
  }),
});
const passiveLauncherPath = fileURLToPath(new URL("./passive-launcher.js", import.meta.url));
const PASSIVE_CHILD_RUNTIME_ENV_KEYS = [
  "BUN_TMPDIR",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
] as const;

function isSafeRuntimeDirectory(value: string): boolean {
  return (
    value.length <= 1_024 &&
    value.startsWith("/") &&
    [...value].every((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code >= 32 && code !== 127;
    })
  );
}

export type PassiveTarget = z.infer<typeof targetSchema>;
type Owner = NonNullable<Awaited<ReturnType<typeof acquireGuard>>>;

export function decodePassiveTargetShape(input: string | undefined): PassiveTarget | undefined {
  if (typeof input !== "string" || Buffer.byteLength(input, "utf8") > 16_384) return;
  try {
    const result = targetSchema.safeParse(JSON.parse(input));
    if (!result.success) return;
    return result.data;
  } catch {
    return;
  }
}

export function decodePassiveTarget(
  input: string | undefined,
  now = Date.now(),
): PassiveTarget | undefined {
  if (!Number.isFinite(now)) return;
  try {
    const target = decodePassiveTargetShape(input);
    if (!target) return;
    if (
      target.issuedAt > now + 5_000 ||
      target.expiresAt <= now ||
      target.expiresAt <= target.issuedAt ||
      target.expiresAt - target.issuedAt > 60_000
    )
      return;
    return target;
  } catch {
    return;
  }
}

/** The split argument must be the result returned by the owner's guarded client. */
export async function issuePassiveTarget(
  owner: Owner,
  split: MutationResult<TypedMutationEvidence>,
  child: PassiveTarget["child"],
  launchGeneration: string,
): Promise<PassiveTarget | undefined> {
  try {
    if (!(await owner.validate()) || !owner.isAccepting()) return;
    if (
      split.status !== "applied" ||
      !isVerifiedGuardedSplit(owner, split) ||
      split.value.kind !== "split" ||
      !split.value.pane
    )
      return;
    const pane = split.value.pane;
    const binding = owner.getBinding();
    if (
      pane.pane_id === binding.pane.paneId ||
      pane.workspace_id !== binding.pane.workspaceId ||
      pane.tab_id !== binding.pane.tabId
    )
      return;
    const now = Date.now();
    const candidate = {
      version: 1,
      launchId: randomUUID(),
      launchGeneration,
      ownerGeneration: owner.generation,
      issuedAt: now,
      expiresAt: now + 60_000,
      server: {
        pid: binding.server.pid,
        version: binding.server.version,
        canonicalUrl: binding.server.urls[0],
      },
      root: { sessionId: binding.session.id, incarnation: binding.session.created },
      child: {
        sessionId: child.sessionId,
        incarnation: child.incarnation,
        location: { directory: child.location.directory, workspaceID: child.location.workspaceID },
      },
      pane: {
        paneId: pane.pane_id,
        terminalId: pane.terminal_id,
        herdrSession: binding.pane.herdrSession,
        socketPath: binding.pane.socketPath,
        workspaceId: pane.workspace_id,
        tabId: pane.tab_id,
      },
    };
    const target = decodePassiveTarget(JSON.stringify(candidate), now);
    if (!target || !(await owner.validate()) || !owner.isAccepting()) return;
    return target;
  } catch {
    return;
  }
}

export function encodePassiveTarget(target: PassiveTarget): string | undefined {
  try {
    const encoded = JSON.stringify(target);
    return decodePassiveTarget(encoded) ? encoded : undefined;
  } catch {
    return;
  }
}

/** Expected identity must come from an independently verified source, not the handoff. */
export function correlatePassiveTarget(
  encoded: string | undefined,
  expected: PassiveTarget,
): PassiveTarget | undefined {
  try {
    const target = decodePassiveTarget(encoded);
    const reference = decodePassiveTarget(JSON.stringify(expected));
    if (!target || !reference || JSON.stringify(target) !== JSON.stringify(reference)) return;
    return target;
  } catch {
    return;
  }
}

/** This only builds a non-secret command; it grants no authority to run it. */
export function buildPassiveTargetCommand(
  target: PassiveTarget,
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
  diagnosticCorrelation?: {
    readonly rootCorrelation: number;
    readonly childCorrelation: number;
    readonly runtimeInstanceId?: string;
  },
): string | undefined {
  const encoded = encodePassiveTarget(target);
  if (!encoded) return;
  const captured = decodePassiveTarget(encoded);
  if (!captured) return;
  // Herdr runs this command from its own pane environment, not the Root TUI's.
  // Forward only the non-secret directories needed for service discovery and
  // Bun's native-library extraction; never copy the Root environment wholesale.
  const runtimeEnvironment = PASSIVE_CHILD_RUNTIME_ENV_KEYS.flatMap((key) => {
    const value = environment[key];
    return typeof value === "string" && isSafeRuntimeDirectory(value)
      ? [`${key}=${quoteShell(value)}`]
      : [];
  });
  const debug = environment.HERDR_CHILD_PANES_DEBUG;
  const debugEnabled =
    debug !== undefined &&
    debug.trim() === debug &&
    ["1", "true", "yes"].includes(debug.toLowerCase());
  if (debug !== undefined && debugEnabled)
    runtimeEnvironment.push(`HERDR_CHILD_PANES_DEBUG=${quoteShell(debug)}`);
  if (
    debugEnabled &&
    diagnosticCorrelation &&
    Number.isSafeInteger(diagnosticCorrelation.rootCorrelation) &&
    diagnosticCorrelation.rootCorrelation > 0 &&
    Number.isSafeInteger(diagnosticCorrelation.childCorrelation) &&
    diagnosticCorrelation.childCorrelation > 0
  ) {
    runtimeEnvironment.push(
      `${DIAGNOSTIC_ROOT_CORRELATION_ENV}=${diagnosticCorrelation.rootCorrelation}`,
      `${DIAGNOSTIC_CHILD_CORRELATION_ENV}=${diagnosticCorrelation.childCorrelation}`,
    );
    if (
      diagnosticCorrelation.runtimeInstanceId &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        diagnosticCorrelation.runtimeInstanceId,
      )
    )
      runtimeEnvironment.push(
        `${DIAGNOSTIC_INSTANCE_ENV}=${quoteShell(diagnosticCorrelation.runtimeInstanceId)}`,
      );
  }
  const prefix = runtimeEnvironment.length > 0 ? `${runtimeEnvironment.join(" ")} ` : "";
  return `${prefix}HERDR_CHILD_PANES_PASSIVE=1 HERDR_CHILD_PANES_TARGET=${quoteShell(encoded)} node ${quoteShell(passiveLauncherPath)}`;
}
