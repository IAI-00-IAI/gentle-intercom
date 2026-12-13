/**
 * A federated message arriving at this machine, as the receiving daemon spells it.
 *
 * The companion writes the prefix, and that is the whole point: the origin and the
 * correlation id are copied by the side that verified the signature, so neither can be
 * forged by whoever sent the text. This module reads that prefix and nothing else. It does
 * not trust anything inside the body, and it does not invent a correlation that is absent.
 *
 * Measured 2026-12-13: the daemon writes
 *   `[federated from <label>@<fingerprint-8> session=<session-id>] <text>`
 * (main.rs:1936-1942). The correlation id is not there yet. The agreed form, requested from
 * the companion side, is `ask=<id>` inside the same bracket, emitted only when there is one;
 * without it the prefix stays character for character as today, so neither side has to land
 * with the other.
 */

export interface FederatedOrigin {
  /** The name the receiving daemon has stored for the peer. Recognisable, not authoritative. */
  label: string;
  /** Eight hex of the signing fingerprint: what the guard verified. An address, not an identity. */
  fingerprintPrefix: string;
  /** The session id on the peer, which is what a reply must route back to. */
  sessionId: string;
}

export interface FederatedInbound {
  origin: FederatedOrigin;
  /**
   * The correlation id, when the receiving daemon carried one. Absent stays absent: a
   * value invented here would join an answer to somebody else's question.
   */
  replyTo?: string;
  /** What the agent should read: the text without the prefix. */
  body: string;
}

// The bracket is read whole and then taken apart field by field. One regex over the whole
// prefix was tried and rejected by its own test: `ask=abc]def` matched the `]` as the end of
// the bracket, kept `ask=abc` and pushed `def]` into the body -- a truncated id and a body
// that had grown. A field-by-field read cannot do that, because a field is either the whole
// token or not a field at all.
const BRACKET = /^\[federated from ([^\]]*)\]\s?/;
const ASK_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseFederatedPrefix(text: string): FederatedInbound | null {
  const match = BRACKET.exec(text);
  if (!match) return null;

  const fields = match[1]!.split(" ").filter((field) => field.length > 0);
  if (fields.length < 2 || fields.length > 3) return null;

  const [originField, sessionField, askField] = fields;
  const at = originField!.lastIndexOf("@");
  if (at <= 0) return null;
  const label = originField!.slice(0, at);
  const fingerprintPrefix = originField!.slice(at + 1);
  if (!/^[0-9a-fA-F]{8}$/.test(fingerprintPrefix)) return null;

  if (!sessionField!.startsWith("session=")) return null;
  const sessionId = sessionField!.slice("session=".length);
  if (sessionId.length === 0) return null;

  let replyTo: string | undefined;
  if (askField !== undefined) {
    if (!askField.startsWith("ask=")) return null;
    const id = askField.slice("ask=".length);
    // The emitting end fixes this alphabet; the assertion is here because the far side of a
    // network boundary is not a place to trust. A value that breaks it is not trimmed.
    if (!ASK_ID.test(id)) return null;
    replyTo = id;
  }

  return {
    origin: { label, fingerprintPrefix: fingerprintPrefix.toLowerCase(), sessionId },
    ...(replyTo ? { replyTo } : {}),
    body: text.slice(match[0].length),
  };
}

/**
 * True when the text claims to be federated, whether or not it parses.
 *
 * Kept apart from `parseFederatedPrefix` so a truncated prefix is reported as a malformed
 * federated message instead of being handed to the agent as ordinary text -- the same
 * silence that made `/intercom` answers look plausible.
 */
export function claimsFederated(text: string): boolean {
  return text.startsWith("[federated from ");
}
