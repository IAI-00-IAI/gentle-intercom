/**
 * The pending federated questions, as a count the console can trust.
 *
 * The daemon publishes the FACT -- a message arrived with ask=<id> from <peer> -- because it sees
 * the arrival and nothing else. It cannot publish the count: it never learns that a question was
 * answered, and a reply that leaves through this extension never passes it. A counter there would
 * stay lit for ever, which is the case it exists to avoid.
 *
 * So the count is ours, because this is where a question stops waiting.
 *
 * Three rules, each with its reason:
 *
 *   the key is (fingerprint, ask)   two peers may send the same ask id, and Map.set replaces one
 *                                   with the other without a word. The label is presentation: the
 *                                   owner can rename a peer and the name arrives from its
 *                                   invitation document, so an identity key cannot depend on it.
 *   no TTL                          a short deadline says "nothing pending" while a question
 *                                   waits; a long one says "pending" about something answered
 *                                   hours ago. A number that can only be wrong in one of two
 *                                   directions is an opinion with a format.
 *   the answer may come from any session   so the session is what carries the question, not what
 *                                   identifies it.
 */

import type { IntercomContext } from "./reply-tracker.ts";

export interface FederatedPendingAsk {
  /** The signing fingerprint of the peer: the identity, never the label. */
  peer: string;
  /** The id the sender minted. The raw one, so a reply can echo it. */
  ask: string;
  /** The local session the question was delivered to. For display, never for identity. */
  session: string;
}

/** A federated pending ask, or null when the context is not one. */
export function federatedPendingOf(context: IntercomContext): FederatedPendingAsk | null {
  // The composite key is only set for federated entrants; a local ask keeps its own id.
  const key = context.pendingKey ?? context.message.id;
  const separator = key.indexOf(":");
  if (separator <= 0) return null;
  const peer = key.slice(0, separator);
  // Shape, not presence: a local ask whose id happens to contain a colon is not a federated one.
  // The peer half is a fingerprint prefix, and measured 2026-12-15 that is the only reliable
  // marker -- the earlier check ("pendingKey was set") was never true on the real path, because
  // the federated entry's message id already IS the composite key.
  if (!/^[0-9a-f]{8,64}$/i.test(peer)) return null;
  const ask = context.correlationId ?? key.slice(separator + 1);
  if (peer.length === 0 || ask.length === 0) return null;
  return { peer, ask, session: context.from.id };
}

/**
 * The whole list, sorted so two runs of the same state produce the same bytes: a console that
 * redraws on every publish should not see churn that is not a change.
 */
export function buildFederatedPending(pending: readonly IntercomContext[]): FederatedPendingAsk[] {
  return pending
    .map(federatedPendingOf)
    .filter((entry): entry is FederatedPendingAsk => entry !== null)
    .sort((a, b) => `${a.peer}:${a.ask}`.localeCompare(`${b.peer}:${b.ask}`));
}
