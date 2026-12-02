import { createHash } from "node:crypto";
import type { Plugin } from "@opencode/plugin/tui";
import type { ChildCompletion, ChildStatus } from "./passive-existing.js";
import { type PassiveTarget, decodePassiveTargetShape } from "./passive-target.js";

export interface LaunchPulse {
  readonly target: PassiveTarget;
  readonly observedAt: number;
  readonly expiresAt: number;
}

function isJsonSnapshotable(value: unknown, ancestors = new Set<object>()): boolean {
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint"
  )
    return false;
  if (typeof value !== "object" || value === null) return true;
  if (ancestors.has(value)) return false;
  ancestors.add(value);
  const valid = Object.values(value).every((item) => isJsonSnapshotable(item, ancestors));
  ancestors.delete(value);
  return valid;
}

/** Non-secret live-synced JSON only; this storage is never used for exclusion. */
export function createPassiveStorageChannel(
  storage: Pick<Plugin.Context["storage"], "store">,
  launchId: string,
) {
  if (!launchId || launchId.length > 1024) throw new Error("invalid launch ID");
  const key = createHash("sha256").update(launchId).digest("hex");
  function slot(name: string) {
    const [state, update] = storage.store(`child-${key}-${name}`, {
      initial: { value: null as unknown },
    });
    return {
      read(): Promise<unknown> {
        try {
          const value = state.value;
          if (!isJsonSnapshotable(value)) return Promise.resolve(undefined);
          const snapshot = JSON.stringify(value);
          return Promise.resolve(snapshot === undefined ? undefined : JSON.parse(snapshot));
        } catch {
          return Promise.resolve(undefined);
        }
      },
      async write(value: unknown): Promise<void> {
        await update((draft) => {
          draft.value = value;
        });
      },
    };
  }
  const launch = slot("launch");
  const completion = slot("completion");
  const status = slot("status");
  function target(value: unknown): PassiveTarget {
    const parsed = decodePassiveTargetShape(JSON.stringify(value));
    if (parsed?.launchId !== launchId) throw new Error("invalid target");
    return parsed;
  }
  return {
    async writeLaunch(value: LaunchPulse): Promise<void> {
      await launch.write({
        target: target(value.target),
        observedAt: value.observedAt,
        expiresAt: value.expiresAt,
      });
    },
    async readLaunch(): Promise<PassiveTarget | undefined> {
      try {
        const value = await launch.read();
        if (!value || typeof value !== "object" || Array.isArray(value)) return;
        const pulse = value as Record<string, unknown>;
        if (
          Object.keys(pulse)
            .sort((left, right) => left.localeCompare(right))
            .join(",") !== "expiresAt,observedAt,target" ||
          typeof pulse.observedAt !== "number" ||
          !Number.isFinite(pulse.observedAt) ||
          typeof pulse.expiresAt !== "number" ||
          !Number.isFinite(pulse.expiresAt) ||
          pulse.observedAt > Date.now() + 5_000 ||
          pulse.expiresAt <= Date.now() ||
          pulse.expiresAt > Date.now() + 5_000 ||
          pulse.expiresAt <= pulse.observedAt ||
          pulse.expiresAt - pulse.observedAt > 5_000
        )
          return;
        return target(pulse.target);
      } catch {
        return;
      }
    },
    async writeCompletion(value: ChildCompletion): Promise<void> {
      await completion.write({
        version: 1,
        target: target(value.target),
        completedAt: value.completedAt,
      });
    },
    readCompletion: completion.read,
    async writeStatus(value: ChildStatus | undefined): Promise<void> {
      if (!value) return status.write(null);
      await status.write({
        version: 1,
        target: target(value.target),
        routeSessionId: value.routeSessionId,
        observedAt: value.observedAt,
        expiresAt: value.expiresAt,
      });
    },
    readStatus: status.read,
  };
}
