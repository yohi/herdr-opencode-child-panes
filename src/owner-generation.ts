import { randomUUID } from "node:crypto";

/** A revocation token only; it does not establish ownership by itself. */
export function createOwnerGeneration(): {
  readonly id: string;
  isCurrent(id: string): boolean;
  revoke(): void;
} {
  const id = randomUUID();
  let revoked = false;
  return {
    id,
    isCurrent: (candidate) => !revoked && candidate === id,
    revoke: () => {
      revoked = true;
    },
  };
}
