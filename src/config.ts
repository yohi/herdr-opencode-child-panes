import type { Direction, HerdrChildPanesConfig } from "./types.js";

export const DEFAULT_CONFIG: HerdrChildPanesConfig = {
  enabled: true,
  idleGraceMs: 10000,
  maxPanes: 4,
  direction: "auto",
  closeRetries: 3,
  debug: false,
};

const VALID_DIRECTIONS: readonly Direction[] = ["auto", "right", "down"];

export interface ChildPanesOptions {
  readonly enabled?: unknown;
  readonly maxPanes?: unknown;
}

export interface ActivationPolicy {
  readonly enabled: boolean;
  readonly explicitlyOptedIn: boolean;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return fallback;
  if (normalized === "0" || normalized === "false" || normalized === "no") {
    return false;
  }
  if (normalized === "1" || normalized === "true" || normalized === "yes") {
    return true;
  }
  return fallback;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  if (trimmed === "") return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    return fallback;
  }
  return parsed;
}

function parseDirection(value: string | undefined, fallback: Direction): Direction {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  return VALID_DIRECTIONS.find((direction) => direction === normalized) ?? fallback;
}

export function resolveActivationPolicy(
  env: NodeJS.ProcessEnv,
  options: ChildPanesOptions = {},
): ActivationPolicy {
  const enabled =
    parseBoolean(env.HERDR_CHILD_PANES, DEFAULT_CONFIG.enabled) && options.enabled !== false;
  const explicitlyOptedIn =
    enabled &&
    (options.enabled === true ||
      (env.HERDR_CHILD_PANES !== undefined &&
        env.HERDR_CHILD_PANES.trim() === env.HERDR_CHILD_PANES &&
        ["1", "true", "yes"].includes(env.HERDR_CHILD_PANES.toLowerCase())));
  return { enabled, explicitlyOptedIn };
}

/**
 * Parse plugin configuration from environment variables.
 *
 * Invalid optional values fall back to defaults rather than throwing.
 */
export function parseConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: ChildPanesOptions = {},
): HerdrChildPanesConfig {
  const activation = resolveActivationPolicy(env, options);
  return {
    enabled: activation.enabled,
    idleGraceMs: parsePositiveInt(env.HERDR_CHILD_PANES_IDLE_MS, DEFAULT_CONFIG.idleGraceMs),
    maxPanes:
      typeof options.maxPanes === "number" &&
      Number.isInteger(options.maxPanes) &&
      options.maxPanes >= 1
        ? options.maxPanes
        : parsePositiveInt(env.HERDR_CHILD_PANES_MAX, DEFAULT_CONFIG.maxPanes),
    direction: parseDirection(env.HERDR_CHILD_PANES_DIRECTION, DEFAULT_CONFIG.direction),
    closeRetries: DEFAULT_CONFIG.closeRetries,
    debug: parseBoolean(env.HERDR_CHILD_PANES_DEBUG, DEFAULT_CONFIG.debug),
  };
}
