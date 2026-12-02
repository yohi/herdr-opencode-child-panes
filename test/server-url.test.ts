import { describe, expect, it } from "vitest";
import { canonicalServerUrl } from "../src/server-url.js";

describe("canonical server URL", () => {
  it("adds the trailing slash a bare origin lacks and leaves a canonical one alone", () => {
    expect(canonicalServerUrl("http://127.0.0.1:49374")).toBe("http://127.0.0.1:49374/");
    expect(canonicalServerUrl("http://127.0.0.1:49374/")).toBe("http://127.0.0.1:49374/");
  });
  it("does not equate different servers", () => {
    expect(canonicalServerUrl("http://127.0.0.1:1")).not.toBe(
      canonicalServerUrl("http://127.0.0.1:2"),
    );
    expect(canonicalServerUrl("http://localhost:1")).not.toBe(
      canonicalServerUrl("http://127.0.0.1:1"),
    );
    expect(canonicalServerUrl("https://127.0.0.1:1")).not.toBe(
      canonicalServerUrl("http://127.0.0.1:1"),
    );
  });
  it.each([
    ["credentials", "http://u:p@127.0.0.1:1"],
    ["a path", "http://127.0.0.1:1/api"],
    ["a query", "http://127.0.0.1:1/?x=1"],
    ["a fragment", "http://127.0.0.1:1/#x"],
    ["another scheme", "file:///tmp/x"],
    ["garbage", "not a url"],
    ["empty", ""],
    ["undefined", undefined],
  ])("rejects %s", (_name, value) => {
    expect(canonicalServerUrl(value)).toBeUndefined();
  });
});
