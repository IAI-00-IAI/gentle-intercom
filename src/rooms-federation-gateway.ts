/**
 * Gateway side of federated rooms: executes a remote member's room envelope against the
 * local broker on behalf of the daemon-verified identity.
 *
 * The identity always comes from the signed prefix (`parsed.origin`), never from any field
 * of the envelope. The gateway session stays the only broker actor; it must be ACL admin of
 * the addressed room, posts carry `onBehalfOf: identity`, and ACL/link operations require
 * the remote identity to be a room admin too.
 */
import type { RoomReply } from "./broker/client.ts";
import type { SessionInfo, RoomPostInput } from "./types.ts";
import {
  federatedParticipantIdentity,
  roomLevelAtLeast,
  roomLevelFromAcl,
  type RoomEnvelope,
} from "./rooms-federation.ts";
import { resolveRoomAcl, roomAclGrantWarning } from "./rooms-acl.ts";

export interface FederatedRoomGatewayClient {
  sessionId?: string | null;
  listSessions(options?: { timeoutMs?: number }): Promise<SessionInfo[]>;
  roomJoin(room: string): Promise<RoomReply>;
  roomRead(room: string, options?: { since?: number; limit?: number }): Promise<RoomReply>;
  roomPost(room: string, entry: RoomPostInput): Promise<RoomReply>;
  roomList(): Promise<RoomReply>;
  roomAcl(room: string, action: "list" | "grant" | "revoke", options?: { participant?: string; level?: string }): Promise<RoomReply>;
  roomLinks(room: string, action: "list" | "set" | "remove", options?: { from?: string; level?: string; filter?: { kinds?: string[]; topics?: string[] } }): Promise<RoomReply>;
}

export interface FederatedRoomOrigin {
  replySessionId?: string;
  fingerprintPrefix: string;
}

export type FederatedRoomReply = (payload: RoomEnvelope) => Promise<void>;

function errorFromReply(reply: RoomReply): { code: string; reason: string } | null {
  if (reply.kind === "error") return { code: reply.code, reason: reply.reason };
  if (reply.kind === "ack" && !reply.ok) {
    return { code: reply.code ?? "E_ROOM_REFUSED", reason: reply.reason ?? "refused" };
  }
  return null;
}

export async function handleFederatedRoomRequest(
  client: FederatedRoomGatewayClient,
  envelope: RoomEnvelope,
  parsed: { origin: FederatedRoomOrigin },
  reply: FederatedRoomReply,
): Promise<void> {
  const identity = federatedParticipantIdentity(parsed.origin.replySessionId, parsed.origin.fingerprintPrefix);
  if (!identity) return;
  const requestId = envelope.requestId;
  const room = envelope.room;
  const fail = (code: string, reason: string) => reply({ kind: "result", room, requestId, ok: false, code, reason });
  const succeed = (extra: Partial<RoomEnvelope>) => reply({ kind: "result", room, requestId, ok: true, ...extra });
  try {
    const op = envelope.op ?? "join";
    if (op === "list") {
      const listReply = await client.roomList();
      if (listReply.kind !== "list") {
        const error = errorFromReply(listReply);
        await fail(error?.code ?? "E_ROOM_INTERNAL", error?.reason ?? "unexpected list reply");
        return;
      }
      const rooms: Array<{ room: string; level: NonNullable<ReturnType<typeof roomLevelFromAcl>> }> = [];
      for (const item of listReply.rooms) {
        const aclReply = await client.roomAcl(item.room, "list");
        if (aclReply.kind !== "acl") continue;
        const level = roomLevelFromAcl(aclReply.acl, identity);
        if (level && roomLevelAtLeast(level, "read")) rooms.push({ room: item.room, level });
      }
      await succeed({ rooms });
      return;
    }
    if (!room) {
      await fail("E_ROOM_INVALID", "missing room");
      return;
    }
    // Joining makes this gateway session a member: the broker fans every entry out to it.
    const joinReply = await client.roomJoin(room);
    const joinError = errorFromReply(joinReply);
    if (joinError) {
      await fail(joinError.code, joinError.reason);
      return;
    }
    const aclReply = await client.roomAcl(room, "list");
    if (aclReply.kind !== "acl") {
      const error = errorFromReply(aclReply);
      await fail(error?.code ?? "E_ROOM_FORBIDDEN", error?.reason ?? "the gateway session is not an admin of this room");
      return;
    }
    const level = roomLevelFromAcl(aclReply.acl, identity);
    const roster = async (): Promise<SessionInfo[] | null> => {
      try {
        return await client.listSessions({ timeoutMs: 2000 });
      } catch {
        return null;
      }
    };
    if (op === "join") {
      if (!roomLevelAtLeast(level, "read")) {
        await fail("E_ROOM_FORBIDDEN", `Room "${room}" is not granted to ${identity}`);
        return;
      }
      const read = await client.roomRead(room, { limit: 1 });
      await succeed({ seq: read.kind === "entries" ? read.nextSeq : 0 });
      return;
    }
    if (op === "read") {
      if (!roomLevelAtLeast(level, "read")) {
        await fail("E_ROOM_FORBIDDEN", `Room "${room}" is not granted to ${identity}`);
        return;
      }
      const read = await client.roomRead(room, {
        ...(envelope.since !== undefined ? { since: envelope.since } : {}),
        ...(envelope.limit !== undefined ? { limit: envelope.limit } : {}),
      });
      if (read.kind === "entries") {
        await succeed({ entries: read.entries, nextSeq: read.nextSeq });
      } else {
        const error = errorFromReply(read);
        await fail(error?.code ?? "E_ROOM_INTERNAL", error?.reason ?? "unexpected read reply");
      }
      return;
    }
    if (op === "acl" || op === "grant" || op === "revoke") {
      if (!roomLevelAtLeast(level, "admin")) {
        await fail("E_ROOM_FORBIDDEN", `Room "${room}" ACL needs an admin participant; ${identity} has ${level ?? "none"}`);
        return;
      }
      if (op === "acl") {
        const resolved = resolveRoomAcl(aclReply.acl, await roster());
        await succeed({ acl: resolved });
        return;
      }
      const participant = typeof envelope.participant === "string" ? envelope.participant.trim() : "";
      if (!participant) {
        await fail("E_ROOM_INVALID", `room ${op} needs a participant`);
        return;
      }
      const mutation = await client.roomAcl(room, op, {
        participant,
        ...(op === "grant" && typeof envelope.level === "string" ? { level: envelope.level } : {}),
      });
      if (mutation.kind === "acl") {
        const sessions = await roster();
        const resolved = resolveRoomAcl(mutation.acl, sessions);
        const warning = op === "grant" ? roomAclGrantWarning(participant, sessions) : undefined;
        await succeed({ acl: resolved, ...(warning ? { warning } : {}) });
        return;
      }
      const error = errorFromReply(mutation);
      await fail(error?.code ?? "E_ROOM_INTERNAL", error?.reason ?? `unexpected ${op} reply`);
      return;
    }
    if (op === "links" || op === "link" || op === "unlink") {
      if (!roomLevelAtLeast(level, "admin")) {
        await fail("E_ROOM_FORBIDDEN", `Room "${room}" links need an admin participant; ${identity} has ${level ?? "none"}`);
        return;
      }
      if (op === "links") {
        const links = await client.roomLinks(room, "list");
        if (links.kind === "links") {
          await succeed({ links: links.links });
        } else {
          const error = errorFromReply(links);
          await fail(error?.code ?? "E_ROOM_INTERNAL", error?.reason ?? "unexpected links reply");
        }
        return;
      }
      const sourceRoom = typeof envelope.sourceRoom === "string" ? envelope.sourceRoom.trim() : "";
      if (!sourceRoom) {
        await fail("E_ROOM_INVALID", `room ${op} needs a source room`);
        return;
      }
      if (op === "link" && typeof envelope.level !== "string") {
        await fail("E_ROOM_INVALID", "room link needs a level");
        return;
      }
      const links = await client.roomLinks(
        room,
        op === "link" ? "set" : "remove",
        op === "link"
          ? { from: sourceRoom, level: envelope.level, ...(envelope.filter ? { filter: envelope.filter } : {}) }
          : { from: sourceRoom },
      );
      if (links.kind === "links") {
        await succeed({ links: links.links });
      } else {
        const error = errorFromReply(links);
        await fail(error?.code ?? "E_ROOM_INTERNAL", error?.reason ?? `unexpected ${op} reply`);
      }
      return;
    }
    const kind = op === "post" ? "message" : op === "propose" ? "proposal" : op === "decide" ? "decision" : null;
    if (!kind) {
      await fail("E_ROOM_INVALID", `unsupported room op: ${String(op)}`);
      return;
    }
    const required = kind === "message" ? "comment" : kind === "proposal" ? "propose" : "decide";
    if (!roomLevelAtLeast(level, required)) {
      await fail("E_ROOM_FORBIDDEN", `Room "${room}" needs level "${required}" for ${kind}; ${identity} has ${level ?? "none"}`);
      return;
    }
    if (!envelope.entry) {
      await fail("E_ROOM_INVALID", "missing entry");
      return;
    }
    if (envelope.entry.attachments !== undefined) {
      await fail("E_ROOM_INVALID", "attachments are not supported in federated rooms yet");
      return;
    }
    const post = await client.roomPost(room, {
      ...envelope.entry,
      kind,
      onBehalfOf: identity,
    } as RoomPostInput & { onBehalfOf: string });
    if (post.kind === "ack") {
      if (post.ok) await succeed({ seq: post.seq, ...(post.entry ? { entryResult: post.entry } : {}) });
      else await fail(post.code ?? "E_ROOM_REFUSED", post.reason ?? "refused");
    } else {
      const error = errorFromReply(post);
      await fail(error?.code ?? "E_ROOM_INTERNAL", error?.reason ?? "unexpected post reply");
    }
  } catch (error) {
    await fail("E_ROOM_INTERNAL", error instanceof Error ? error.message : String(error));
  }
}
