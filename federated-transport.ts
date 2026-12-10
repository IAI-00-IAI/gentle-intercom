/**
 * Talking to a session that is not on this disk.
 *
 * The broker delivers to a socket in its `sessions` map; a federated session is not in
 * that map, so it needs a different transport to the same name. The companion already
 * has one: `POST /api/federation/peers/{fingerprint}/sessions/{id}/prompt` asks this
 * machine's own daemon, which signs with its private key and asks the peer. No key
 * leaves the daemon and nothing new is needed on the wire.
 *
 * The hard part is not the call, it is the refusal. The companion answers
 * `404 {"error": "no such session"}` for four different situations -- no level, not
 * shared, not readable, and no such session -- deliberately, because telling an
 * unauthorised caller whether a session exists is an oracle. That means the status code
 * cannot be read as a diagnosis: it says "not for you" and refuses to say why.
 *
 * So the diagnosis is computed here, from the peer's own published list, before the
 * call is made. "You have no level for it" and "that session does not exist" are
 * different problems with different fixes, and collapsing them sends the operator to
 * the wrong one -- which is the same failure the 404 was hiding, seen from this side.
 */

/** What the peer says about one of its sessions. `id` drives; `alias` is display only. */
export interface FederatedSession {
  /** The identifier routes take. Never the alias. */
  id: string;
  /** Null when the peer has not named it. Never accepted as an address. */
  alias?: string | null;
  level: FederatedLevel;
}

export type FederatedLevel = "read" | "write" | "admin";

/** Why a federated send could not happen, each with a different remedy. */
export type FederatedRefusalKind =
  /** The peer does not list it: not shared with us, or no such session. */
  | "not-listed"
  /** The peer lists it, and our level there does not allow writing. */
  | "read-only"
  /** We could not ask the peer at all. */
  | "unreachable"
  /** The peer listed it and then refused the call: the list is stale. */
  | "listed-but-refused";

export interface FederatedRefusal {
  kind: FederatedRefusalKind;
  /** One line a person can act on. */
  because: string;
}

export type FederatedDecision =
  | { allowed: true; level: FederatedLevel }
  | { allowed: false; refusal: FederatedRefusal };

/**
 * Decide from the peer's published list, before any call.
 *
 * Listing first is what makes the diagnosis possible: the companion's 404 cannot tell
 * "not for you" from "not there", but the list can, and it is answered by a route the
 * caller is already allowed to read.
 *
 * A `read` level is refused here rather than sent and rejected, so a refusal costs no
 * round trip and cannot be mistaken for the peer being down.
 */
export function decideFederatedSend(
  sessions: readonly FederatedSession[],
  sessionId: string,
): FederatedDecision {
  const listed = sessions.find((session) => session.id === sessionId);

  if (!listed) {
    return {
      allowed: false,
      refusal: {
        kind: "not-listed",
        because:
          `the peer does not list "${sessionId}": it is not shared with us, or no session has that id`,
      },
    };
  }

  if (listed.level === "read") {
    return {
      allowed: false,
      refusal: {
        kind: "read-only",
        because: `the peer shares "${sessionId}" with us at level "read", and writing needs "write" or above`,
      },
    };
  }

  return { allowed: true, level: listed.level };
}

/**
 * A refusal for a call that fails after the peer listed the session.
 *
 * This is the race: the list said yes and the call said no. It is named as its own
 * kind rather than folded into `not-listed`, because the fix is different -- the peer
 * changed under us, and retrying after a fresh list is a real action.
 */
export function refusedAfterListing(sessionId: string): FederatedRefusal {
  return {
    kind: "listed-but-refused",
    because:
      `the peer listed "${sessionId}" and then refused the call; its sharing changed between the two reads`,
  };
}

/** A refusal for a peer we could not reach at all. Never a statement about the session. */
export function unreachable(because: string): FederatedRefusal {
  return {
    kind: "unreachable",
    because: `could not reach the peer, so nothing was learned about "${because}"`,
  };
}
