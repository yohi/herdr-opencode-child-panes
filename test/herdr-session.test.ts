import { describe, expect, it } from "vitest";
import { herdrSessionIdentity } from "../src/herdr-session.js";

describe("Herdr session identity", () => {
  it("normalizes only an absent session to the default", () => {
    const env = {};
    expect(herdrSessionIdentity(env)).toBe("default");
    expect(env).toEqual({});
    expect(herdrSessionIdentity({ HERDR_SESSION: "default" })).toBe("default");
    expect(herdrSessionIdentity({ HERDR_SESSION: "work" })).toBe("work");
  });

  it.each(["", " ", " work", "work "])("rejects malformed identity %j", (value) => {
    expect(herdrSessionIdentity({ HERDR_SESSION: value })).toBeUndefined();
  });
});
