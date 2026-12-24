/**
 * Client-side resolution of room ACL participants against the live roster.
 *
 * The ACL stores arbitrary strings (grant does not validate existence). To make
 * `room acl` output readable and to warn on likely dead entries, each participant
 * is classified against `listSessions()`:
 * - connected: matches a live session by full id or full name (case-insensitive)
 * - offline:   looks like a full session UUID but no live session has it
 * - federated: `<sessionId>@fed:<hex>` (verified by the gateway, not the roster)
 * - link:      `#room` (room-to-room link participant)
 * - unknown:   anything else (name of an offline session, typo, offline operator, ...)
 * Without a roster every roster-dependent entry is `unknown` (never fails).
 */
import type { RoomAclEntry, RoomLevel, SessionInfo } from "./types.ts";

export type RoomAclResolvedStatus = "connected" | "offline" | "federated" | "link" | "unknown";

export interface RoomAclResolved {
  participant: string;
  level: RoomLevel;
  resolved: {
    status: RoomAclResolvedStatus;
    name?: string;
    sessionId?: string;
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FEDERATED_RE = /^.+@fed:[0-9a-fA-F]+$/;

function matchConnectedSession(participant: string, sessions: readonly SessionInfo[]): SessionInfo | undefined {
  const lower = participant.toLowerCase();
  const byId = sessions.find((session) => session.id.toLowerCase() === lower);
  if (byId) return byId;
  return sessions.find((session) => session.name?.toLowerCase() === lower);
}

export function resolveRoomAcl(
  acl: readonly RoomAclEntry[],
  sessions: readonly SessionInfo[] | null | undefined,
): RoomAclResolved[] {
  return acl.map((entry) => {
    const participant = entry.participant.trim();
    const base = { participant: entry.participant, level: entry.level };
    if (participant.startsWith("#")) {
      return { ...base, resolved: { status: "link" as const } };
    }
    if (FEDERATED_RE.test(participant)) {
      return { ...base, resolved: { status: "federated" as const } };
    }
    if (Array.isArray(sessions)) {
      const connected = matchConnectedSession(participant, sessions);
      if (connected) {
        return {
          ...base,
          resolved: {
            status: "connected" as const,
            sessionId: connected.id,
            ...(connected.name ? { name: connected.name } : {}),
          },
        };
      }
      if (UUID_RE.test(participant)) {
        return { ...base, resolved: { status: "offline" as const } };
      }
    }
    return { ...base, resolved: { status: "unknown" as const } };
  });
}

/** Short human annotation for text outputs (English, like the rest of the CLI/tool text). */
export function roomAclAnnotation(entry: RoomAclResolved): string {
  switch (entry.resolved.status) {
    case "connected": {
      const label = entry.resolved.name ?? entry.resolved.sessionId ?? entry.participant;
      return `(connected as "${label}")`;
    }
    case "offline":
      return "(no connected session; dead entry or offline session)";
    case "federated":
      return "(federated)";
    case "link":
      return "(linked room)";
    default:
      return "(does not match a connected session or known operator)";
  }
}

/**
 * Non-blocking warning for `grant`: the participant matches no connected session
 * and is not a federated/link participant. The entry is still saved.
 */
export function roomAclGrantWarning(
  participant: string,
  sessions: readonly SessionInfo[] | null | undefined,
): string | undefined {
  const trimmed = participant.trim();
  if (!trimmed || trimmed.startsWith("#") || FEDERATED_RE.test(trimmed)) return undefined;
  if (!Array.isArray(sessions)) return undefined;
  if (matchConnectedSession(trimmed, sessions)) return undefined;
  return `participant "${trimmed}" does not match any currently connected session (saved as-is; a name-based entry stops matching if the session alias changes)`;
}
