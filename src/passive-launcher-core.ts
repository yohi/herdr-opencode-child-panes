import { isSpawnableExecutablePath } from "./child-executable.js";
import { herdrSessionIdentity } from "./herdr-session.js";
import {
  type PassiveTarget,
  correlatePassiveTarget,
  decodePassiveTarget,
  encodePassiveTarget,
} from "./passive-target.js";
import {
  DIAGNOSTIC_CHILD_CORRELATION_ENV,
  DIAGNOSTIC_INSTANCE_ENV,
  DIAGNOSTIC_ROOT_CORRELATION_ENV,
} from "./runtime-diagnostics.js";
import { canonicalServerUrl } from "./server-url.js";

export interface DiscoveredServiceEndpoint {
  readonly url: string;
  readonly auth?: {
    readonly type: "basic";
    readonly username: string;
    readonly password: string;
  };
}

export interface PassiveServerInfo {
  readonly pid: number;
  readonly version: string;
  readonly urls: readonly string[];
}

export interface PassiveChildLaunchPlan {
  /** Absolute, verified Child executable; never resolved through PATH. */
  readonly command: string;
  readonly args: readonly [string, "--server", string];
  readonly environment: Readonly<Record<string, string>>;
}

export interface BuildPassiveChildLaunchInput {
  readonly encodedTarget: string | undefined;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /** Independent, live Root-issued evidence; absent until product wiring provides it. */
  readonly launchEvidence?: () => Promise<PassiveTarget | undefined>;
  /** Confirms the current Herdr pane is the one the Root issued; absence denies. */
  readonly verifyPane?: (target: PassiveTarget) => Promise<boolean>;
  /** Atomic one-use launcher admission, separate from child navigation replay protection. */
  readonly consumeLaunch?: (encoded: string, expected: PassiveTarget) => Promise<boolean>;
  /**
   * Selects the spawn target for the credential-carrying Child from the
   * authenticated service identity; absence or an unusable result denies the
   * whole launch before any credential leaves the launcher process.
   */
  readonly resolveExecutable: (server: { pid: number; version: string }) => Promise<
    string | undefined
  >;
  readonly discover: (version: string) => Promise<DiscoveredServiceEndpoint | undefined>;
  readonly inspect: (endpoint: DiscoveredServiceEndpoint) => Promise<PassiveServerInfo>;
}

const CHILD_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "COLORTERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "BUN_TMPDIR",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "HERDR_CHILD_PANES_DEBUG",
  DIAGNOSTIC_ROOT_CORRELATION_ENV,
  DIAGNOSTIC_CHILD_CORRELATION_ENV,
  DIAGNOSTIC_INSTANCE_ENV,
  "HERDR_ENV",
  "HERDR_PANE_ID",
  "HERDR_SESSION",
  "HERDR_SOCKET_PATH",
  "HERDR_WORKSPACE_ID",
  "HERDR_TAB_ID",
] as const;

function isLoopbackCanonicalUrl(input: string): boolean {
  try {
    const url = new URL(input);
    if (
      url.href !== input ||
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    )
      return false;
    const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (hostname === "localhost" || hostname === "::1") return true;
    const octets = hostname.split(".");
    return (
      octets.length === 4 &&
      octets[0] === "127" &&
      octets.slice(1).every((octet) => /^(0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)
    );
  } catch {
    return false;
  }
}

function childEnvironment(
  parent: Readonly<NodeJS.ProcessEnv>,
  encodedTarget: string,
  password: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of CHILD_ENV_KEYS) {
    const value = parent[key];
    if (typeof value === "string" && value.length > 0) result[key] = value;
  }
  result.HERDR_CHILD_PANES_PASSIVE = "1";
  result.HERDR_CHILD_PANES_TARGET = encodedTarget;
  result.OPENCODE_PASSWORD = password;
  return result;
}

/** Resolve and verify the existing registered service before constructing a child-only launch. */
export async function buildPassiveChildLaunch(
  input: BuildPassiveChildLaunchInput,
): Promise<PassiveChildLaunchPlan | undefined> {
  try {
    if (
      input.environment.HERDR_CHILD_PANES_PASSIVE !== "1" ||
      input.encodedTarget === undefined ||
      input.environment.HERDR_CHILD_PANES_TARGET !== input.encodedTarget
    )
      return;
    const target = decodePassiveTarget(input.encodedTarget);
    const encoded = target && encodePassiveTarget(target);
    if (
      !target ||
      encoded !== input.encodedTarget ||
      !isLoopbackCanonicalUrl(target.server.canonicalUrl)
    )
      return;
    const evidence = await input.launchEvidence?.();
    if (!evidence || !correlatePassiveTarget(encoded, evidence)) return;
    if (
      input.environment.HERDR_PANE_ID !== evidence.pane.paneId ||
      herdrSessionIdentity(input.environment) !== evidence.pane.herdrSession ||
      input.environment.HERDR_SOCKET_PATH !== evidence.pane.socketPath ||
      !(await input.verifyPane?.(evidence))
    )
      return;
    if (!(await input.consumeLaunch?.(encoded, evidence))) return;
    const admitted = await input.launchEvidence?.();
    if (!admitted || !correlatePassiveTarget(encoded, admitted)) return;

    const endpoint = await input.discover(target.server.version);
    if (
      !endpoint ||
      canonicalServerUrl(endpoint.url) !== target.server.canonicalUrl ||
      !isLoopbackCanonicalUrl(target.server.canonicalUrl) ||
      endpoint.auth?.type !== "basic" ||
      endpoint.auth.username !== "opencode" ||
      typeof endpoint.auth.password !== "string" ||
      endpoint.auth.password.length === 0
    )
      return;

    const info = await input.inspect(endpoint);
    if (
      info.pid !== target.server.pid ||
      info.version !== target.server.version ||
      canonicalServerUrl(info.urls[0]) !== target.server.canonicalUrl
    )
      return;
    const fresh = await input.launchEvidence?.();
    if (!fresh || !correlatePassiveTarget(encoded, fresh)) return;

    // The credential exists only inside the returned plan, so the spawn target
    // is selected and verified before any credential is prepared. Evidence is
    // revalidated once more after executable resolution so a Root revocation or
    // expiry during that verification cannot yield a credential-bearing plan.
    const executable = await input.resolveExecutable({ pid: info.pid, version: info.version });
    if (executable === undefined || !isSpawnableExecutablePath(executable)) return;
    const final = await input.launchEvidence?.();
    if (!final || !correlatePassiveTarget(encoded, final)) return;

    return {
      command: executable,
      args: [target.child.location.directory, "--server", target.server.canonicalUrl],
      environment: childEnvironment(input.environment, encoded, endpoint.auth.password),
    };
  } catch {
    return;
  }
}
