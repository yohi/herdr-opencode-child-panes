/** Herdr 0.9.4 omits HERDR_SESSION for its default session.
 * Normalize identity internally, never synthesize or mutate the environment.
 * An explicitly empty or whitespace-padded value remains invalid.
 */
export function herdrSessionIdentity(env: Readonly<NodeJS.ProcessEnv>): string | undefined {
  const value = env.HERDR_SESSION;
  if (value === undefined) return "default";
  return value !== "" && value.trim() === value ? value : undefined;
}
