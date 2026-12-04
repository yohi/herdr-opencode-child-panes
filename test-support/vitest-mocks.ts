import { fixturePolicy } from "./auth-fixture.js";

type ImportOriginal = <T = unknown>() => Promise<T>;

export async function createFixtureAuthCatalogMock(original: ImportOriginal) {
  const actual = await original<typeof import("../src/auth-catalog.js")>();
  return {
    ...actual,
    lookupAuthPolicy: (id: unknown) => fixturePolicy(id) ?? actual.lookupAuthPolicy(id),
  };
}

export async function createHomeDirectoryOsMock(
  original: ImportOriginal,
  fixture: { readonly home: string },
) {
  const actual = await original<typeof import("node:os")>();
  return {
    ...actual,
    userInfo: () => ({ ...actual.userInfo(), homedir: fixture.home }),
  };
}
