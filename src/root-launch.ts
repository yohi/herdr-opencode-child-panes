import { guardedSplitAuthProfile, isVerifiedGuardedSplit } from "./guarded-herdr-client.js";
import type { ChildEvidence } from "./guarded-herdr-client.js";
import type { TypedMutationEvidence } from "./herdr-client.js";
import type { MutationResult } from "./mutation-result.js";
import type { acquireGuard } from "./ownership-guard.js";
import type { LaunchPulse } from "./passive-channel.js";
import {
  type TargetObservationInput,
  observeActiveTarget,
  observePassiveTarget,
} from "./passive-existing.js";
import {
  type PassiveTarget,
  buildPassiveTargetCommand,
  correlatePassiveTarget,
  decodePassiveTarget,
  issuePassiveTarget,
} from "./passive-target.js";

type Owner = NonNullable<Awaited<ReturnType<typeof acquireGuard>>>;
type StartupRequest = {
  readonly kind: string;
  readonly paneId: string;
  readonly generation: string;
  readonly command?: string;
};
export type StartupAuthority = object;
const startupAuthorities = new WeakMap<
  object,
  {
    owner: Owner;
    target: PassiveTarget;
    command: string;
    authProfile: string;
    consumed: boolean;
    revoked: boolean;
  }
>();
const claimedSplits = new WeakMap<object, WeakSet<object>>();

/** Checking or consuming requires the opaque object minted by a Root registry. */
export function checkStartupAuthority(
  owner: Owner,
  authority: StartupAuthority,
  request: StartupRequest,
  authProfile: string | undefined,
): PassiveTarget | undefined {
  const record = startupAuthorities.get(authority);
  if (
    !record ||
    record.consumed ||
    record.revoked ||
    record.owner !== owner ||
    record.authProfile !== authProfile ||
    request.kind !== "run" ||
    request.generation !== owner.generation ||
    request.generation !== record.target.ownerGeneration ||
    request.paneId !== record.target.pane.paneId ||
    request.command !== record.command ||
    !decodePassiveTarget(JSON.stringify(record.target))
  )
    return;
  return structuredClone(record.target);
}

export function consumeStartupAuthority(
  owner: Owner,
  authority: StartupAuthority,
  request: StartupRequest,
  authProfile: string | undefined,
): boolean {
  if (!checkStartupAuthority(owner, authority, request, authProfile)) return false;
  const record = startupAuthorities.get(authority);
  if (!record || record.consumed) return false;
  record.consumed = true;
  return true;
}

/** Root-local records are populated only by this owner's guarded split issuance. */
export function createRootLaunchRegistry(owner: Owner) {
  const records = new Map<string, PassiveTarget>();
  const confirmed = new Set<string>();
  const authorities = new Map<string, StartupAuthority>();
  const profiles = new Map<string, string>();
  let revokedAll = false;

  function revokeLaunch(launchId: string): void {
    records.delete(launchId);
    confirmed.delete(launchId);
    profiles.delete(launchId);
    const authority = authorities.get(launchId);
    authorities.delete(launchId);
    if (authority) {
      const startup = startupAuthorities.get(authority);
      if (startup) {
        startup.revoked = true;
        startup.consumed = true;
      }
    }
  }

  async function launchEvidence(launchId: string): Promise<PassiveTarget | undefined> {
    try {
      const record = records.get(launchId);
      if (
        !record ||
        !(await owner.validate()) ||
        !owner.isAccepting() ||
        records.get(launchId) !== record
      )
        return;
      return decodePassiveTarget(JSON.stringify(record));
    } catch {
      return;
    }
  }
  async function activeEvidence(launchId: string): Promise<PassiveTarget | undefined> {
    try {
      const record = records.get(launchId);
      if (
        !record ||
        !confirmed.has(launchId) ||
        !(await owner.validate()) ||
        !owner.isAccepting() ||
        records.get(launchId) !== record
      )
        return;
      return structuredClone(record);
    } catch {
      return;
    }
  }
  return {
    async issue(
      split: MutationResult<TypedMutationEvidence>,
      child: PassiveTarget["child"],
      launchGeneration: string,
    ): Promise<PassiveTarget | undefined> {
      if (revokedAll || !isVerifiedGuardedSplit(owner, split)) return;
      let claimed = claimedSplits.get(owner);
      if (!claimed) {
        claimed = new WeakSet<object>();
        claimedSplits.set(owner, claimed);
      }
      if (claimed.has(split)) return;
      claimed.add(split);
      const target = await issuePassiveTarget(owner, split, child, launchGeneration);
      if (
        revokedAll ||
        !target ||
        records.has(target.launchId) ||
        !(await owner.validate()) ||
        revokedAll
      )
        return;
      records.set(target.launchId, structuredClone(target));
      const profile = guardedSplitAuthProfile(owner, split);
      if (profile) profiles.set(target.launchId, profile);
      return structuredClone(target);
    },
    launchEvidence,
    activeEvidence,
    revoke(launchId: string): void {
      revokeLaunch(launchId);
    },
    revokeAll(): void {
      revokedAll = true;
      for (const launchId of [...records.keys()]) revokeLaunch(launchId);
    },
    async publishEvidence(
      launchId: string,
      write: (pulse: LaunchPulse) => Promise<void>,
    ): Promise<boolean> {
      try {
        const record = (await launchEvidence(launchId)) ?? (await activeEvidence(launchId));
        if (!record) return false;
        const observedAt = Date.now();
        const pulse = { target: record, observedAt, expiresAt: observedAt + 5_000 };
        await write(pulse);
        return (
          records.has(launchId) &&
          pulse.expiresAt > Date.now() &&
          (await owner.validate()) &&
          owner.isAccepting() &&
          records.has(launchId)
        );
      } catch {
        return false;
      }
    },
    async childEvidence(
      paneId: string,
      readStatus: () => Promise<unknown>,
      observations: Omit<TargetObservationInput, "encoded" | "launchEvidence">,
      report?: (outcome: "accepted" | "stale" | "rejected") => void,
    ): Promise<ChildEvidence | undefined> {
      let outcome: "accepted" | "stale" | "rejected" = "rejected";
      try {
        const matches = [...records.values()].filter(
          (record) => record.pane.paneId === paneId && confirmed.has(record.launchId),
        );
        if (matches.length !== 1) return;
        const record = await activeEvidence(matches[0].launchId);
        if (!record) return;
        const raw = JSON.stringify(await readStatus());
        if (!raw) return;
        const state: unknown = JSON.parse(raw);
        if (typeof state !== "object" || state === null || Array.isArray(state)) return;
        const item = state as Record<string, unknown>;
        if (
          Object.keys(item)
            .sort((left, right) => left.localeCompare(right))
            .join(",") !== "expiresAt,observedAt,routeSessionId,target,version" ||
          item.version !== 1 ||
          item.routeSessionId !== record.child.sessionId ||
          JSON.stringify(item.target) !== JSON.stringify(record) ||
          typeof item.observedAt !== "number" ||
          !Number.isFinite(item.observedAt) ||
          typeof item.expiresAt !== "number" ||
          !Number.isFinite(item.expiresAt) ||
          item.expiresAt <= item.observedAt ||
          item.expiresAt - item.observedAt > 5_000
        )
          return;
        const observedAt = Date.now();
        if (item.observedAt < record.issuedAt || item.expiresAt <= observedAt) {
          outcome = "stale";
          return;
        }
        if (item.observedAt > observedAt + 5_000 || item.expiresAt > observedAt + 5_000) return;
        const input: TargetObservationInput = {
          ...observations,
          encoded: JSON.stringify(record),
          launchEvidence: () => activeEvidence(record.launchId),
        };
        await observeActiveTarget(input, record);
        if (
          raw !== JSON.stringify(await readStatus()) ||
          !(await activeEvidence(record.launchId)) ||
          !records.has(record.launchId) ||
          item.expiresAt <= Date.now()
        )
          return;
        outcome = "accepted";
        return {
          rootSessionId: record.root.sessionId,
          rootIncarnation: record.root.incarnation,
          serverPid: record.server.pid,
          serverVersion: record.server.version,
          serverUrl: record.server.canonicalUrl,
          herdrSession: record.pane.herdrSession,
          socketPath: record.pane.socketPath,
          ownerGeneration: record.ownerGeneration,
          paneId: record.pane.paneId,
          terminalId: record.pane.terminalId,
          workspaceId: record.pane.workspaceId,
          tabId: record.pane.tabId,
          launchId: record.launchId,
          launchGeneration: record.launchGeneration,
          sessionId: record.child.sessionId,
          sessionIncarnation: record.child.incarnation,
          expiresAt: item.expiresAt,
          dedicated: true,
          valid: true,
        };
      } catch {
        return;
      } finally {
        try {
          report?.(outcome);
        } catch {
          /* Diagnostics never influence evidence acceptance. */
        }
      }
    },
    /** A short-lived route hint used only to veto deletion cleanup after reassignment. */
    async childRouteSessionId(
      paneId: string,
      readStatus: () => Promise<unknown>,
      observedAfter?: number,
    ): Promise<string | undefined> {
      try {
        if (observedAfter !== undefined && !Number.isFinite(observedAfter)) return;
        const matches = [...records.values()].filter(
          (record) => record.pane.paneId === paneId && confirmed.has(record.launchId),
        );
        if (matches.length !== 1) return;
        const record = await activeEvidence(matches[0].launchId);
        if (!record) return;
        const raw = JSON.stringify(await readStatus());
        if (!raw) return;
        const state: unknown = JSON.parse(raw);
        if (typeof state !== "object" || state === null || Array.isArray(state)) return;
        const item = state as Record<string, unknown>;
        if (
          Object.keys(item)
            .sort((left, right) => left.localeCompare(right))
            .join(",") !== "expiresAt,observedAt,routeSessionId,target,version" ||
          item.version !== 1 ||
          typeof item.routeSessionId !== "string" ||
          item.routeSessionId.length === 0 ||
          item.routeSessionId.length > 1_024 ||
          JSON.stringify(item.target) !== JSON.stringify(record) ||
          typeof item.observedAt !== "number" ||
          !Number.isFinite(item.observedAt) ||
          (observedAfter !== undefined && item.observedAt <= observedAfter) ||
          typeof item.expiresAt !== "number" ||
          !Number.isFinite(item.expiresAt) ||
          item.observedAt < record.issuedAt ||
          item.observedAt > Date.now() + 5_000 ||
          item.expiresAt <= Date.now() ||
          item.expiresAt > Date.now() + 5_000 ||
          item.expiresAt <= item.observedAt ||
          item.expiresAt - item.observedAt > 5_000
        )
          return;
        if (
          raw !== JSON.stringify(await readStatus()) ||
          !(await activeEvidence(record.launchId)) ||
          !records.has(record.launchId) ||
          item.expiresAt <= Date.now()
        )
          return;
        return item.routeSessionId;
      } catch {
        return;
      }
    },
    async startupAuthority(
      launchId: string,
      environment: Readonly<NodeJS.ProcessEnv> = process.env,
      diagnosticCorrelation?: {
        readonly rootCorrelation: number;
        readonly childCorrelation: number;
        readonly runtimeInstanceId?: string;
      },
    ): Promise<StartupAuthority | undefined> {
      const target = await launchEvidence(launchId);
      if (!target || !records.has(launchId) || confirmed.has(launchId)) return;
      const authProfile = profiles.get(launchId);
      if (!authProfile) return;
      const existing = authorities.get(launchId);
      if (existing) {
        const state = startupAuthorities.get(existing);
        return state?.consumed || state?.revoked ? undefined : existing;
      }
      // The recorded command must match the dispatched one byte-for-byte, so the
      // env snapshot and diagnostic correlation used at dispatch time are passed
      // through to this same trusted builder; callers never register command
      // strings directly.
      const command = buildPassiveTargetCommand(target, environment, diagnosticCorrelation);
      if (!command) return;
      const capability = Object.freeze({});
      startupAuthorities.set(capability, {
        owner,
        target,
        command,
        authProfile,
        consumed: false,
        revoked: false,
      });
      authorities.set(launchId, capability);
      return capability;
    },
    async confirm(
      launchId: string,
      readCompletion: () => Promise<unknown>,
      observations: Omit<TargetObservationInput, "encoded" | "launchEvidence">,
    ): Promise<boolean> {
      try {
        const record = await launchEvidence(launchId);
        if (!record) return false;
        const completion = await readCompletion();
        const completionSnapshot = JSON.stringify(completion);
        if (typeof completion !== "object" || completion === null || Array.isArray(completion))
          return false;
        const item = completion as Record<string, unknown>;
        if (
          Object.keys(item)
            .sort((left, right) => left.localeCompare(right))
            .join(",") !== "completedAt,target,version" ||
          item.version !== 1 ||
          typeof item.completedAt !== "number" ||
          !Number.isFinite(item.completedAt) ||
          item.completedAt < record.issuedAt ||
          item.completedAt > Date.now() + 5_000 ||
          item.completedAt >= record.expiresAt ||
          !correlatePassiveTarget(JSON.stringify(item.target), record)
        )
          return false;
        const input: TargetObservationInput = {
          ...observations,
          encoded: JSON.stringify(record),
          launchEvidence: () => launchEvidence(launchId),
        };
        const first = await observePassiveTarget(input, record);
        const second = await observePassiveTarget(input, record);
        if (
          first !== second ||
          completionSnapshot !== JSON.stringify(await readCompletion()) ||
          !(await launchEvidence(launchId)) ||
          !records.has(launchId)
        )
          return false;
        confirmed.add(launchId);
        const authority = authorities.get(launchId);
        const startup = authority && startupAuthorities.get(authority);
        if (startup) startup.consumed = true;
        return true;
      } catch {
        return false;
      }
    },
  };
}
