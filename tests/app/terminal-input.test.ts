import { expect, test, vi } from "vitest";
import { TerminalInputQueue, takeInputBatch } from "../../src/app/terminal-input.js";

const encoder = new TextEncoder();

test("combines queued input in order into one bounded request", () => {
  const queue = ["docker ", "ps", "\r"];
  expect(takeInputBatch(queue, encoder)).toEqual({ data: "docker ps\r", bytes: 10 });
  expect(queue).toEqual([]);
});

test("splits large pasted input without breaking UTF-8 characters", () => {
  const queue = ["界".repeat(6_000)];
  const first = takeInputBatch(queue, encoder);
  const second = takeInputBatch(queue, encoder);
  expect(first.bytes).toBeLessThanOrEqual(16 * 1024);
  expect(first.data + second.data).toBe("界".repeat(6_000));
  expect(queue).toEqual([]);
});

test("pipelines bounded input requests and preserves their sequence", async () => {
  const sent: Array<{ sequence: number; data: string; resolve: () => void }> = [];
  const sender = new TerminalInputQueue((sequence, data) => new Promise<void>((resolve) => sent.push({ sequence, data, resolve })), vi.fn());
  sender.enqueue("a");
  sender.enqueue("b");
  sender.enqueue("c");
  expect(sent.map(({ sequence, data }) => [sequence, data])).toEqual([[0, "a"], [1, "b"], [2, "c"]]);
  sent[2]!.resolve();
  sent[0]!.resolve();
  sent[1]!.resolve();
  await vi.waitFor(() => expect(sent).toHaveLength(3));
  sender.close();
});

test("retries a failed sequence without duplicating already accepted input", async () => {
  const calls: Array<{ sequence: number; data: string; resolve?: () => void; reject?: () => void }> = [];
  const onStatus = vi.fn();
  const sender = new TerminalInputQueue((sequence, data) => new Promise<void>((resolve, reject) => calls.push({ sequence, data, resolve, reject })), onStatus);
  sender.enqueue("first");
  sender.enqueue("second");
  calls[0]!.reject!();
  calls[1]!.resolve!();
  await vi.waitFor(() => expect(onStatus).toHaveBeenCalledWith("inputSendFailed"));
  sender.retry();
  expect(calls.slice(2).map(({ sequence, data }) => [sequence, data])).toEqual([[0, "first"]]);
  calls[2]!.resolve!();
  await vi.waitFor(() => expect(onStatus).toHaveBeenLastCalledWith(null));
  sender.close();
});
