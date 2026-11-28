import { EventEmitter } from "node:events";
import { Redis } from "ioredis";

export type BusEvent =
  | { type: "loop"; data: unknown; strategyId: string }
  | { type: "alert"; data: unknown; strategyId: string | null }
  | { type: "snapshot"; data: unknown; strategyId: string };

export interface Bus {
  publish(e: BusEvent): void;
  subscribe(fn: (e: BusEvent) => void): () => void;
  close(): Promise<void>;
}

const CHANNEL = "hyperhedge:events";

/** Single process: workers and HTTP handlers share an emitter. */
export class LocalBus implements Bus {
  private readonly emitter = new EventEmitter().setMaxListeners(0);

  publish(e: BusEvent): void {
    this.emitter.emit("e", e);
  }

  subscribe(fn: (e: BusEvent) => void): () => void {
    this.emitter.on("e", fn);
    return () => this.emitter.off("e", fn);
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

/** Several HTTP processes and one worker process: fan out through Redis pub/sub. */
export class RedisBus implements Bus {
  private readonly local = new LocalBus();
  private readonly pub: Redis;
  private readonly sub: Redis;

  constructor(url: string) {
    this.pub = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 2 });
    this.sub = new Redis(url, { lazyConnect: false });
    this.sub.subscribe(CHANNEL).catch((err: Error) => console.error("[bus] subscribe failed", err.message));
    this.sub.on("message", (_channel: string, raw: string) => {
      try {
        this.local.publish(JSON.parse(raw) as BusEvent);
      } catch {
        // Ignore malformed messages from other publishers.
      }
    });
  }

  publish(e: BusEvent): void {
    this.pub.publish(CHANNEL, JSON.stringify(e)).catch((err: Error) => console.error("[bus]", err.message));
  }

  subscribe(fn: (e: BusEvent) => void): () => void {
    return this.local.subscribe(fn);
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
    await this.local.close();
  }
}

export function createBus(redisUrl: string | null): Bus {
  return redisUrl ? new RedisBus(redisUrl) : new LocalBus();
}
