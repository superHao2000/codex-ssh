export type BufferedTerminalChunk = { sequence: number; data: string; truncated: boolean };

type OutputWaiter = {
  afterSequence: number;
  finish(): void;
  timer: ReturnType<typeof setTimeout>;
};

export class TerminalOutputBuffer {
  private readonly chunks: BufferedTerminalChunk[] = [];
  private readonly waiters = new Set<OutputWaiter>();
  private head = 0;
  private bytes = 0;
  private sequence = 0;

  private closed = false;

  constructor(private readonly maxBytes: number) {}

  get latestSequence(): number {
    return this.sequence;
  }

  append(value: string): void {
    if (!value || this.closed) return;
    const input = Buffer.from(value, "utf8");
    let data = value;
    if (input.length > 16384 && this.maxBytes >= 16384) {
      for (let offset = 0; offset < input.length;) {
        let end = Math.min(offset + 16384, input.length);
        while (end < input.length && (input[end]! & 0xc0) === 0x80) end--;
        this.append(input.subarray(offset, end).toString());
        offset = end;
      }
      return;
    }
    while (this.bytes + input.length > this.maxBytes && this.head < this.chunks.length) {
      const removed = this.chunks[this.head++]!;
      this.bytes -= Buffer.byteLength(removed.data, "utf8");
    }
    if (input.length > this.maxBytes) {
      let start = input.length - this.maxBytes;
      while (start < input.length && (input[start]! & 0xc0) === 0x80) start++;
      data = input.subarray(start).toString("utf8");
    }

    this.sequence += 1;
    this.chunks.push({ sequence: this.sequence, data, truncated: input.length > this.maxBytes });
    this.bytes += Buffer.byteLength(data, "utf8");
    this.compact();
    this.wakeWaiters();
  }

  async waitForChange(afterSequence: number, timeoutMs: number): Promise<boolean> {
    if (this.sequence > afterSequence) return true;
    if (this.closed || timeoutMs <= 0) return false;

    return await new Promise<boolean>((resolve) => {
      let waiter: OutputWaiter;
      const finish = (changed: boolean) => {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        resolve(changed);
      };
      waiter = {
        afterSequence,
        finish: () => finish(this.sequence > afterSequence),
        timer: setTimeout(() => finish(false), timeoutMs),
      };
      this.waiters.add(waiter);
      if (this.sequence > afterSequence || this.closed) waiter.finish();
    });
  }

  notifyStateChange(): void {
    for (const waiter of [...this.waiters]) waiter.finish();
  }

  close(): void {
    this.closed = true;
    this.notifyStateChange();
  }

  read(afterSequence: number, maxBytes: number): BufferedTerminalChunk[] {
    let remaining = Math.min(maxBytes, this.maxBytes);
    const result: BufferedTerminalChunk[] = [];
    let low = this.head;
    let high = this.chunks.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (this.chunks[middle]!.sequence <= afterSequence) low = middle + 1;
      else high = middle;
    }

    for (let index = low; index < this.chunks.length && remaining > 0; index += 1) {
      const chunk = this.chunks[index]!;
      const size = Buffer.byteLength(chunk.data);
      if (size > remaining && result.length) break;
      let data = chunk.data;
      if (size > remaining) {
        const bytes = Buffer.from(data);
        while (remaining > 0 && (bytes[remaining]! & 0xc0) === 0x80) remaining--;
        data = bytes.subarray(0, remaining).toString();
      }
      const gap = !result.length && chunk.sequence > afterSequence + 1;
      result.push({ sequence: chunk.sequence, data, truncated: chunk.truncated || gap || size > remaining });
      remaining -= size;
    }
    return result;
  }

  private wakeWaiters(): void {
    for (const waiter of [...this.waiters]) {
      if (this.sequence > waiter.afterSequence) waiter.finish();
    }
  }

  private compact(): void {
    if (this.head >= 32 && this.head * 2 >= this.chunks.length) {
      this.chunks.splice(0, this.head);
      this.head = 0;
    }
  }
}
