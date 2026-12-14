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
  /**
   * Null when the peer has not named it. Accepted as an address only with the machine in
   * front (`NEW@fed:<fingerprint>`) and only when no other session on that peer shares it.
   */
  alias?: string | null;
  level: FederatedLevel;
}

export type FederatedLevel = "read" | "write" | "admin";

/** Why a federated send could not happen, each with a different remedy. */
export type FederatedRefusalKind =
  /** The peer does not list it: not shared with us, or no such session. */
  | "not-listed"
  /**
   * The name we were given matches more than one session on the peer. Kept apart from
   * `not-listed` because the remedy is the opposite of nothing-found: the sessions exist,
   * and the caller has to name an id instead of an alias that two of them share.
   */
  | "ambiguous-name"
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
  | { allowed: true; level: FederatedLevel; sessionId: string }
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
  sessionIdOrAlias: string,
): FederatedDecision {
  // The id first, because the id is the address the peer routes on and an alias is a
  // label. Then the alias, which the roster publishes and a person reads: measured
  // 2026-12-13, `NEW@fed:<fingerprint>` was refused as "not-listed" while that same
  // roster listed a session with alias NEW at level write. A refusal that names two
  // false causes is worse than no text at all.
  const byId = sessions.find((session) => session.id === sessionIdOrAlias);
  if (byId) return allowFederated(byId);

  const wanted = sessionIdOrAlias.toLowerCase();
  const byAlias = sessions.filter((session) => (session.alias ?? "").toLowerCase() === wanted);
  if (byAlias.length === 1) return allowFederated(byAlias[0]);
  if (byAlias.length > 1) {
    // Never guessed. Two sessions can share a label the way two files can share a name in
    // different directories; without the directory, picking one is a coin toss with mail.
    const ids = byAlias.map((session) => session.id.slice(0, 8)).join(", ");
    return {
      allowed: false,
      refusal: {
        kind: "ambiguous-name",
        because: `"${sessionIdOrAlias}" is an alias of ${byAlias.length} sessions on that peer (${ids}); name the session id, because an alias two sessions share cannot be resolved`,
      },
    };
  }

  return {
    allowed: false,
    refusal: {
      kind: "not-listed",
      because: `the peer lists no session with id or alias "${sessionIdOrAlias}" among the ${sessions.length} it shares with us`,
    },
  };
}

function allowFederated(session: FederatedSession): FederatedDecision {
  if (session.level === "read") {
    return {
      allowed: false,
      refusal: {
        kind: "read-only",
        because: `the peer shares "${session.id}" with us at level "read", and writing needs "write" or above`,
      },
    };
  }
  // The id, not what was typed: the peer routes on the id, and an alias that reached this
  // point may be the only thing the caller knew.
  return { allowed: true, level: session.level, sessionId: session.id };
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

// ---------------------------------------------------------------------------
// Addressing and delivery
// ---------------------------------------------------------------------------

/**
 * Address a federated session.
 *
 * `agent@machine` already means SSH, so federation needs its own prefix or it would be
 * parsed as a machine named "fed:...". The shape is therefore:
 *
 *     <sessionId>@fed:<fingerprint prefix>
 *
 * The session id is the one both sides already agree on (intercom's sessionId is Pi's
 * session uuid by default), and the peer is a fingerprint prefix: the fingerprint is
 * what the signature verifies, and a prefix is enough to disambiguate the handful of
 * peers a person registers by hand. The full fingerprint is accepted too.
 */
export interface FederatedTarget {
  sessionId: string;
  peerPrefix: string;
}

const FEDERATED_PREFIX = "fed:";

export function parseFederatedTarget(to: string): FederatedTarget | null {
  const at = to.lastIndexOf("@");
  // The prefix decides whether this is a federated target at all. Checking it first
  // means `@fed:abcd` is recognised as federated intent with a half missing, and is
  // reported as such -- not silently treated as a host name and left to fail in SSH.
  const peer = at >= 0 ? to.slice(at + 1) : "";
  if (!peer.startsWith(FEDERATED_PREFIX)) return null;

  const sessionId = at > 0 ? to.slice(0, at) : "";
  const peerPrefix = peer.slice(FEDERATED_PREFIX.length).trim();
  if (!sessionId || !peerPrefix) {
    throw new Error(
      `Federated target "${to}" needs a session and a peer fingerprint: <sessionId>@fed:<fingerprint>`,
    );
  }
  return { sessionId, peerPrefix };
}

/** One peer row from the companion's aggregated list. */
export interface FederatedPeerRow {
  fingerprint: string;
  label?: string;
  level?: FederatedLevel;
  fetch?: string;
  reason?: string;
  sessions?: readonly FederatedSession[] | null;
}

/**
 * Find a peer by fingerprint prefix, and say why when it does not resolve.
 *
 * A prefix that matches two peers is an error, not a coin toss: picking one would
 * address a machine the operator did not name, which is worse than refusing.
 */
export function resolvePeer(
  rows: readonly FederatedPeerRow[],
  peerPrefix: string,
): { ok: true; row: FederatedPeerRow } | { ok: false; because: string } {
  const matches = rows.filter((row) => row.fingerprint.startsWith(peerPrefix));

  if (matches.length === 0) {
    return {
      ok: false,
      because: `no registered peer has a fingerprint starting with "${peerPrefix}"`,
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      because:
        `"${peerPrefix}" matches ${matches.length} peers; use more of the fingerprint, because picking one would address a machine nobody named`,
    };
  }
  return { ok: true, row: matches[0] };
}

/** What a federated send needs from the world, injected so the decision stays testable. */
export interface FederatedDeps {
  /** The aggregated peer list, as the local daemon answers it. */
  listPeers: () => Promise<readonly FederatedPeerRow[]>;
  /** POST one prompt to one peer's session. Resolves false when the daemon refused. */
  postPrompt: (peer: string, sessionId: string, text: string, replyTo?: string) => Promise<boolean>;
}

export type FederatedSendResult =
  | { delivered: true; peer: string; level: FederatedLevel }
  | { delivered: false; refusal: FederatedRefusal };

/**
 * Deliver one message to a session that is not on this disk.
 *
 * The order is the point: resolve the peer, read its list, decide, and only then call.
 * A refusal therefore comes from a route the caller may already read, never from the
 * 404 that cannot say why -- and a peer we could not ask is reported as unreachable
 * rather than as a peer that said no.
 */
export async function sendFederated(
  target: FederatedTarget,
  text: string,
  deps: FederatedDeps,
  options: { replyTo?: string; fromSession?: string } = {},
): Promise<FederatedSendResult> {
  const correlation = checkReplyTo(options.replyTo);
  // The return address: who is asking, on this side. Optional, because a send from a pipe or a
  // script has no session behind it, and an invented one would answer the wrong place.
  const origin = checkReplyTo(options.fromSession);
  if (!origin.ok) {
    // Same rule as the correlation: an address we cannot vouch for is not dropped, because a
    // send with no return address looks identical to one whose address was thrown away.
    return {
      delivered: false,
      refusal: { kind: "not-listed", because: `fromSession: ${origin.because}` },
    };
  }
  if (!correlation.ok) {
    // Refused before any call, because a bad correlation is not a problem with the peer:
    // it is a message we cannot join an answer to, and sending it would hide that.
    return {
      delivered: false,
      refusal: { kind: "not-listed", because: correlation.because },
    };
  }

  let rows: readonly FederatedPeerRow[];
  try {
    rows = await deps.listPeers();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { delivered: false, refusal: unreachable(`peer list: ${why}`) };
  }

  const resolved = resolvePeer(rows, target.peerPrefix);
  if (!resolved.ok) {
    return {
      delivered: false,
      refusal: { kind: "not-listed", because: resolved.because },
    };
  }

  const { row } = resolved;
  // A peer with no endpoint or an unreachable fetch learned nothing about its sessions,
  // so it must not be read as a peer that declined.
  if (row.fetch === "unreachable" || row.sessions == null) {
    return {
      delivered: false,
      refusal: unreachable(`${row.label ?? row.fingerprint}${row.reason ? `: ${row.reason}` : ""}`),
    };
  }

  const decision = decideFederatedSend(row.sessions, target.sessionId);
  if (!decision.allowed) {
    return { delivered: false, refusal: decision.refusal };
  }

  let accepted: boolean;
  try {
    accepted = await deps.postPrompt(
      row.fingerprint,
      decision.sessionId,
      text,
      correlation.replyTo,
      origin.replyTo,
    );
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { delivered: false, refusal: unreachable(`prompt call: ${why}`) };
  }

  if (!accepted) {
    return { delivered: false, refusal: refusedAfterListing(decision.sessionId) };
  }

  return { delivered: true, peer: row.fingerprint, level: decision.level };
}

// ---------------------------------------------------------------------------
// The local daemon, which owns the signing key
// ---------------------------------------------------------------------------

/**
 * The companion's admin address, or its documented default.
 *
 * The federated call is made by this machine's own daemon because the Ed25519 key that
 * signs it must not leave the daemon -- a key in a browser, or in an extension, is a
 * key with two owners. So intercom asks the daemon locally and the daemon asks the
 * peer, signing as itself.
 */
export function companionAdminUrl(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.PI_COMPANION_ADMIN_ADDR?.trim();
  const base = configured && configured.length > 0 ? configured : "127.0.0.1:43721";
  return `http://${base.replace(/^https?:\/\//, "")}`;
}

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; ok: boolean; json: () => Promise<unknown> }>;

/**
 * The two calls a federated send makes, both against the local daemon.
 *
 * `postPrompt` answers `false` rather than throwing on a refusal: the caller needs to
 * tell "the peer refused" from "the daemon is down", and those arrive here as two
 * different statuses, not as one exception.
 */
export function createCompanionDeps(
  baseUrl: string,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike,
): FederatedDeps {
  return {
    listPeers: async () => {
      const response = await fetchImpl(`${baseUrl}/api/federation/sessions`);
      if (!response.ok) {
        throw new Error(`the local daemon answered ${response.status} for the peer list`);
      }
      const body = (await response.json()) as { peers?: readonly FederatedPeerRow[] };
      return body.peers ?? [];
    },
    postPrompt: async (peer, sessionId, text, replyTo, fromSession) => {
      const response = await fetchImpl(
        `${baseUrl}/api/federation/peers/${encodeURIComponent(peer)}/sessions/${encodeURIComponent(sessionId)}/prompt`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          // A field, never inside the text: a correlation id in free text is a value
          // nobody validates, and the first rewrite detaches the reply silently.
          // Both are fields, never inside the text, and both are omitted rather than sent
          // empty: absent means "no correlation" and "no return address", which are different
          // facts from an empty value and must stay distinguishable at the far end.
          body: JSON.stringify({
            text,
            ...(replyTo === undefined ? {} : { replyTo }),
            ...(fromSession === undefined ? {} : { fromSession }),
          }),
        },
      );
      // 404 is the daemon's single answer for four situations, which is why the decision
      // happens on the list before this call. Here it only means the call did not land.
      return response.ok;
    },
  };
}

// ---------------------------------------------------------------------------
// Asking, and the correlation a reply needs
// ---------------------------------------------------------------------------

/**
 * The alphabet the peer accepts for a session id, reproduced here so we refuse what it
 * would refuse -- and say why first.
 *
 * `valid_session_id` in the companion allows 1..=64 characters of ASCII alphanumerics,
 * `-` and `_` (`main.rs:4955`). Checking this side is not duplication for its own sake:
 * a `replyTo` that is not an id is a session that does not exist, and the failure would
 * otherwise surface as `not-listed` about a session nobody asked about.
 */
export function isSafeSessionId(value: string): boolean {
  if (value.length < 1 || value.length > 64) return false;
  return [...value].every(
    (character) =>
      (character >= "0" && character <= "9") ||
      (character >= "a" && character <= "z") ||
      (character >= "A" && character <= "Z") ||
      character === "-" ||
      character === "_",
  );
}

/** A reply correlation, or the reason it cannot be one. */
export function checkReplyTo(
  replyTo: string | undefined,
): { ok: true; replyTo?: string } | { ok: false; because: string } {
  // Absent means "I expect no reply", which is a send. It does not mean "reply to
  // nobody": there is no such message to answer.
  if (replyTo === undefined) return { ok: true };
  if (!isSafeSessionId(replyTo)) {
    return {
      ok: false,
      because:
        `"${replyTo}" is not a session id: a reply correlation must be 1-64 characters of ` +
        `letters, digits, "-" or "_", which is the alphabet the peer accepts`,
    };
  }
  return { ok: true, replyTo };
}

/**
 * The options a federated send carries, built in one place so both branches agree.
 *
 * A message that leaves a session has a return address, and that is not only true for answers:
 * the receiver needs it to reply at all, and it cannot deduce it, because the prefix it writes
 * names the destination. Absent stays absent for the one case that has no session behind it --
 * a prompt typed at the console -- and an invented address answers the wrong place.
 */
export function federatedSendOptions(
  replyTo: string | undefined,
  fromSession: string | undefined,
): { replyTo?: string; fromSession?: string } {
  return {
    ...(replyTo === undefined ? {} : { replyTo }),
    ...(fromSession === undefined || fromSession.length === 0 ? {} : { fromSession }),
  };
}
