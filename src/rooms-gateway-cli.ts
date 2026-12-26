/**
 * `room gateway-apply`: executes one federated room request envelope against the local
 * broker on behalf of the daemon-verified remote member.
 *
 * This is the host side of a daemon gateway (no Pi session): the companion daemon receives
 * the signed prompt, reads the envelope body and the verified origin from its own prefix,
 * and calls this helper. The parser, op/level table, ACL resolution and refusals are the
 * same code the Pi extension gateway uses (rooms-federation-gateway.ts), so there is one
 * implementation of the protocol.
 */
import { readFileSync } from "node:fs";
import { buildRoomEnvelope, parseRoomEnvelope, type RoomEnvelope } from "./rooms-federation.ts";
import { handleFederatedRoomRequest, type FederatedRoomGatewayClient } from "./rooms-federation-gateway.ts";
import { isSafeFederatedSessionId } from "./rooms-federated-cli.ts";
import type { RoomPostInput } from "./types.ts";

export const GATEWAY_APPLY_OP = "gateway-apply";
export const DEFAULT_GATEWAY_OPERATOR = "companion";

const FINGERPRINT_RE = /^[0-9a-fA-F]{8,64}$/;

export function isValidGatewayFingerprint(value: string): boolean {
  return FINGERPRINT_RE.test(value);
}

/** Parse `<sessionId>@fed:<fingerprint>` as the remote participant identity. */
export function parseRemoteParticipant(value: string): { fromSession: string; fingerprint: string } | null {
  const marker = "@fed:";
  const at = value.lastIndexOf(marker);
  if (at <= 0) return null;
  const fromSession = value.slice(0, at);
  const fingerprint = value.slice(at + marker.length);
  if (!isSafeFederatedSessionId(fromSession) || !isValidGatewayFingerprint(fingerprint)) return null;
  return { fromSession, fingerprint };
}

export interface GatewayApplyClient {
  sessionId?: string | null;
  listSessions(options?: { timeoutMs?: number }): Promise<Awaited<ReturnType<FederatedRoomGatewayClient["listSessions"]>>>;
  roomJoin?(room: string): Promise<Awaited<ReturnType<FederatedRoomGatewayClient["roomJoin"]>>>;
  roomRead?(room: string, options?: { since?: number; limit?: number }): Promise<Awaited<ReturnType<FederatedRoomGatewayClient["roomRead"]>>>;
  roomPost?(room: string, entry: RoomPostInput): Promise<Awaited<ReturnType<FederatedRoomGatewayClient["roomPost"]>>>;
  roomList?(): Promise<Awaited<ReturnType<FederatedRoomGatewayClient["roomList"]>>>;
  roomAcl?(room: string, action: "list" | "grant" | "revoke", options?: { participant?: string; level?: string }): Promise<Awaited<ReturnType<FederatedRoomGatewayClient["roomAcl"]>>>;
  roomLinks?(room: string, action: "list" | "set" | "remove", options?: { from?: string; level?: string; filter?: { kinds?: string[]; topics?: string[] } }): Promise<Awaited<ReturnType<FederatedRoomGatewayClient["roomLinks"]>>>;
}

export interface GatewayApplySinks {
  out: { write(chunk: string): unknown };
}

function fail(sinks: GatewayApplySinks, code: string, error: string): number {
  sinks.out.write(`${JSON.stringify({ ok: false, code, error })}\n`);
  return 1;
}

/**
 * Classify unparseable input: JSON that claims to be a room envelope is malformed
 * (`E_ROOM_INVALID`); anything else is an ordinary federated message (`E_NOT_ROOM_ENVELOPE`)
 * that the daemon should deliver to its inbox instead.
 */
function classifyUnparsed(text: string): { code: string; error: string } {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "gentleIntercomRoom" in parsed) {
        return { code: "E_ROOM_INVALID", error: "malformed room envelope" };
      }
    } catch {
      // not JSON at all: an ordinary message
    }
  }
  return { code: "E_NOT_ROOM_ENVELOPE", error: "not a room envelope" };
}

export async function runGatewayApply(
  options: { fromSession: string; fingerprint: string; envelopeFile?: string | null },
  deps: { client: GatewayApplyClient; readStdin: () => Promise<string> },
  sinks: GatewayApplySinks,
): Promise<number> {
  const client = deps.client;
  if (
    typeof client.roomJoin !== "function"
    || typeof client.roomRead !== "function"
    || typeof client.roomPost !== "function"
    || typeof client.roomList !== "function"
    || typeof client.roomAcl !== "function"
    || typeof client.roomLinks !== "function"
  ) {
    return fail(sinks, "E_ROOM_UNSUPPORTED", "this client does not support rooms");
  }

  let raw: string;
  try {
    if (options.envelopeFile) {
      raw = readFileSync(options.envelopeFile, "utf-8");
    } else {
      raw = await deps.readStdin();
    }
  } catch (error) {
    const source = options.envelopeFile ? `file ${options.envelopeFile}` : "stdin";
    return fail(sinks, "E_ROOM_INVALID", `cannot read envelope from ${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const envelope = parseRoomEnvelope(raw);
  if (!envelope) {
    const classified = classifyUnparsed(raw);
    return fail(sinks, classified.code, classified.error);
  }
  if (envelope.kind !== "request") {
    return fail(sinks, "E_ROOM_INVALID", `gateway-apply needs a request envelope, got ${envelope.kind}`);
  }
  if (typeof envelope.requestId !== "string" || envelope.requestId.length === 0) {
    return fail(sinks, "E_ROOM_INVALID", "request envelope needs a requestId");
  }

  const gatewayClient: FederatedRoomGatewayClient = {
    sessionId: client.sessionId,
    listSessions: (opts) => client.listSessions(opts),
    roomJoin: (room) => client.roomJoin!(room),
    roomRead: (room, opts) => client.roomRead!(room, opts),
    roomPost: (room, entry) => client.roomPost!(room, entry),
    roomList: () => client.roomList!(),
    roomAcl: (room, action, opts) => client.roomAcl!(room, action, opts),
    roomLinks: (room, action, opts) => client.roomLinks!(room, action, opts),
  };

  let result: RoomEnvelope | null = null;
  try {
    await handleFederatedRoomRequest(
      gatewayClient,
      envelope,
      { origin: { replySessionId: options.fromSession, fingerprintPrefix: options.fingerprint } },
      async (payload) => {
        result = payload;
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(sinks, /does not support|unsupported/i.test(message) ? "E_ROOM_UNSUPPORTED" : "E_CONNECTION", message);
  }
  if (!result) {
    return fail(sinks, "E_ROOM_INVALID", "the envelope produced no result");
  }

  // Replication targets: every federated ACL participant except the author, exactly as the
  // Pi gateway replicates a freshly written entry. Each replicate envelope is ready to send
  // from the daemon gateway session.
  const replicates: Array<{ participant: string; envelope: Record<string, unknown> }> = [];
  const written = result as RoomEnvelope;
  if (written.ok === true && written.entryResult && envelope.room) {
    try {
      const aclReply = await gatewayClient.roomAcl(envelope.room, "list");
      if (aclReply.kind === "acl") {
        const author = written.entryResult.from.id.toLowerCase();
        const seen = new Set<string>();
        for (const item of aclReply.acl) {
          const participant = item.participant;
          if (!participant.toLowerCase().includes("@fed:")) continue;
          if (participant.toLowerCase() === author) continue;
          if (seen.has(participant)) continue;
          seen.add(participant);
          replicates.push({
            participant,
            envelope: JSON.parse(buildRoomEnvelope({ kind: "replicate", room: envelope.room, entryResult: written.entryResult })) as Record<string, unknown>,
          });
        }
      }
    } catch {
      // Replication is best-effort; the result envelope is still returned.
    }
  }

  // The result and replicate envelopes carry the version marker, exactly as the Pi
  // extension sends them: consumers parse every room envelope with parseRoomEnvelope,
  // which requires gentleIntercomRoom:1.
  const resultEnvelope = JSON.parse(buildRoomEnvelope(written)) as Record<string, unknown>;
  sinks.out.write(`${JSON.stringify({ ok: true, result: resultEnvelope, replicates })}\n`);
  return 0;
}

export { buildRoomEnvelope, isSafeFederatedSessionId };
