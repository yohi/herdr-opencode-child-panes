import { describe, expect, it, vi } from "vitest";
import { fixturePolicy } from "../test-support/auth-fixture.js";
import * as vitestMocks from "../test-support/vitest-mocks.js";

type ImportOriginal = <T = unknown>() => Promise<T>;
type FactoryApi = {
  readonly createFixtureAuthCatalogMock?: (
    original: ImportOriginal,
  ) => Promise<typeof import("../src/auth-catalog.js")>;
  readonly createHomeDirectoryOsMock?: (
    original: ImportOriginal,
    fixture: { readonly home: string },
  ) => Promise<typeof import("node:os")>;
};

const factories = vitestMocks as unknown as FactoryApi;

describe("shared Vitest mock factories", () => {
  it("overlays fixture auth policies and preserves the original lookup", async () => {
    const createMock = factories.createFixtureAuthCatalogMock;
    expect(createMock).toBeTypeOf("function");
    if (!createMock) return;

    const originalPolicy = fixturePolicy("fixture-other");
    if (!originalPolicy) throw new Error("fixture policy unavailable");
    const actual = {
      lookupAuthPolicy: (id: unknown) => (id === "existing" ? originalPolicy : undefined),
    } as unknown as typeof import("../src/auth-catalog.js");
    const mock = await createMock(async <T>() => actual as T);

    expect(mock.lookupAuthPolicy("fixture-approved")).toEqual(fixturePolicy("fixture-approved"));
    expect(mock.lookupAuthPolicy("existing")).toBe(originalPolicy);
  });

  it("overrides only the home directory in the node:os mock", async () => {
    const createMock = factories.createHomeDirectoryOsMock;
    expect(createMock).toBeTypeOf("function");
    if (!createMock) return;

    const userInfo = vi.fn(
      () =>
        ({ homedir: "/original-home", username: "original-user" }) as unknown as NodeJS.UserInfo,
    );
    const platform = vi.fn(() => "linux");
    const actual = { userInfo, platform } as unknown as typeof import("node:os");
    const mock = await createMock(async <T>() => actual as T, { home: "/fixture-home" });

    expect(mock.userInfo()).toMatchObject({
      homedir: "/fixture-home",
      username: "original-user",
    });
    expect(mock.platform).toBe(platform);
  });
});
