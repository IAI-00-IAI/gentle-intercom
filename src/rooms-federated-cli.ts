/**
 * Federated room operations for the CLI: builds the room envelope, sends it to the
 * gateway through the companion daemon federated transport, waits for the result on the
 * daemon's local inbox, and updates the local mirror/outbox.
 *
 * The sender's federated identity is the raw, signed origin prefix written by the daemon:
 * `<origin>@fed:<fp8>`. Results are only accepted from the addressed gateway.
 */
import { randomUUID } from "node:crypto";
import {
  appendOutbox,
  buildRoomEnvelope,
  loadRemoteRooms,
  parseRoomEnvelope,
  recordRemoteEntry,
  saveRemoteRooms,
  type RoomEnvelope,
  type RoomEnvelopeOp,
} from "./rooms-federation.ts";
import type { FederatedSendResult, FederatedTarget } from "./federated-transport.ts";
import type { RoomAclResolved } from "./rooms-acl.ts";
import { roomAclAnnotation } from "./rooms-acl.ts";
import type { RoomEntry, RoomLink, RoomPostInput } from "./types.ts";

export const FEDERATED_ORIGIN_DEFAULT = "companion";
export const FEDERATED_ORIGIN_ENV = "GENTLE_INTERCOM_FEDERATED_ORIGIN";
export const FEDERATED_WAIT_MS_DEFAULT = 5000;
export const FEDERATED_WAIT_MS_MAX = 60000;

const SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeFederatedSessionId(value: string): boolean {
  return SAFE_SESSION_ID.test(value);
}

export function resolveFederatedOrigin(explicit: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const chosen = (explicit ?? "").trim()
    || (env[FEDERATED_ORIGIN_ENV] ?? "").trim()
    || FEDERATED_ORIGIN_DEFAULT;
  return chosen;
}

export interface FederatedInboxMessage {
  text: string;
  receivedAt?: number;
  fromSession?: string;
  peer?: string;
  label?: string;
}

export interface FederatedRoomCliSinks {
  out: { write(chunk: string): unknown };
  err: { write(chunk: string): unknown };
}

export interface FederatedRoomCliDeps {
  federatedSend: (target: FederatedTarget, text: string, options?: { replyTo?: string; fromSession?: string }) => Promise<FederatedSendResult>;
  federatedInbox: (session: string, waitMs: number) => Promise<FederatedInboxMessage[]>;
  intercomDir: string;
  notifyOperator?: (text: string) => Promise<void>;
}

export interface FederatedRoomCliOptions {
  op: string;
  room: string | null;
  host: string;
  origin: string;
  waitMs: number;
  json: boolean;
  text?: string | null;
  topic?: string | null;
  replyToEntry?: string | null;
  supersedesEntry?: string | null;
  basis?: string[] | null;
  since?: number | null;
  roomLimit?: number | null;
  participant?: string | null;
  level?: string | null;
  sourceRoom?: string | null;
  viaDevice?: string | null;
  viaLabel?: string | null;
  linkKinds?: string[] | null;
  linkTopics?: string[] | null;
  noWake?: boolean;
}

/** A result message is accepted only when it comes from the addressed gateway. */
export function messageMatchesHost(message: FederatedInboxMessage, host: FederatedTarget): boolean {
  if (typeof message.peer !== "string" || !message.peer.toLowerCase().startsWith(host.peerPrefix.toLowerCase())) {
    return false;
  }
  if (message.fromSession !== undefined && message.fromSession !== host.sessionId) {
    return false;
  }
  return true;
}

export function parseInboxRoomEnvelope(message: FederatedInboxMessage): RoomEnvelope | null {
  if (typeof message.text !== "string") return null;
  return parseRoomEnvelope(message.text);
}

function updateMirrorFromEntries(intercomDir: string, room: string, host: string, entries: readonly RoomEntry[]): void {
  if (!room) return;
  const rooms = loadRemoteRooms(intercomDir);
  const record = rooms[room] ?? { host, entries: [], updatedAt: 0 };
  for (const entry of entries) {
    if (!record.entries.some((item) => item.id === entry.id)) record.entries.push(entry);
  }
  record.entries.sort((a, b) => a.seq - b.seq);
  record.host = host;
  record.updatedAt = Date.now();
  rooms[room] = record;
  saveRemoteRooms(intercomDir, rooms);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type FederatedWaitOutcome =
  | { status: "result"; envelope: RoomEnvelope }
  | { status: "timeout" }
  | { status: "inbox_error"; error: string };

/**
 * Long-poll the companion inbox until the result with this requestId arrives or the wait
 * expires. Replicate envelopes for this room are folded into the local mirror while waiting.
 */
export async function waitForFederatedResult(params: {
  deps: Pick<FederatedRoomCliDeps, "federatedInbox" | "intercomDir">;
  origin: string;
  host: FederatedTarget;
  hostAddr: string;
  requestId: string;
  waitMs: number;
}): Promise<FederatedWaitOutcome> {
  const deadline = Date.now() + params.waitMs;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { status: "timeout" };
    const started = Date.now();
    let messages: FederatedInboxMessage[];
    try {
      messages = await params.deps.federatedInbox(params.origin, Math.min(remaining, 30000));
    } catch (error) {
      return { status: "inbox_error", error: error instanceof Error ? error.message : String(error) };
    }
    for (const message of messages) {
      if (!messageMatchesHost(message, params.host)) continue;
      const envelope = parseInboxRoomEnvelope(message);
      if (!envelope) continue;
      if (envelope.kind === "replicate" && envelope.entryResult && envelope.room) {
        recordRemoteEntry(params.deps.intercomDir, envelope.room, params.hostAddr, envelope.entryResult);
        continue;
      }
      if (envelope.kind === "result" && envelope.requestId === params.requestId) {
        return { status: "result", envelope };
      }
    }
    if (messages.length === 0 && Date.now() - started < 20) {
      await sleep(20);
    }
  }
}

function formatReadLine(entry: RoomEntry): string {
  const from = entry.from.name || entry.from.id;
  const origin = entry.origin ? ` (via #${entry.origin.room})` : "";
  return `- #${entry.seq} [${entry.kind}] ${from}${origin}: ${entry.text}`;
}

function formatLink(link: RoomLink): string {
  const filter = link.filter
    ? `${link.filter.kinds?.length ? `kinds: ${link.filter.kinds.join(",")}` : ""}${link.filter.kinds?.length && link.filter.topics?.length ? "; " : ""}${link.filter.topics?.length ? `topics: ${link.filter.topics.join(",")}` : ""}`
    : "";
  return `#${link.from} -> ${link.level}${filter ? ` (${filter})` : ""}`;
}

export async function runFederatedRoomCommand(
  options: FederatedRoomCliOptions,
  deps: FederatedRoomCliDeps,
  sinks: FederatedRoomCliSinks,
): Promise<number> {
  const { op, room: roomName, host: hostAddr, origin, waitMs, json } = options;
  const host = (() => {
    const at = hostAddr.lastIndexOf("@");
    if (at <= 0 || !hostAddr.slice(at + 1).startsWith("fed:")) return null;
    const sessionId = hostAddr.slice(0, at);
    const peerPrefix = hostAddr.slice(at + 1).slice("fed:".length).trim();
    if (!sessionId || !peerPrefix || !isSafeFederatedSessionId(sessionId)) return null;
    return { sessionId, peerPrefix } satisfies FederatedTarget;
  })();
  const fail = (code: string, error: string, extra: Record<string, unknown> = {}): number => {
    if (json) {
      sinks.out.write(`${JSON.stringify({ ok: false, code, error, ...extra }, null, 2)}\n`);
    } else {
      sinks.err.write(`${error}\n`);
    }
    return 1;
  };
  if (!host) return fail("E_USAGE", `invalid --host "${hostAddr}": expected <gatewaySessionId>@fed:<fingerprint>`);

  if (op === "leave") {
    if (!roomName) return fail("E_ROOM_INVALID", "room leave needs a room name");
    if (json) sinks.out.write(`${JSON.stringify({ ok: true, room: roomName, host: hostAddr, federated: true }, null, 2)}\n`);
    else sinks.out.write(`ok #${roomName} host=${hostAddr}\n`);
    return 0;
  }

  const requestId = randomUUID();
  const envelope: RoomEnvelope = {
    kind: "request",
    room: op === "list" ? "" : (roomName ?? ""),
    requestId,
    op: op as RoomEnvelopeOp,
  };
  if (op === "post" || op === "propose" || op === "decide") {
    if (!roomName) return fail("E_ROOM_INVALID", `room ${op} needs a room name`);
    if (!options.text) return fail("E_ROOM_INVALID", `room ${op} needs --text`);
    const kind = op === "post" ? "message" : op === "propose" ? "proposal" : "decision";
    const entry: RoomPostInput = {
      entryId: randomUUID(),
      kind,
      text: options.text,
      ...(kind !== "message" && options.topic ? { topic: options.topic } : {}),
      ...(options.replyToEntry ? { replyTo: options.replyToEntry } : {}),
      ...(kind === "decision" && options.basis ? { basis: options.basis } : {}),
      ...(kind === "decision" && options.supersedesEntry ? { supersedes: options.supersedesEntry } : {}),
      ...(options.viaDevice || options.viaLabel
        ? { via: { ...(options.viaDevice ? { device: options.viaDevice } : {}), ...(options.viaLabel ? { label: options.viaLabel } : {}) } }
        : {}),
      ...(options.noWake ? { noWake: true } : {}),
    };
    envelope.entry = entry;
  } else if (op === "read") {
    if (options.since !== null && options.since !== undefined) envelope.since = options.since;
    if (options.roomLimit !== null && options.roomLimit !== undefined) envelope.limit = options.roomLimit;
  } else if (op === "acl" || op === "grant" || op === "revoke") {
    if (op !== "acl") {
      if (!options.participant) return fail("E_ROOM_INVALID", `room ${op} needs --participant`);
      envelope.participant = options.participant;
      if (op === "grant") {
        if (!options.level) return fail("E_ROOM_INVALID", "room grant needs --level");
        envelope.level = options.level;
      }
    }
  } else if (op === "links" || op === "link" || op === "unlink") {
    if (op !== "links") {
      if (!options.sourceRoom) return fail("E_ROOM_INVALID", `room ${op} needs --source-room`);
      envelope.sourceRoom = options.sourceRoom;
      if (op === "link") {
        if (!options.level) return fail("E_ROOM_INVALID", "room link needs --level");
        envelope.level = options.level;
      }
      const filter: { kinds?: string[]; topics?: string[] } = {};
      if (options.linkKinds?.length) filter.kinds = options.linkKinds;
      if (options.linkTopics?.length) filter.topics = options.linkTopics;
      if (filter.kinds || filter.topics) envelope.filter = filter;
    }
  } else if (op !== "list" && op !== "join" && op !== "read") {
    return fail("E_ROOM_INVALID", `unsupported federated room op: ${op}`);
  }

  let sent: FederatedSendResult;
  try {
    sent = await deps.federatedSend(host, buildRoomEnvelope(envelope), { fromSession: origin });
  } catch (error) {
    return fail("E_CONNECTION", `cannot send to federated gateway ${hostAddr}: ${error instanceof Error ? error.message : String(error)}`, {
      ...(roomName ? { room: roomName } : {}),
      host: hostAddr,
    });
  }

  if (!sent.delivered) {
    const reason = `${sent.refusal.kind}: ${sent.refusal.because}`;
    const isWrite = op === "post" || op === "propose" || op === "decide";
    if (isWrite && roomName) {
      appendOutbox(deps.intercomDir, { room: roomName, host: hostAddr, envelope, origin });
      await deps.notifyOperator?.(
        `Room #${roomName}: the host ${hostAddr} is offline (${reason}). An entry (request ${requestId}) is queued locally; decide how to proceed (room flush ${roomName} to retry, room outbox to review).`,
      ).catch(() => undefined);
      const error = `room host is offline (${reason}); the entry was queued locally as request ${requestId}`;
      if (json) {
        sinks.out.write(`${JSON.stringify({ ok: false, code: "room_host_offline", queued: true, room: roomName, host: hostAddr, requestId, error }, null, 2)}\n`);
      } else {
        sinks.err.write(`${error}\n`);
      }
      return 1;
    }
    if (op === "read" && roomName) {
      const mirror = loadRemoteRooms(deps.intercomDir)[roomName];
      if (mirror && mirror.host.toLowerCase() === hostAddr.toLowerCase()) {
        const since = options.since ?? 0;
        const limit = options.roomLimit ?? 50;
        const entries = mirror.entries.filter((entry) => entry.seq > since).slice(0, limit);
        const nextSeq = mirror.entries.at(-1)?.seq ?? 0;
        if (json) {
          sinks.out.write(`${JSON.stringify({ ok: true, cached: true, room: roomName, host: hostAddr, entries, nextSeq }, null, 2)}\n`);
        } else {
          sinks.out.write(`(host ${hostAddr} offline: ${reason}) cached mirror of #${roomName} (last seq ${nextSeq}):\n`);
          for (const entry of entries) sinks.out.write(`${formatReadLine(entry)}\n`);
        }
        return 0;
      }
    }
    return fail("room_host_offline", `cannot reach room host ${hostAddr}: ${reason}`, {
      ...(roomName && op !== "list" ? { room: roomName } : {}),
      host: hostAddr,
    });
  }

  let outcome = await waitForFederatedResult({
    deps: { federatedInbox: deps.federatedInbox, intercomDir: deps.intercomDir },
    origin,
    host,
    hostAddr,
    requestId,
    waitMs,
  });
  if (!outcome || outcome.status === "timeout") {
    return fail("E_ROOM_TIMEOUT", `gateway ${hostAddr} accepted the request but no result arrived within ${waitMs} ms`, {
      delivered: true,
      confirmed: false,
      ...(roomName && op !== "list" ? { room: roomName } : {}),
      host: hostAddr,
      requestId,
    });
  }
  if (outcome.status === "inbox_error") {
    return fail("E_CONNECTION", `cannot read companion federated inbox: ${outcome.error}`, {
      ...(roomName && op !== "list" ? { room: roomName } : {}),
      host: hostAddr,
      requestId,
    });
  }
  const result = outcome.envelope;
  if (result.ok === false) {
    return fail(result.code ?? "E_ROOM_REFUSED", result.reason ?? "no reason", {
      ...(roomName && op !== "list" ? { room: roomName } : {}),
      host: hostAddr,
    });
  }

  if (op === "list") {
    const rooms = (result.rooms ?? []).map((item) => ({ room: item.room, host: hostAddr, level: item.level, federated: true }));
    if (json) sinks.out.write(`${JSON.stringify({ ok: true, host: hostAddr, federated: true, rooms }, null, 2)}\n`);
    else for (const item of rooms) sinks.out.write(`#${item.room} level=${item.level} host=${item.host}\n`);
    return 0;
  }
  if (!roomName) return fail("E_ROOM_INVALID", `room ${op} needs a room name`);
  if (op === "join") {
    if (json) {
      sinks.out.write(`${JSON.stringify({ ok: true, room: roomName, host: hostAddr, federated: true, ...(result.seq !== undefined ? { seq: result.seq } : {}) }, null, 2)}\n`);
    } else {
      sinks.out.write(`ok #${roomName}${result.seq !== undefined ? ` seq=${result.seq}` : ""} host=${hostAddr}\n`);
    }
    return 0;
  }
  if (op === "read") {
    const entries = result.entries ?? [];
    updateMirrorFromEntries(deps.intercomDir, roomName, hostAddr, entries);
    const nextSeq = result.nextSeq ?? 0;
    if (json) {
      sinks.out.write(`${JSON.stringify({ ok: true, room: roomName, entries, nextSeq, host: hostAddr, federated: true }, null, 2)}\n`);
    } else if (entries.length === 0) {
      sinks.out.write(`#${roomName} has no entries after the requested seq (last seq ${nextSeq})\n`);
    } else {
      for (const entry of entries) sinks.out.write(`${formatReadLine(entry)}\n`);
    }
    return 0;
  }
  if (op === "post" || op === "propose" || op === "decide") {
    if (result.entryResult) {
      updateMirrorFromEntries(deps.intercomDir, roomName, hostAddr, [result.entryResult]);
    }
    if (json) {
      sinks.out.write(`${JSON.stringify({
        ok: true,
        room: roomName,
        host: hostAddr,
        federated: true,
        ...(result.seq !== undefined ? { seq: result.seq } : {}),
        ...(result.entryResult ? { entry: result.entryResult, entryId: result.entryResult.id } : {}),
      }, null, 2)}\n`);
    } else {
      sinks.out.write(`ok #${roomName}${result.seq !== undefined ? ` seq=${result.seq}` : ""}${result.entryResult ? ` id=${result.entryResult.id}` : ""} host=${hostAddr}\n`);
    }
    return 0;
  }
  if (op === "acl" || op === "grant" || op === "revoke") {
    const acl = result.acl ?? [];
    if (json) {
      sinks.out.write(`${JSON.stringify({ ok: true, room: roomName, host: hostAddr, federated: true, acl, ...(result.warning ? { warning: result.warning } : {}) }, null, 2)}\n`);
    } else {
      for (const item of acl) {
        const annotation = roomAclAnnotation({ participant: item.participant, level: item.level, resolved: item.resolved });
        sinks.out.write(`${item.participant} ${item.level} ${annotation}\n`);
      }
      if (result.warning) sinks.err.write(`warning: ${result.warning}\n`);
    }
    return 0;
  }
  if (op === "links" || op === "link" || op === "unlink") {
    const links = result.links ?? [];
    if (json) {
      sinks.out.write(`${JSON.stringify({ ok: true, room: roomName, host: hostAddr, federated: true, links }, null, 2)}\n`);
    } else {
      for (const link of links) sinks.out.write(`${formatLink(link)}\n`);
    }
    return 0;
  }
  return fail("E_ROOM_INVALID", `unsupported federated room op: ${op}`);
}

export type { RoomAclResolved };
