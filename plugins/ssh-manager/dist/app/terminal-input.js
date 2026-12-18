const MAX_INPUT_BATCH_BYTES = 16 * 1024;
const MAX_PENDING_INPUT_BYTES = 64 * 1024;
const MAX_IN_FLIGHT_INPUT_BATCHES = 8;
export class TerminalInputQueue {
    send;
    onStatus;
    queued = [];
    outstanding = new Map();
    encoder = new TextEncoder();
    pendingBytes = 0;
    nextSequence = 0;
    inFlight = 0;
    blocked = false;
    closed = false;
    constructor(send, onStatus) {
        this.send = send;
        this.onStatus = onStatus;
    }
    enqueue(data) {
        if (this.closed)
            return;
        const bytes = this.encoder.encode(data).length;
        if (this.pendingBytes + bytes > MAX_PENDING_INPUT_BYTES) {
            this.onStatus("inputQueueFull");
            return;
        }
        this.queued.push(data);
        this.pendingBytes += bytes;
        this.dispatch();
    }
    retry() {
        if (this.closed)
            return;
        this.blocked = false;
        for (const batch of this.outstanding.values()) {
            if (batch.retrying)
                continue;
            batch.retrying = true;
            this.inFlight += 1;
            this.sendBatch(batch);
        }
        this.dispatch();
    }
    close() {
        this.closed = true;
        this.queued.length = 0;
        this.outstanding.clear();
        this.pendingBytes = 0;
    }
    dispatch() {
        while (!this.closed && !this.blocked && this.inFlight < MAX_IN_FLIGHT_INPUT_BATCHES && this.queued.length > 0) {
            const batch = takeInputBatch(this.queued, this.encoder);
            const tracked = {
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
    sendBatch(batch) {
        void this.send(batch.sequence, batch.data).then(() => {
            if (this.closed)
                return;
            this.inFlight -= 1;
            this.outstanding.delete(batch.sequence);
            this.pendingBytes -= batch.bytes;
            if (![...this.outstanding.values()].some(({ retrying }) => !retrying)) {
                this.onStatus(null);
            }
            this.dispatch();
        }, () => {
            if (this.closed)
                return;
            this.inFlight -= 1;
            batch.retrying = false;
            this.blocked = true;
            this.onStatus("inputSendFailed");
        });
    }
}
export function takeInputBatch(queue, encoder) {
    const parts = [];
    let bytes = 0;
    while (queue.length > 0) {
        const next = queue[0];
        const nextBytes = encoder.encode(next).length;
        if (bytes + nextBytes <= MAX_INPUT_BATCH_BYTES) {
            parts.push(queue.shift());
            bytes += nextBytes;
            continue;
        }
        let prefixLength = 0;
        let prefixBytes = 0;
        for (const character of next) {
            const characterBytes = encoder.encode(character).length;
            if (bytes + prefixBytes + characterBytes > MAX_INPUT_BATCH_BYTES)
                break;
            prefixLength += character.length;
            prefixBytes += characterBytes;
        }
        if (prefixLength === 0)
            break;
        parts.push(next.slice(0, prefixLength));
        queue[0] = next.slice(prefixLength);
        bytes += prefixBytes;
        break;
    }
    return { data: parts.join(""), bytes };
}
