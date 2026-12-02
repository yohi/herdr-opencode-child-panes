/**
 * The only tolerated difference between how OpenCode advertises its server
 * (`http://127.0.0.1:49374`) and the `URL.href` form used for identity checks is the
 * trailing slash of a bare origin. Hosts, ports, schemes and paths are never merged,
 * and the server's pid and version remain independent identity checks.
 */
export function canonicalServerUrl(value: string | undefined): string | undefined {
  if (typeof value !== "string" || value === "") return;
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
    return url.href;
  } catch {
    return;
  }
}
