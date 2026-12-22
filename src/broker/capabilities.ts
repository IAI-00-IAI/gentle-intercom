/**
 * Capability negotiation between two intercom nodes.
 *
 * Version equality kept vintages apart and, by the same rule, refused every peer
 * that had not upgraded. That is the opposite of what a protocol change needs: a
 * node that predates a capability has to be able to talk to one that has it, and
 * the pair has to agree on what it may do.
 *
 * So a node announces what it can do, and the pair uses what both can. An absent
 * list means "version 1, no capabilities" — never "unknown, try anyway". That is
 * what a node that predates this change sends, and it is the common case.
 *
 * The protocol version stays 1. This adds a field; it does not change the shape of
 * anything that exists. Raising it would refuse every peer that has not upgraded,
 * which is exactly the failure this module exists to remove.
 */

export const INTERCOM_PROTOCOL_NAME = "pi-intercom";
export const INTERCOM_PROTOCOL_VERSION = 1;

/** A capability both sides must announce before either may rely on it. */
export type Capability = "wake" | "attachments";

/** What a node says about itself in `health_ok` and in the message envelope. */
export interface Capabilities {
  /** Present and non-empty means the node speaks capabilities. */
  declared?: readonly string[];
}

/** Why a capability is unavailable, in words a person can act on. */
export type WakeRefusal =
  /** The peer sends no list at all: it predates capabilities. */
  | "the peer announces no capabilities; it predates them"
  /** The peer speaks capabilities and does not include this one. */
  | "the peer announces capabilities, and wake is not among them"
  /** We do not announce it ourselves. */
  | "this node does not announce wake";

/** The outcome of negotiating one capability. */
export interface Negotiated {
  available: boolean;
  /** Present when `available` is false, naming whose silence it was. */
  reason?: WakeRefusal;
}

/**
 * Read a capability list from an untrusted field.
 *
 * Returns `undefined` when the field is absent or unusable, which callers must read
 * as "predates capabilities" (S2) and not as "unknown". A list of non-strings is
 * unusable rather than empty: a node that sends `[1,2]` is not announcing silence,
 * it is sending something we cannot read, and both deserve no capability.
 */
export function readCapabilities(raw: unknown): readonly Capability[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const strings = raw.filter((entry): entry is string => typeof entry === "string");
  if (strings.length !== raw.length) return undefined;
  return strings.filter((entry): entry is Capability => entry === "wake" || entry === "attachments");
}

/**
 * Negotiate one capability between us and a peer.
 *
 * Both sides must announce it. The refusal names the side that was silent, because
 * "I turned it off" and "they cannot say" are different facts and the operator needs
 * to know which one they are looking at.
 */
export function negotiate(
  capability: Capability,
  ours: readonly Capability[] | undefined,
  theirs: readonly Capability[] | undefined,
): Negotiated {
  if (theirs === undefined) {
    return { available: false, reason: "the peer announces no capabilities; it predates them" };
  }
  if (!theirs.includes(capability)) {
    return { available: false, reason: "the peer announces capabilities, and wake is not among them" };
  }
  if (ours === undefined || !ours.includes(capability)) {
    return { available: false, reason: "this node does not announce wake" };
  }
  return { available: true };
}
