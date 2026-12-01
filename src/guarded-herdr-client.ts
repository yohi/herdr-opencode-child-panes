import { createAsyncQueue } from "./async-queue.js";
import { type MutationResult, classifyMutation } from "./mutation-result.js";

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
