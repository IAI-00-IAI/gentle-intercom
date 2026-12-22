/**
 * The waits a federated `ask` leaves behind.
 *
 * A federated ask does not block: the tool returns at once and the answer arrives later as its
 * own message, carrying the correlation id it answers. That is the whole point of D4 -- a
 * question that waits on a network turns a hiccup into a stuck agent.
 *
 * What a non-blocking wait still needs is a way to end. Three outcomes, and they are three
 * because "the peer said no", "the peer did not answer" and "the question was lost" are
 * different facts with different fixes:
 *
 *   answered      an answer arrived carrying this id
 *   refused       the peer said it could not answer, with a cause
 *   timed-out     the deadline passed; reachable says whether the peer still answered a probe
 *
 * The deadline is not optional. Measured 2026-12-13: an ask in flight does not survive a restart
 * of either side -- the extension's pending map and the broker's ask edges are both memory -- so
 * without a deadline the sender waits forever after the peer reboots, and cannot tell that from
 * a slow answer.
 *
 * Timers are injected so this can be tested without waiting and without a clock that drifts.
 */

export type FederatedAskOutcome = "answered" | "refused" | "timed-out";

export interface FederatedAskTimers {
  schedule: (fn: () => void, ms: number) => unknown;
  cancel: (handle: unknown) => void;
}

export interface FederatedAsk {
  /** The id the sender generated. It is the one the answer must come back with. */
  id: string;
  /** Who was asked, as the address the sender used. For the message and nothing else. */
  to: string;
  sentAt: number;
}

export interface FederatedAsksOptions {
  timers: FederatedAskTimers;
  deadlineMs: number;
  now?: () => number;
  /** Called once per ask, with its one outcome. Never called twice for the same id. */
  onSettle: (ask: FederatedAsk, outcome: FederatedAskOutcome) => void;
  /**
   * Whether the peer still answers a probe. Used only for the timed-out outcome: from here a
   * reboot and a network drop look identical, and a timeout that claims one of them is guessing.
   */
  peerStillReachable: (to: string) => boolean;
}

export class FederatedAsks {
  private readonly pending = new Map<string, { ask: FederatedAsk; handle: unknown }>();

  constructor(private readonly options: FederatedAsksOptions) {}

  /**
   * Register the wait, then send. Registration comes first on purpose: a fast answer that
   * arrives before the wait exists is an answer to nothing.
   */
  register(ask: FederatedAsk): void {
    const handle = this.options.timers.schedule(() => {
      const entry = this.pending.get(ask.id);
      if (!entry) return;
      this.pending.delete(ask.id);
      // Reachability decides which of two sentences the outcome gets, not the outcome itself.
      this.options.onSettle(entry.ask, "timed-out");
    }, this.options.deadlineMs);
    this.pending.set(ask.id, { ask, handle });
  }

  /** True when this id names a wait here, which is what makes an answer an answer. */
  private has(id: string): boolean {
    return this.pending.has(id);
  }

  /** An answer arrived with this id. */
  answered(id: string): boolean {
    return this.settle(id, "answered");
  }

  /** The peer said it could not answer. */
  refused(id: string): boolean {
    return this.settle(id, "refused");
  }

  /** Whether this id is a wait this side is holding, without settling it. */
  isWaiting(id: string): boolean {
    return this.has(id);
  }

  /** Was the peer reachable when the deadline passed? Null for every other outcome. */
  reachableAtTimeout(to: string): boolean {
    return this.options.peerStillReachable(to);
  }

  /** For a test and for shutdown: what is still waiting. */
  list(): FederatedAsk[] {
    return [...this.pending.values()].map((entry) => entry.ask);
  }

  /** Fail every wait at shutdown: they do not survive it, and pretending is worse. */
  settleAll(outcome: FederatedAskOutcome): void {
    for (const id of [...this.pending.keys()]) this.settle(id, outcome);
  }

  private settle(id: string, outcome: FederatedAskOutcome): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    this.options.timers.cancel(entry.handle);
    this.options.onSettle(entry.ask, outcome);
    return true;
  }
}
