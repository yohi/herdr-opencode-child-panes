import { OpenCode, isUnauthorizedError } from "@opencode/client/promise";
import { type Endpoint, Service } from "@opencode/client/service";
import type { AuthObservation } from "./auth-profile.js";
import { type HerdrStatus, readHerdrStatus } from "./herdr-status.js";
import { OPEN_CODE_READ_TIMEOUT_MS } from "./open-code-read.js";

/**
 * Root-side, non-secret authentication observation for the Guard. It never reports
 * "authenticated" from the mere presence of a credential: it requires that the
 * registered local service is the very server this Root is connected to, that it
 * demands authentication (an anonymous read is refused), and that the registered
 * credential is accepted by that same server. The credential lives only in the
 * in-memory request headers of the probe and is never part of the result.
 */

export interface ObservedServer {
  readonly pid: number;
  readonly version: string;
  readonly url: string;
}

type ProbeResult =
  | { readonly kind: "ok"; readonly pid: number; readonly version: string }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "error" };

export interface RootAuthDeps {
  /** The Root's own current view of its server, from its authenticated public client. */
  readonly expected: () => Promise<ObservedServer>;
  /** Public registered-service discovery (version-matched); may be absent. */
  readonly discover: (version: string) => Promise<Endpoint | undefined>;
  /** One read-only `server.info` request, with or without the registered credential. */
  readonly probe: (url: string, auth: Endpoint["auth"] | undefined) => Promise<ProbeResult>;
  readonly herdr: () => Promise<HerdrStatus | undefined>;
}

type Observation = Omit<AuthObservation, "server">;

function parse(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    )
      return;
    return url;
  } catch {
    return;
  }
}

/** Compares server origins only; a trailing slash is the sole tolerated difference. */
export function sameServerUrl(left: string, right: string): boolean {
  const a = parse(left);
  const b = parse(right);
  return a !== undefined && b !== undefined && a.href === b.href;
}

async function safeProbe(
  deps: RootAuthDeps,
  url: string,
  auth: Endpoint["auth"] | undefined,
): Promise<ProbeResult> {
  try {
    return await deps.probe(url, auth);
  } catch {
    return { kind: "error" };
  }
}

function isLoopback(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  const octets = host.split(".");
  return (
    octets.length === 4 &&
    octets[0] === "127" &&
    octets.slice(1).every((octet) => /^(0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)
  );
}

export function createRootAuthObservation(
  deps: RootAuthDeps,
): () => Promise<Observation | undefined> {
  return async () => {
    try {
      const herdr = await deps.herdr();
      if (!herdr) return;
      const expected = await deps.expected();
      const base = { herdrVersion: herdr.version, protocolVersion: herdr.protocol };
      const unknown = (credential: Observation["credential"] = "unknown"): Observation => ({
        ...base,
        credential,
        authentication: "unknown",
      });

      const endpoint = await deps.discover(expected.version);
      if (!endpoint) return unknown();
      const url = parse(endpoint.url);
      if (!url || !isLoopback(url) || !sameServerUrl(endpoint.url, expected.url)) {
        return unknown(endpoint.auth?.password ? "present" : "missing");
      }
      const credential = endpoint.auth?.password ? "present" : "missing";
      if (credential === "missing")
        return { ...base, credential, authentication: "unauthenticated" };

      // The server must actually demand authentication...
      const anonymous = await safeProbe(deps, url.href, undefined);
      if (anonymous.kind === "error") return unknown(credential);
      if (anonymous.kind === "ok")
        return { ...base, credential, authentication: "unauthenticated" };
      // ...and accept the registered credential as the very server this Root is on.
      const authed = await safeProbe(deps, url.href, endpoint.auth);
      if (authed.kind === "unauthorized") return { ...base, credential, authentication: "failed" };
      if (authed.kind !== "ok") return unknown(credential);
      if (authed.pid !== expected.pid || authed.version !== expected.version) {
        return unknown(credential);
      }
      return { ...base, credential, authentication: "authenticated" };
    } catch {
      return;
    }
  };
}

/** Product wiring: public client for the Root's own identity, public Service API for discovery. */
export function createDefaultRootAuthObservation(ctx: {
  readonly client: {
    readonly server: {
      info(options?: { signal?: AbortSignal }): Promise<{
        pid: number;
        version: string;
        urls: readonly string[];
      }>;
    };
  };
}): () => Promise<Observation | undefined> {
  return createRootAuthObservation({
    expected: async () => {
      const info = await ctx.client.server.info({
        signal: AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS),
      });
      return { pid: info.pid, version: info.version, url: info.urls[0] ?? "" };
    },
    discover: (version) => Service.discover({ version }),
    probe: async (url, auth) => {
      try {
        const endpoint: Endpoint = { url, ...(auth ? { auth } : {}) };
        const client = OpenCode.make({ baseUrl: url, headers: Service.headers(endpoint) });
        const info = await client.server.info({ signal: AbortSignal.timeout(3_000) });
        return { kind: "ok", pid: info.pid, version: info.version };
      } catch (error) {
        return isUnauthorizedError(error) ? { kind: "unauthorized" } : { kind: "error" };
      }
    },
    herdr: () => readHerdrStatus(),
  });
}
