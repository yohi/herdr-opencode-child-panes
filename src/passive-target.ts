import { z } from "zod";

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
        const code = character.charCodeAt(0);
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

export type PassiveTarget = z.infer<typeof targetSchema>;

export function decodePassiveTarget(
  input: string | undefined,
  now = Date.now(),
): PassiveTarget | undefined {
  if (
    typeof input !== "string" ||
    Buffer.byteLength(input, "utf8") > 16_384 ||
    !Number.isFinite(now)
  )
    return;
  try {
    const result = targetSchema.safeParse(JSON.parse(input));
    if (!result.success) return;
    const target = result.data;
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
