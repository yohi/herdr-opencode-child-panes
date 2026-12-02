import { describe, expect, it } from "vitest";
import { parseHerdrStatus, readHerdrStatus } from "../src/herdr-status.js";

const output = `status: running
version: 0.9.4
endpoint_compatible: yes
private_protocol: 22
private_protocol_compatible: yes
socket: /tmp/herdr.sock
`;

describe("Herdr status observation", () => {
  it("reads the version and private protocol", () => {
    expect(parseHerdrStatus(output)).toEqual({ version: "0.9.4", protocol: 22 });
  });
  it("treats incomplete or unexpected output as unknown", () => {
    expect(parseHerdrStatus("version: 0.9.4\n")).toBeUndefined();
    expect(parseHerdrStatus("private_protocol: 22\n")).toBeUndefined();
    expect(parseHerdrStatus("<html>")).toBeUndefined();
  });
  it("treats a failing command as unknown", async () => {
    expect(
      await readHerdrStatus(async () => {
        throw new Error("herdr not found");
      }),
    ).toBeUndefined();
  });
});
