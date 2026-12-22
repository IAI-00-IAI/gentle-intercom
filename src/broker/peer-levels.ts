/**
 * Peer levels, from this node's own configuration.
 *
 * The wake decision needs to know what a peer is allowed to do to us, and the broker
 * has no notion of levels: it routes messages and nothing else. Until a peer registry
 * carries levels on the wire, the receiver keeps its own list.
 *
 * The default is the whole point. A peer that is not listed is `read` -- the minimum,
 * which grants no interruption. The alternative, defaulting to `write`, would grant a
 * peer nobody has evaluated the right to cut into a session; the two designs are both
 * "fixed until the registry exists" and they fail in opposite directions. This one
 * fails closed, the same way an unreadable peer registry closes a tunnel instead of
 * opening it.
 *
 * The list is explicit and keyed by peer name. No wildcards, no ranges, no
 * inheritance: a list that can be generalized is a list that generalizes itself.
 */

import type { PeerLevel } from "./wake.ts";

/** One entry: whom, and how much they may do to us. */
export interface PeerLevelEntry {
  /** The peer's name as it appears in messages. Exact match, no patterns. */
  peer: string;
  level: PeerLevel;
}

/** What an unknown or malformed entry gets. Never `write`. */
export const DEFAULT_PEER_LEVEL: PeerLevel = "read";

const LEVELS: readonly PeerLevel[] = ["read", "write", "admin"];

/**
 * Read the level list from untrusted config.
 *
 * Anything unusable is dropped rather than guessed at, and dropping means the peer
 * falls to `read` -- the same outcome as not being listed. An entry whose level is
 * misspelled must not accidentally grant more than it says.
 */
export function readPeerLevels(raw: unknown): PeerLevelEntry[] {
  if (!Array.isArray(raw)) return [];

  const entries: PeerLevelEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.peer !== "string") continue;
    const peer = entry.peer.trim();
    if (!peer) continue;
    if (typeof entry.level !== "string") continue;
    const level = entry.level.trim().toLowerCase();
    if (!LEVELS.includes(level as PeerLevel)) continue;
    entries.push({ peer, level: level as PeerLevel });
  }
  return entries;
}

/**
 * The level of one peer.
 *
 * Not listed, not readable, and listed with a level we do not understand all produce
 * `read`. The asymmetry is deliberate: being wrong in that direction means a message
 * does not interrupt, which is recoverable; being wrong the other way means a peer
 * nobody vouched for can interrupt a working session.
 */
export function levelFor(peer: string, entries: readonly PeerLevelEntry[]): PeerLevel {
  const match = entries.find((entry) => entry.peer === peer);
  return match ? match.level : DEFAULT_PEER_LEVEL;
}
