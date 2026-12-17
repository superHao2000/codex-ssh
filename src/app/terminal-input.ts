const MAX_INPUT_BATCH_BYTES = 16 * 1024;
const MAX_PENDING_INPUT_BYTES = 64 * 1024;
const MAX_IN_FLIGHT_INPUT_BATCHES = 8;

type InputStatus = "inputSendFailed" | "inputQueueFull" | null;
type InputBatch = { sequence: number; data: string; bytes: number; retrying: boolean };

export class TerminalInputQueue {
  private readonly queued: string[] = [];
  private readonly outstanding = new Map<number, InputBatch>();
  private readonly encoder = new TextEncoder();
  private pendingBytes = 0;
  private nextSequence = 0;
  private inFlight = 0;
  private blocked = false;
  private closed = false;

  constructor(
    private readonly send: (sequence: number, data: string) => Promise<void>,
    private readonly onStatus: (status: InputStatus) => void,
  ) {}

  enqueue(data: string): void {
    if (this.closed) return;
    const bytes = this.encoder.encode(data).length;
    if (this.pendingBytes + bytes > MAX_PENDING_INPUT_BYTES) {
      this.onStatus("inputQueueFull");
      return;
    }
    this.queued.push(data);
    this.pendingBytes += bytes;
    this.dispatch();
  }

  retry(): void {
    if (this.closed) return;
    this.blocked = false;
    for (const batch of this.outstanding.values()) {
      if (batch.retrying) continue;
      batch.retrying = true;
      this.inFlight += 1;
      this.sendBatch(batch);
    }
    this.dispatch();
  }

  close(): void {
    this.closed = true;
    this.queued.length = 0;
    this.outstanding.clear();
    this.pendingBytes = 0;
  }

  private dispatch(): void {
    while (!this.closed && !this.blocked && this.inFlight < MAX_IN_FLIGHT_INPUT_BATCHES && this.queued.length > 0) {
      const batch = takeInputBatch(this.queued, this.encoder);
      const tracked: InputBatch = {
        sequence: this.nextSequence++,
        data: batch.data,
        bytes: batch.bytes,
        retrying: true,
      };
      this.outstanding.set(tracked.sequence, tracked);
      this.inFlight += 1;
      this.sendBatch(tracked);
    }
  }

  private sendBatch(batch: InputBatch): void {
    void this.send(batch.sequence, batch.data).then(() => {
      if (this.closed) return;
      this.inFlight -= 1;
      this.outstanding.delete(batch.sequence);
      this.pendingBytes -= batch.bytes;
      if (![...this.outstanding.values()].some(({ retrying }) => !retrying)) {
        this.onStatus(null);
      }
      this.dispatch();
    }, () => {
      if (this.closed) return;
      this.inFlight -= 1;
      batch.retrying = false;
      this.blocked = true;
      this.onStatus("inputSendFailed");
    });
  }
}

export function takeInputBatch(queue: string[], encoder: TextEncoder): { data: string; bytes: number } {
  const parts: string[] = [];
  let bytes = 0;

  while (queue.length > 0) {
    const next = queue[0]!;
    const nextBytes = encoder.encode(next).length;
    if (bytes + nextBytes <= MAX_INPUT_BATCH_BYTES) {
      parts.push(queue.shift()!);
      bytes += nextBytes;
      continue;
    }

    let prefixLength = 0;
    let prefixBytes = 0;
    for (const character of next) {
      const characterBytes = encoder.encode(character).length;
      if (bytes + prefixBytes + characterBytes > MAX_INPUT_BATCH_BYTES) break;
      prefixLength += character.length;
      prefixBytes += characterBytes;
    }
    if (prefixLength === 0) break;

    parts.push(next.slice(0, prefixLength));
    queue[0] = next.slice(prefixLength);
    bytes += prefixBytes;
    break;
  }

  return { data: parts.join(""), bytes };
}
