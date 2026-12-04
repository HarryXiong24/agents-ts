import { describe, expect, it } from "vitest";

import { AsyncQueue } from "../utils/async-queue.js";

describe("AsyncQueue", () => {
  it("gives queued values in order", async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    queue.push(2);
    expect(await queue.next()).toEqual({ value: 1, done: false });
    expect(await queue.next()).toEqual({ value: 2, done: false });
  });

  it("wakes a reader that is waiting on an empty queue", async () => {
    const queue = new AsyncQueue<string>();
    const pending = queue.next();
    queue.push("hello");
    expect(await pending).toEqual({ value: "hello", done: false });
  });

  it("delivers queued values before done, then refuses pushes", async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    queue.end();
    expect(await queue.next()).toEqual({ value: 1, done: false });
    expect((await queue.next()).done).toBe(true);
    expect(() => queue.push(2)).toThrow();
  });

  it("ends readers that are waiting when the queue ends", async () => {
    const queue = new AsyncQueue<number>();
    const pending = queue.next();
    queue.end();
    expect((await pending).done).toBe(true);
  });

  it("works with for await, which stops when the queue ends", async () => {
    const queue = new AsyncQueue<number>();
    const seen: number[] = [];
    const reading = (async () => {
      for await (const value of queue) {
        seen.push(value);
      }
    })();
    queue.push(1);
    queue.push(2);
    queue.end();
    await reading;
    expect(seen).toEqual([1, 2]);
  });

  it("ends the queue when a for await loop stops early", async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    for await (const value of queue) {
      expect(value).toBe(1);
      break;
    }
    expect(() => queue.push(2)).toThrow();
  });
});
