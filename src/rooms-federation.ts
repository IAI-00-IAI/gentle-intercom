/**
 * Federated rooms: the envelope that crosses machines and the small local stores a
 * member needs when the hosting gateway is not reachable.
 *
 * A room lives in the broker of its hosting machine. Remote members talk to a
 * gateway session there (an admin session of the room) through an ordinary
 * federated intercom message whose text is a JSON envelope. The companion daemon
 * writes the signed origin prefix around the text, so the identity the gateway
 * authorizes is the one from `parseFederatedPrefix` (session + fingerprint prefix),
 * never a field inside the envelope.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RoomAclEntry, RoomEntry, RoomLevel, RoomLink, RoomPostInput } from "./types.ts";
import type { RoomAclResolved } from "./rooms-acl.ts";

export const ROOM_ENVELOPE_KEY = "gentleIntercomRoom";
export const ROOM_ENVELOPE_VERSION = 1;

export type RoomEnvelopeOp =
  | "join"
  | "post"
  | "propose"
  | "decide"
  | "read"
  | "list"
  | "acl"
  | "grant"
  | "revoke"
  | "links"
  | "link"
  | "unlink";

export interface RoomEnvelopeFilter {
  kinds?: string[];
  topics?: string[];
}

export interface RoomEnvelopeRoomVisibility {
  room: string;
  level: RoomLevel;
}

export interface RoomEnvelope {
  kind: "request" | "result" | "replicate";
  /** Empty only for op "list" (no room is addressed; the gateway answers which rooms it serves). */
  room: string;
  requestId?: string;
  op?: RoomEnvelopeOp;
  entry?: RoomPostInput;
  since?: number;
  limit?: number;
  participant?: string;
  level?: string;
  sourceRoom?: string;
  filter?: RoomEnvelopeFilter;
  ok?: boolean;
  code?: string;
  reason?: string;
  seq?: number;
  entryResult?: RoomEntry;
  entries?: RoomEntry[];
  nextSeq?: number;
  rooms?: RoomEnvelopeRoomVisibility[];
  acl?: RoomAclResolved[];
  links?: RoomLink[];
  warning?: string;
}

const ENVELOPE_KINDS = ["request", "result", "replicate"] as const;
const ENVELOPE_OPS: readonly RoomEnvelopeOp[] = [
  "join",
  "post",
  "propose",
  "decide",
  "read",
  "list",
  "acl",
  "grant",
  "revoke",
  "links",
  "link",
  "unlink",
];

export function buildRoomEnvelope(envelope: RoomEnvelope): string {
  return JSON.stringify({ [ROOM_ENVELOPE_KEY]: ROOM_ENVELOPE_VERSION, ...envelope });
}

/** Parse a federated message body; null when it is not a room envelope. */
export function parseRoomEnvelope(text: string): RoomEnvelope | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record[ROOM_ENVELOPE_KEY] !== ROOM_ENVELOPE_VERSION) return null;
  if (typeof record.kind !== "string" || !(ENVELOPE_KINDS as readonly string[]).includes(record.kind)) return null;
  if (record.op !== undefined && (typeof record.op !== "string" || !(ENVELOPE_OPS as readonly string[]).includes(record.op))) return null;
  const op = typeof record.op === "string" ? record.op as RoomEnvelopeOp : undefined;
  if (typeof record.room !== "string") return null;
  // A list request addresses no room; its result (with rooms[]) may carry an empty room too.
  if (record.room.length === 0 && op !== "list" && !(record.kind === "result" && Array.isArray(record.rooms))) return null;
  const envelope: RoomEnvelope = {
    kind: record.kind as RoomEnvelope["kind"],
    room: record.room,
  };
  for (const key of ["requestId", "code", "reason", "participant", "level", "sourceRoom", "warning"] as const) {
    if (typeof record[key] === "string") envelope[key] = record[key] as string;
  }
  for (const key of ["seq", "nextSeq"] as const) {
    if (typeof record[key] === "number") envelope[key] = record[key] as number;
  }
  for (const key of ["since", "limit"] as const) {
    if (typeof record[key] === "number") envelope[key] = record[key] as number;
  }
  if (typeof record.ok === "boolean") envelope.ok = record.ok;
  if (op !== undefined) envelope.op = op;
  if (typeof record.entry === "object" && record.entry !== null) envelope.entry = record.entry as RoomPostInput;
  if (typeof record.entryResult === "object" && record.entryResult !== null) envelope.entryResult = record.entryResult as RoomEntry;
  if (Array.isArray(record.entries)) envelope.entries = record.entries as RoomEntry[];
  if (Array.isArray(record.rooms)) {
    envelope.rooms = record.rooms.filter(
      (item): item is RoomEnvelopeRoomVisibility =>
        typeof item === "object"
        && item !== null
        && typeof (item as { room?: unknown }).room === "string"
        && typeof (item as { level?: unknown }).level === "string"
        && ROOM_LEVELS_ORDERED.includes((item as { level: RoomLevel }).level),
    );
  }
  if (Array.isArray(record.acl)) {
    envelope.acl = record.acl.filter(
      (item): item is RoomAclResolved =>
        typeof item === "object"
        && item !== null
        && typeof (item as { participant?: unknown }).participant === "string"
        && typeof (item as { level?: unknown }).level === "string"
        && typeof (item as { resolved?: unknown }).resolved === "object"
        && (item as { resolved?: unknown }).resolved !== null,
    );
  }
  if (Array.isArray(record.links)) {
    envelope.links = record.links.filter((item): item is RoomLink => typeof item === "object" && item !== null);
  }
  if (typeof record.filter === "object" && record.filter !== null && !Array.isArray(record.filter)) {
    const raw = record.filter as Record<string, unknown>;
    const filter: RoomEnvelopeFilter = {};
    if (Array.isArray(raw.kinds)) filter.kinds = raw.kinds.filter((item): item is string => typeof item === "string");
    if (Array.isArray(raw.topics)) filter.topics = raw.topics.filter((item): item is string => typeof item === "string");
    if (filter.kinds !== undefined || filter.topics !== undefined) envelope.filter = filter;
  }
  return envelope;
}

/** The participant identity the gateway authorizes for an inbound federated message. */
export function federatedParticipantIdentity(sessionId: string | undefined, fingerprintPrefix: string | undefined): string | null {
  if (!sessionId || !fingerprintPrefix) return null;
  return `${sessionId}@fed:${fingerprintPrefix.toLowerCase()}`;
}

/** The participant's level from a room ACL, matched case-insensitively; null when absent. */
export function roomLevelFromAcl(acl: readonly RoomAclEntry[], participant: string): RoomLevel | null {
  const target = participant.toLowerCase();
  const entry = acl.find((item) => item.participant.toLowerCase() === target);
  return entry ? entry.level : null;
}

export const ROOM_LEVELS_ORDERED: readonly RoomLevel[] = ["read", "comment", "propose", "decide", "admin"];

export function roomLevelAtLeast(level: RoomLevel | null, required: RoomLevel): boolean {
  if (level === null) return false;
  return ROOM_LEVELS_ORDERED.indexOf(level) >= ROOM_LEVELS_ORDERED.indexOf(required);
}

// ---------------------------------------------------------------- local stores

export interface RemoteRoomRecord {
  host: string;
  entries: RoomEntry[];
  updatedAt: number;
}

function remoteRoomsPath(intercomDir: string): string {
  return join(intercomDir, "rooms-remote.json");
}

export function loadRemoteRooms(intercomDir: string): Record<string, RemoteRoomRecord> {
  const path = remoteRoomsPath(intercomDir);
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, RemoteRoomRecord>;
  } catch {
    return {};
  }
}

export function saveRemoteRooms(intercomDir: string, rooms: Record<string, RemoteRoomRecord>): void {
  mkdirSync(intercomDir, { recursive: true });
  writeFileSync(remoteRoomsPath(intercomDir), `${JSON.stringify(rooms, null, 2)}\n`);
}

/** Record one replicated entry in the local mirror for a remote room; returns true when added. */
export function recordRemoteEntry(intercomDir: string, room: string, host: string, entry: RoomEntry): boolean {
  const rooms = loadRemoteRooms(intercomDir);
  const record = rooms[room] ?? { host, entries: [], updatedAt: 0 };
  if (record.entries.some((item) => item.id === entry.id)) return false;
  record.entries.push(entry);
  record.entries.sort((a, b) => a.seq - b.seq);
  record.host = host;
  record.updatedAt = Date.now();
  rooms[room] = record;
  saveRemoteRooms(intercomDir, rooms);
  return true;
}

function outboxDir(intercomDir: string): string {
  return join(intercomDir, "rooms-outbox");
}

export interface OutboxRecord {
  room: string;
  host: string;
  envelope: RoomEnvelope;
  /** The federated origin that sent it, so flush can keep the same identity. */
  origin?: string;
}

function outboxPath(intercomDir: string, room: string): string {
  return join(outboxDir(intercomDir), `${encodeURIComponent(room)}.jsonl`);
}

export function appendOutbox(intercomDir: string, record: OutboxRecord): void {
  mkdirSync(outboxDir(intercomDir), { recursive: true });
  appendFileSync(outboxPath(intercomDir, record.room), `${JSON.stringify(record)}\n`);
}

export function listOutbox(intercomDir: string, room?: string): OutboxRecord[] {
  const rooms = room ? [room] : null;
  const dir = outboxDir(intercomDir);
  if (!existsSync(dir)) return [];
  const names = rooms ?? readdirSync(dir).filter((file) => file.endsWith(".jsonl")).map((file) => decodeURIComponent(file.slice(0, -".jsonl".length)));
  const records: OutboxRecord[] = [];
  for (const name of names) {
    const path = outboxPath(intercomDir, name);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          records.push(parsed as OutboxRecord);
        }
      } catch {
        // A broken queued line is skipped rather than blocking the rest.
      }
    }
  }
  return records;
}

export function removeOutbox(intercomDir: string, requestId: string): void {
  const dir = outboxDir(intercomDir);
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".jsonl")) continue;
    const path = join(dir, file);
    const kept = readFileSync(path, "utf-8").split("\n").filter((line) => {
      if (!line.trim()) return false;
      try {
        const parsed = JSON.parse(line) as OutboxRecord;
        return parsed.envelope.requestId !== requestId;
      } catch {
        return false;
      }
    });
    writeFileSync(path, kept.length > 0 ? `${kept.join("\n")}\n` : "");
  }
}
