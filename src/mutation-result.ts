export type MutationResult<T> =
  | { readonly status: "applied"; readonly value: T }
  | { readonly status: "rejected"; readonly reason: string }
  | { readonly status: "unknown"; readonly reason: string };

/**
 * `not-applied` may only be returned by an adapter that has authoritative
 * no-effect evidence. Exit code, parse errors and exceptions are not evidence.
 * An admission (including `run`) needs separate operation-specific observation.
 */
export async function classifyMutation<T>(
  dispatch: () => Promise<{ readonly kind: "admitted" | "not-applied" }>,
  verify: () => Promise<T | undefined>,
): Promise<MutationResult<T>> {
  try {
    const result = await dispatch();
    if (result.kind === "not-applied") {
      return { status: "rejected", reason: "confirmed-not-applied" };
    }
    if (result.kind !== "admitted") return { status: "unknown", reason: "invalid-response" };
    const value = await verify();
    return value === undefined
      ? { status: "unknown", reason: "unverified" }
      : { status: "applied", value };
  } catch {
    return { status: "unknown", reason: "operation-or-verification-failed" };
  }
}
