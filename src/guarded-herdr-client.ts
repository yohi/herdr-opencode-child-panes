import { createAsyncQueue } from "./async-queue.js";
import { type AuthRequest, checkAuthProfile } from "./auth-profile.js";
export { checkAuthProfile } from "./auth-profile.js";
import type { TypedMutationEvidence, createTypedHerdrClient } from "./herdr-client.js";
import { type MutationResult, classifyMutation } from "./mutation-result.js";
import type { ShutdownEvidence, acquireGuard } from "./ownership-guard.js";
import {
  type StartupAuthority,
  checkStartupAuthority,
  consumeStartupAuthority,
} from "./root-launch.js";

type Operation = "split" | "run" | "resize" | "close";

/**
 * Experimental adapter seam only. Target-specific authorization and result
 * evidence must be implemented before this can be connected to Herdr.
 */
export function createGuardedHerdrClient(deps: {
  readonly authorize: (kind: Operation) => Promise<boolean>;
  readonly begin: () => Promise<boolean>;
  readonly validate: () => Promise<boolean>;
  readonly quarantine: () => void;
}) {
  const queue = createAsyncQueue();
  let blocked = false;
  return {
    execute<T>(
      kind: Operation,
      dispatch: () => Promise<{ readonly kind: "admitted" | "not-applied" }>,
      verify: () => Promise<T | undefined>,
    ): Promise<MutationResult<T>> {
      return queue.enqueue(async () => {
        if (blocked) return { status: "rejected", reason: "quarantined" };
        try {
          if (!(await deps.validate()) || !(await deps.authorize(kind)) || !(await deps.begin())) {
            return { status: "rejected", reason: "not-authorized" };
          }
          if (!(await deps.validate()) || !(await deps.authorize(kind))) {
            blocked = true;
            deps.quarantine();
            return { status: "rejected", reason: "authorization-lost" };
          }
          const result = await classifyMutation(dispatch, verify);
          if (!(await deps.validate())) {
            blocked = true;
            deps.quarantine();
            return { status: "unknown", reason: "authorization-lost" };
          }
          // Until safe marker settlement is implemented, never permit a second mutation.
          blocked = true;
          deps.quarantine();
          return result;
        } catch {
          blocked = true;
          deps.quarantine();
          return { status: "unknown", reason: "guard-failed" };
        }
      });
    },
  };
}

type Owner = NonNullable<Awaited<ReturnType<typeof acquireGuard>>>;
type TypedClient = ReturnType<typeof createTypedHerdrClient>;
function sameChildIdentity(left: ChildEvidence | undefined, right: ChildEvidence): boolean {
  if (!left) return false;
  const { expiresAt: _leftExpiry, ...leftIdentity } = left;
  const { expiresAt: _rightExpiry, ...rightIdentity } = right;
  return JSON.stringify(leftIdentity) === JSON.stringify(rightIdentity);
}
const verifiedSplits = new WeakMap<
  object,
  { readonly owner: Owner; readonly snapshot: string; readonly authProfile?: string }
>();

/** In-process provenance only; cloned, modified or foreign-owner results are not accepted. */
export function isVerifiedGuardedSplit(
  owner: Owner,
  result: MutationResult<TypedMutationEvidence>,
): boolean {
  const proof = verifiedSplits.get(result);
  return proof?.owner === owner && proof.snapshot === JSON.stringify(result);
}

export function guardedSplitAuthProfile(
  owner: Owner,
  result: MutationResult<TypedMutationEvidence>,
): string | undefined {
  if (!isVerifiedGuardedSplit(owner, result)) return;
  return verifiedSplits.get(result)?.authProfile;
}

export interface ChildEvidence {
  readonly rootSessionId: string;
  readonly rootIncarnation: number;
  readonly serverPid: number;
  readonly serverVersion: string;
  readonly serverUrl: string;
  readonly herdrSession: string;
  readonly socketPath: string;
  readonly ownerGeneration: string;
  readonly paneId: string;
  readonly terminalId: string;
  readonly workspaceId: string;
  readonly tabId: string;
  readonly launchId: string;
  readonly launchGeneration: string;
  readonly sessionId: string;
  readonly sessionIncarnation: number;
  readonly expiresAt: number;
  readonly dedicated: boolean;
  readonly valid: boolean;
}

type RollbackSplitProof = {
  readonly split: MutationResult<TypedMutationEvidence>;
  readonly snapshot: string;
  readonly pane: Pick<ChildEvidence, "terminalId" | "workspaceId" | "tabId">;
  readonly beforeDispatch?: () => Promise<boolean>;
};

export function createTargetGuardedHerdrClient(deps: {
  readonly owner: Owner;
  readonly client: TypedClient;
  readonly childEvidence: (paneId: string) => Promise<ChildEvidence | undefined>;
  readonly resizeBoundary: (
    paneId: string,
    request?: Parameters<TypedClient["mutate"]>[0],
  ) => Promise<{ readonly complete: boolean; readonly affected: readonly string[] } | undefined>;
}) {
  const queue = createAsyncQueue();
  let blocked = false;
  let stopping = false;
  const requests = new Set<Promise<unknown>>();
  let shutdownPromise: Promise<"released" | "retained" | "pending"> | undefined;
  const root = deps.owner.binding.pane;
  const rollbackRequests = new WeakMap<object, RollbackSplitProof>();
  function verifiedRollbackSplit(
    split: MutationResult<TypedMutationEvidence>,
    paneId: string,
  ): RollbackSplitProof | undefined {
    if (
      !isVerifiedGuardedSplit(deps.owner, split) ||
      split.status !== "applied" ||
      split.value.kind !== "split"
    )
      return;
    const pane = split.value.pane;
    if (pane?.pane_id !== paneId || !pane.terminal_id || !pane.workspace_id || !pane.tab_id) return;
    return {
      split,
      snapshot: JSON.stringify(split),
      pane: {
        terminalId: pane.terminal_id,
        workspaceId: pane.workspace_id,
        tabId: pane.tab_id,
      },
    };
  }
  function rollbackSplitStillValid(proof: RollbackSplitProof, paneId: string): boolean {
    if (
      !isVerifiedGuardedSplit(deps.owner, proof.split) ||
      JSON.stringify(proof.split) !== proof.snapshot ||
      proof.split.status !== "applied" ||
      proof.split.value.kind !== "split"
    )
      return false;
    const pane = proof.split.value.pane;
    return (
      pane?.pane_id === paneId &&
      pane.terminal_id === proof.pane.terminalId &&
      pane.workspace_id === proof.pane.workspaceId &&
      pane.tab_id === proof.pane.tabId
    );
  }
  async function authValid(auth: AuthRequest | undefined): Promise<boolean> {
    if (!auth || typeof auth.profile !== "string" || typeof auth.observe !== "function")
      return false;
    try {
      const binding = deps.owner.getBinding();
      const expected = {
        pid: binding.server.pid,
        version: binding.server.version,
        canonicalUrl: binding.server.urls[0] ?? "",
      };
      return checkAuthProfile(auth.profile, expected, await auth.observe(), {
        limitedUseOptIn: auth.limitedUseOptIn,
      }).allowed;
    } catch {
      return false;
    }
  }
  function validateTargetEvidence(
    proof: ChildEvidence | undefined,
    paneId: string,
  ): ChildEvidence | undefined {
    if (
      !proof ||
      proof.valid !== true ||
      proof.dedicated !== true ||
      proof.paneId !== paneId ||
      proof.ownerGeneration !== deps.owner.generation ||
      proof.rootSessionId !== deps.owner.binding.session.id ||
      proof.serverPid !== deps.owner.binding.server.pid ||
      proof.rootIncarnation !== deps.owner.binding.session.created ||
      proof.serverVersion !== deps.owner.binding.server.version ||
      proof.serverUrl !== deps.owner.binding.server.urls[0] ||
      proof.herdrSession !== root.herdrSession ||
      proof.socketPath !== root.socketPath ||
      !Number.isFinite(proof.expiresAt) ||
      proof.expiresAt <= Date.now() ||
      !proof.terminalId ||
      !proof.workspaceId ||
      !proof.tabId ||
      !proof.launchId ||
      !proof.launchGeneration ||
      !proof.sessionId ||
      !Number.isFinite(proof.sessionIncarnation)
    )
      return;
    return structuredClone(proof);
  }
  async function child(paneId: string): Promise<ChildEvidence | undefined> {
    return validateTargetEvidence(await deps.childEvidence(paneId), paneId);
  }
  async function targetMatches(
    paneId: string,
    proof?: Pick<ChildEvidence, "terminalId" | "workspaceId" | "tabId">,
  ): Promise<boolean> {
    const target = await deps.client.getPane(paneId);
    const expected = proof ?? (paneId === root.paneId ? root : undefined);
    return (
      target.status === "found" &&
      expected !== undefined &&
      target.pane.pane_id === paneId &&
      target.pane.terminal_id === expected.terminalId &&
      target.pane.workspace_id === expected.workspaceId &&
      target.pane.tab_id === expected.tabId
    );
  }
  async function boundaryValid(
    paneId: string,
    request?: Parameters<TypedClient["mutate"]>[0],
  ): Promise<boolean> {
    const boundary = await deps.resizeBoundary(paneId, request);
    if (
      !boundary ||
      boundary.complete !== true ||
      !boundary.affected.includes(paneId) ||
      boundary.affected.length === 0
    )
      return false;
    const layout = await deps.client.getLayout(paneId);
    if (
      layout.status !== "found" ||
      layout.paneIds.length !== boundary.affected.length ||
      new Set(boundary.affected).size !== boundary.affected.length ||
      layout.paneIds.some((id) => !boundary.affected.includes(id))
    )
      return false;
    for (const id of boundary.affected) {
      if (id === root.paneId) {
        if (!(await targetMatches(id))) return false;
      } else {
        const proof = await child(id);
        if (!proof || !(await targetMatches(id, proof))) return false;
      }
    }
    return true;
  }
  return {
    executeStartup(
      input: Parameters<TypedClient["mutate"]>[0] & { readonly generation: string },
      authority: StartupAuthority,
      auth?: AuthRequest,
    ): Promise<MutationResult<TypedMutationEvidence>> {
      if (!authority || typeof authority !== "object")
        return Promise.resolve({ status: "rejected", reason: "startup-invalid" });
      return this.execute(input, authority, auth);
    },
    executeAttachSplit(
      input: Parameters<TypedClient["mutate"]>[0] & { readonly generation: string },
      auth: AuthRequest,
    ): Promise<MutationResult<TypedMutationEvidence>> {
      if (input.kind !== "split")
        return Promise.resolve({ status: "rejected", reason: "invalid-input" });
      return this.execute(input, undefined, auth, true);
    },
    shutdown(provideEvidence?: () => Promise<ShutdownEvidence | undefined>) {
      if (!shutdownPromise) {
        stopping = true;
        deps.owner.stopAccepting();
        shutdownPromise = queue.enqueue(async () => {
          await Promise.allSettled([...requests]);
          return deps.owner.shutdown(provideEvidence);
        });
      }
      return shutdownPromise;
    },
    executeRollbackClose(
      input: { readonly kind: "close"; readonly paneId: string; readonly generation: string },
      split: MutationResult<TypedMutationEvidence>,
      beforeDispatch?: () => Promise<boolean>,
    ): Promise<MutationResult<TypedMutationEvidence>> {
      if (beforeDispatch !== undefined && typeof beforeDispatch !== "function")
        return Promise.resolve({ status: "rejected", reason: "rollback-invalid" });
      // Reject a runtime accessor before it can return different operations at
      // the check and capture boundaries.
      if (!input || typeof input !== "object") {
        return Promise.resolve({ status: "rejected", reason: "rollback-invalid" });
      }
      let request: typeof input;
      try {
        const kind = Object.getOwnPropertyDescriptor(input, "kind");
        if (!kind || !("value" in kind) || kind.value !== "close")
          return Promise.resolve({ status: "rejected", reason: "rollback-invalid" });
        request = structuredClone(input);
      } catch {
        return Promise.resolve({ status: "rejected", reason: "rollback-invalid" });
      }
      // Validate and authorize only the captured request, never the caller-owned
      // object. Accessors on other fields may also have affected its snapshot.
      if (request.kind !== "close")
        return Promise.resolve({ status: "rejected", reason: "rollback-invalid" });
      const rollback = verifiedRollbackSplit(split, request.paneId);
      if (!rollback) return Promise.resolve({ status: "rejected", reason: "rollback-invalid" });
      rollbackRequests.set(request, beforeDispatch ? { ...rollback, beforeDispatch } : rollback);
      return this.execute(request);
    },
    execute(
      input: Parameters<TypedClient["mutate"]>[0] & { readonly generation: string },
      authority?: StartupAuthority,
      auth?: AuthRequest,
      requireAuth = false,
    ): Promise<MutationResult<TypedMutationEvidence>> {
      const rollback = rollbackRequests.get(input as object);
      if (rollback) rollbackRequests.delete(input as object);
      // The caller keeps ownership of the object it passed; capture it
      // synchronously so a later mutation cannot change the matched target or
      // the dispatched content.
      const captured = structuredClone(input);
      const capturedAuth = auth && {
        profile: auth.profile,
        observe: auth.observe,
        limitedUseOptIn: auth.limitedUseOptIn,
      };
      if (stopping || !deps.owner.reserveRequest())
        return Promise.resolve({ status: "rejected", reason: "stopping" });
      const request = queue
        .enqueue<MutationResult<TypedMutationEvidence>>(async () => {
          if (stopping || blocked || !(await deps.owner.validate(captured.generation)))
            return { status: "rejected", reason: "owner-invalid" };
          if ((authority || requireAuth) && !(await authValid(capturedAuth)))
            return { status: "rejected", reason: "auth-denied" };
          if (
            captured.paneId === root.paneId &&
            (captured.kind === "run" || captured.kind === "close")
          )
            return { status: "rejected", reason: "unverified-target" };
          const startup =
            authority &&
            checkStartupAuthority(deps.owner, authority, captured, capturedAuth?.profile);
          if (authority && !startup) return { status: "rejected", reason: "startup-invalid" };
          const getProof = child;
          if (rollback && !rollbackSplitStillValid(rollback, captured.paneId))
            return { status: "rejected", reason: "rollback-invalid" };
          const proof = rollback
            ? undefined
            : authority || captured.paneId === root.paneId
              ? undefined
              : await getProof(captured.paneId);
          const paneProof = startup?.pane ?? rollback?.pane ?? proof;
          if (
            (captured.paneId !== root.paneId && !paneProof) ||
            !(await targetMatches(captured.paneId, paneProof)) ||
            (captured.kind === "resize" && !(await boundaryValid(captured.paneId, captured))) ||
            !(await deps.owner.validate(captured.generation))
          )
            return { status: "rejected", reason: "target-mismatch" };
          if (!(await deps.owner.begin()))
            return { status: "rejected", reason: "marker-unavailable" };
          let settled = false;
          try {
            const fresh = proof && (await getProof(captured.paneId));
            if (
              !(await deps.owner.validate(captured.generation)) ||
              (rollback && !rollbackSplitStillValid(rollback, captured.paneId)) ||
              (proof && !sameChildIdentity(fresh, proof)) ||
              !(await targetMatches(captured.paneId, paneProof)) ||
              (captured.kind === "resize" && !(await boundaryValid(captured.paneId, captured))) ||
              !(await deps.owner.validate(captured.generation)) ||
              stopping ||
              !deps.owner.isAccepting() ||
              // The async re-validations above take time; last check before
              // dispatch is the evidence TTL itself, so expired proof never
              // reaches mutate.
              (proof && proof.expiresAt <= Date.now())
            )
              return { status: "rejected", reason: "precondition-lost" };
            if ((authority || requireAuth) && !(await authValid(capturedAuth))) {
              settled = true;
              return { status: "rejected", reason: "auth-denied" };
            }
            if (
              !(await deps.owner.validate(captured.generation)) ||
              stopping ||
              !deps.owner.isAccepting() ||
              (rollback && !rollbackSplitStillValid(rollback, captured.paneId)) ||
              (proof && proof.expiresAt <= Date.now())
            )
              return { status: "rejected", reason: "precondition-lost" };
            if (rollback?.beforeDispatch) {
              let allowed = false;
              try {
                allowed = await rollback.beforeDispatch();
              } catch {
                /* An unavailable final observation is a known no-dispatch rejection. */
              }
              if (
                !allowed ||
                stopping ||
                !deps.owner.isAccepting() ||
                !rollbackSplitStillValid(rollback, captured.paneId) ||
                (proof && proof.expiresAt <= Date.now())
              ) {
                settled = true;
                return { status: "rejected", reason: "precondition-lost" };
              }
            }
            if (
              authority &&
              !consumeStartupAuthority(deps.owner, authority, captured, capturedAuth?.profile)
            ) {
              settled = true;
              return { status: "rejected", reason: "startup-consumed" };
            }
            const result = await deps.client.mutate(captured, async (evidence) => {
              if (captured.kind === "split") {
                if (
                  !evidence.pane?.terminal_id ||
                  !evidence.pane.workspace_id ||
                  !evidence.pane.tab_id
                )
                  return false;
                const spawned = await deps.client.getPane(evidence.pane.pane_id);
                return (
                  spawned.status === "found" &&
                  spawned.pane.terminal_id === evidence.pane.terminal_id &&
                  spawned.pane.workspace_id === evidence.pane.workspace_id &&
                  spawned.pane.tab_id === evidence.pane.tab_id
                );
              }
              if (captured.kind === "close")
                return (await deps.client.getPane(captured.paneId)).status === "absent";
              return targetMatches(captured.paneId, paneProof);
            });
            if (
              !(await deps.owner.validate(captured.generation)) ||
              (rollback && !rollbackSplitStillValid(rollback, captured.paneId)) ||
              ((captured.kind !== "close" || result.status !== "applied") &&
                !(await targetMatches(captured.paneId, paneProof))) ||
              (captured.kind === "close" &&
                result.status === "applied" &&
                (await deps.client.getPane(captured.paneId)).status !== "absent") ||
              // A verified close removes the pane, so post-close evidence is gone by
              // definition; classify applied closes from pre-operation proof, owner
              // generation and verified pane absence (B01 result contract, F-002).
              ((captured.kind !== "close" || result.status !== "applied") &&
                proof &&
                !sameChildIdentity(await getProof(captured.paneId), proof)) ||
              (captured.kind === "resize" && !(await boundaryValid(captured.paneId))) ||
              !(await deps.owner.validate(captured.generation))
            )
              return { status: "unknown", reason: "identity-lost" };
            settled = result.status !== "unknown";
            if (captured.kind === "split" && result.status === "applied")
              verifiedSplits.set(result, {
                owner: deps.owner,
                snapshot: JSON.stringify(result),
                ...(requireAuth && capturedAuth ? { authProfile: capturedAuth.profile } : {}),
              });
            return result;
          } catch {
            return { status: "unknown", reason: "operation-failed" };
          } finally {
            if (settled) deps.owner.finishKnown();
            else {
              blocked = true;
              deps.owner.finishUnknown();
            }
          }
        })
        .catch(() => {
          blocked = true;
          deps.owner.finishUnknown();
          return { status: "unknown" as const, reason: "guard-failed" };
        })
        .finally(() => {
          deps.owner.finishRequest();
          requests.delete(request);
        });
      requests.add(request);
      return request;
    },
  };
}
