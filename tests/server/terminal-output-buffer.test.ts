import { expect, test } from "vitest";
import { TerminalOutputBuffer } from "../../src/server/ssh/terminal-output-buffer.js";

test("reads only chunks newer than the requested sequence", () => {
  const output = new TerminalOutputBuffer(32);
  output.append("first");
  output.append("second");
  output.append("third");
  expect(output.read(2, 32).map(({ data }) => data)).toEqual(["third"]);
});

test("wakes a waiting read when output arrives and when the session closes", async () => {
  const output = new TerminalOutputBuffer(32);
  const waitingForData = output.waitForChange(0, 500);
  output.append("prompt");
  await expect(waitingForData).resolves.toBe(true);

  const waitingForClose = output.waitForChange(1, 500);
  output.close();
  await expect(waitingForClose).resolves.toBe(false);
});

test("keeps a bounded tail and marks the first retained chunk as truncated", () => {
  const output = new TerminalOutputBuffer(8);
  output.append("123456");
  output.append("abcdefgh");
  const chunks = output.read(0, 8);
  expect(chunks.map(({ data }) => data).join("")).toBe("abcdefgh");
  expect(chunks[0]?.truncated).toBe(true);
});

test("indexes efficiently through a long-lived chunk history", () => {
  const output = new TerminalOutputBuffer(128 * 1024);
  for (let index = 0; index < 20_000; index += 1) output.append("x");
  expect(output.read(19_998, 16).map(({ data }) => data).join("")).toBe("xx");
});

test("a read boundary never discards the next chunk or reports false gaps after normal eviction", () => {
  const buffer = new TerminalOutputBuffer(10);
  buffer.append("abcd");
  buffer.append("中文");
  expect(buffer.read(0,6).map(c=>c.data)).toEqual(["abcd"]);
  buffer.append("efg");
  expect(buffer.read(1,10)).toEqual([{sequence:2,data:"中文",truncated:false},{sequence:3,data:"efg",truncated:false}]);
});
