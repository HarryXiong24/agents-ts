/**
 * A small async queue: producers push values at any time, and a consumer reads
 * them with `for await` (or by calling `next()`), waiting while the queue is empty.
 *
 * It connects values that arrive whenever they like (console input) to an API
 * that pulls from an AsyncIterable (the SDK's `prompt`).
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  /** Values pushed but not yet read. */
  private readonly items: T[] = [];
  /** Readers waiting for the next value, oldest first. */
  private readonly waiting: ((result: IteratorResult<T, undefined>) => void)[] = [];
  private ended = false;

  /** Add one value; a waiting reader receives it immediately. */
  push(item: T): void {
    if (this.ended) {
      throw new Error("Cannot push to an ended queue.");
    }
    const reader = this.waiting.shift();
    if (reader) {
      reader({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  /**
   * No more values will be pushed. Values already queued are still read; after
   * them every reader gets `done`.
   */
  end(): void {
    this.ended = true;
    for (const reader of this.waiting.splice(0)) {
      reader({ value: undefined, done: true });
    }
  }

  /** The next value, or `done` once the queue has ended and is empty. */
  next(): Promise<IteratorResult<T, undefined>> {
    if (this.items.length > 0) {
      return Promise.resolve({ value: this.items.shift()!, done: false });
    }
    if (this.ended) {
      return Promise.resolve({ value: undefined, done: true });
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  /** `for await (const item of queue)` reads until the queue ends. */
  [Symbol.asyncIterator](): AsyncIterator<T, undefined> {
    return {
      next: () => this.next(),
      // A consumer that stops early (break, return or an error) ends the queue.
      return: () => {
        this.end();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}
