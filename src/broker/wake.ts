/**
 * The wake decision: three gates, ANDed, each denying by default.
 *
 * Injecting and receiving used to be the same event. A peer with no permission could
 * interrupt any session, and `deliverAs: "steer"` is the most intrusive mode there
 * is: it lands mid-work. This module answers one question -- may this message
 * interrupt? -- and it answers it for three different owners, because each is
 * protecting something the others cannot see:
 *
 * | gate        | owner                 | protects                              |
 * |-------------|-----------------------|---------------------------------------|
 * | origin      | the sender, about it  | its own agent waking others unasked   |
 * | destination | the receiver, by level| a peer with `read` interrupting us    |
 * | session     | the receiver, by session | a session not accepting being cut  |
 *
 * The first denial decides, and it is named. Naming it is not decoration: the three
 * denials have three different remedies, owned by three different people, and a
 * message that says only "wake: false" sends the operator to the wrong one.
 *
 * `origin` is a claim, not a proof. The receiver cannot verify the sender's policy,
 * so a compromised peer setting `wake_requested` true only reaches the two gates the
 * receiver owns.
 *
 * A message that is not injected is not lost: it is recorded and shown. `wake`
 * answers "may it interrupt", never "did it arrive" -- those are two facts and the
 * sender needs both.
 */

/** Who denied, in the operator's terms rather than ours. */
export type Gate = "origin" | "destination" | "session";

/** The receiver's view of the peer, from the registry. */
export type PeerLevel = "read" | "write" | "admin";

/** The decision, with the gate that produced it. */
export type WakeDecision =
  /** All three gates passed. The message may interrupt. */
  | { wake: true }
  /** A gate denied. `gate` says which, and `because` says why in one line. */
  | { wake: false; gate: Gate; because: string };

/** What the decision needs to know. Everything here is the receiver's knowledge. */
export interface WakeInput {
  /** What the sender claims about its own policy. A claim, never a proof. */
  wakeRequested: boolean;
  /** The peer's level, from this node's registry. */
  peerLevel: PeerLevel;
  /** Whether this session accepts being interrupted mid-work. */
  sessionAcceptsInterrupt: boolean;
  /**
   * Whether the target session is idle right now.
   *
   * A peer's level protects against being cut into: `read` must not interrupt a turn
   * that is running. It says nothing about waking a session that is doing nothing --
   * there is no turn to interrupt, and the message simply starts one. Requiring `write`
   * to wake an idle session is what made every unlisted peer unable to deliver, since
   * an unlisted peer is `read` by default.
   */
  sessionIsIdle: boolean;
}

/**
 * Is this peer's level enough to interrupt us?
 *
 * `read` means it can see what we say and nothing more. Interrupting is a write on
 * our attention, so `write` is the floor. `admin` is not a separate question.
 */
function levelMayInterrupt(level: PeerLevel): boolean {
  return level === "write" || level === "admin";
}

/**
 * Decide whether a message may interrupt, and name the gate that decided.
 *
 * Order matters and is the contract's: `origin` first, because a sender that did not
 * ask cannot be granted anything by the receiver, and reporting a receiver gate for
 * a message nobody requested would blame the wrong side.
 */
export function decideWake(input: WakeInput): WakeDecision {
  if (!input.wakeRequested) {
    return {
      wake: false,
      gate: "origin",
      because:
        "the sending agent did not request an interrupt; its own policy keeps it from waking others",
    };
  }

  // Only a running turn can be interrupted, so the level gate applies only then.
  if (!input.sessionIsIdle && !levelMayInterrupt(input.peerLevel)) {
    return {
      wake: false,
      gate: "destination",
      because: `this peer is registered as "${input.peerLevel}", and interrupting needs "write" or above`,
    };
  }

  if (!input.sessionAcceptsInterrupt) {
    return {
      wake: false,
      gate: "session",
      because: "this session does not accept being interrupted mid-work",
    };
  }

  return { wake: true };
}

/**
 * What to do with a message the gates refused.
 *
 * It is still delivered to the session as a record -- sender, session, timestamp and
 * id travel with it -- and it does not interrupt. "Not injected" is not "lost".
 */
export interface RefusedDelivery {
  /** Always false when a gate denied: the message is recorded, not injected. */
  interrupt: false;
  /** The gate and its reason, carried with the record so the reader knows why. */
  decision: Extract<WakeDecision, { wake: false }>;
}

export function refuseDelivery(decision: Extract<WakeDecision, { wake: false }>): RefusedDelivery {
  return { interrupt: false, decision };
}
