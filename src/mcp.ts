/**
 * gentle-intercom-mcp: a stdio MCP server that lets non-Pi agents (Claude Code,
 * Codex, Grok Build, AGY) reach gentle-intercom.
 *
 * It depends on nothing outside this package and speaks our own broker protocol
 * (pi-intercom v1) over the local broker socket: the same `IntercomClient` the
 * Pi extension and the CLI use. No other intercom implementation is involved.
 *
 * Transport: MCP stdio (JSON-RPC 2.0, one JSON message per newline on stdin /
 * stdout). Diagnostics go to stderr so they cannot corrupt the stream.
 *
 * Limitation, by design of MCP clients: a plain MCP session is not woken by an
 * incoming message. Messages are queued while the server is running and the
 * model reads them with `intercom_pending`. Waking a host session is a separate
 * piece (a worker), not this server.
 */

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

import { randomUUID } from "node:crypto";
import { spawnBrokerIfNeeded } from "./broker/spawn.ts";
import { IntercomClient, type RoomReply } from "./broker/client.ts";
import { loadConfig } from "./config.ts";
import { resolveRoomAcl, roomAclAnnotation, roomAclGrantWarning } from "./rooms-acl.ts";
import type { Message, RoomPostInput, SessionInfo, SessionRegistration } from "./types.ts";

export const MCP_SERVER_NAME = "gentle-intercom-mcp";
export const MCP_SERVER_VERSION = "0.1.0";
export const MCP_DEFAULT_PROTOCOL_VERSION = "2024-11-05";

/** What we keep for one inbound message. */
export interface InboundRecord {
  id: string;
  from: string;
  fromId: string;
  text: string;
  timestamp: number;
  replyTo?: string;
  expectsReply?: boolean;
}

/** The slice of IntercomClient the server uses; a fake can satisfy it in tests. */
export interface McpClientPort {
  readonly sessionId: string | null;
  isConnected(): boolean;
  connect(session: SessionRegistration): Promise<void>;
  disconnect(): Promise<void>;
  listSessions(options?: { timeoutMs?: number }): Promise<SessionInfo[]>;
  send(
    to: string,
    options: { text: string; replyTo?: string; expectsReply?: boolean; noWake?: boolean },
  ): Promise<{ id: string; delivered: boolean; reason?: string }>;
  deferAsk?(messageId: string): Promise<boolean>;
  on(event: "message", handler: (from: SessionInfo, message: Message) => void): unknown;
  roomJoin?(room: string): Promise<RoomReply>;
  roomLeave?(room: string): Promise<RoomReply>;
  roomPost?(room: string, entry: RoomPostInput): Promise<RoomReply>;
  roomRead?(room: string, options?: { since?: number; limit?: number }): Promise<RoomReply>;
  roomList?(): Promise<RoomReply>;
  roomAcl?(room: string, action: "list" | "grant" | "revoke", options?: { participant?: string; level?: string }): Promise<RoomReply>;
  roomLinks?(room: string, action: "list" | "set" | "remove", options?: { from?: string; level?: string; filter?: { kinds?: string[]; topics?: string[] } }): Promise<RoomReply>;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "intercom_list",
    description: "List connected intercom sessions on this machine (name, id, status, cwd).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "intercom_status",
    description: "Show this session's intercom identity and connection status.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "intercom_send",
    description: "Send a message to another intercom session by name or session id. Fire-and-forget.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Target session name or id" },
        message: { type: "string", description: "Message text" },
        noWake: { type: "boolean", description: "Ask the receiver not to start a turn (default false)" },
      },
      required: ["to", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "intercom_ask",
    description:
      "Send a question and wait briefly for a reply. If no reply arrives the ask stays open and the answer shows up in intercom_pending later.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Target session name or id" },
        message: { type: "string", description: "Question text" },
        timeoutMs: { type: "number", description: "How long to wait for a reply (default 30000)" },
      },
      required: ["to", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "intercom_reply",
    description: "Reply to a received message that expects an answer.",
    inputSchema: {
      type: "object",
      properties: {
        replyTo: { type: "string", description: "id of the message being answered" },
        message: { type: "string", description: "Reply text" },
      },
      required: ["replyTo", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "intercom_pending",
    description: "Return inbound messages received since the last call and clear the queue (pass peek: true to keep them).",
    inputSchema: {
      type: "object",
      properties: {
        peek: { type: "boolean", description: "Do not clear the queue" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "intercom_room",
    description: "Use a persistent multi-agent room: list, join, leave, post (debate message), propose, decide, read the log (debate and decisions), or grant/revoke/acl (admin).",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["list", "join", "leave", "post", "propose", "decide", "read", "grant", "revoke", "acl", "link", "unlink", "links"], description: "Operation" },
        room: { type: "string", description: "Room name (required except for list)" },
        message: { type: "string", description: "Text for post/propose/decide" },
        topic: { type: "string", description: "Subject for propose/decide" },
        replyTo: { type: "string", description: "Room entry id this entry answers (post/decide)" },
        basis: { type: "array", items: { type: "string" }, description: "Room entry ids whose debate grounds a decision" },
        supersedes: { type: "string", description: "Decision entry id this decision replaces" },
        since: { type: "number", description: "read: only entries with seq greater than this" },
        limit: { type: "number", description: "read: maximum entries (default 50, max 200)" },
        participant: { type: "string", description: "grant/revoke: participant identity" },
        level: { type: "string", enum: ["read", "comment", "propose", "decide", "admin"], description: "grant: room level" },
        noWake: { type: "boolean", description: "post/propose/decide: do not wake members" },
        sourceRoom: { type: "string", description: "link/unlink: source room whose entries are forwarded into 'room'" },
        kinds: { type: "array", items: { type: "string" }, description: "link: only forward these entry kinds (message, proposal, decision)" },
        topics: { type: "array", items: { type: "string" }, description: "link: only forward entries with these topics" },
        viaDevice: { type: "string", description: "post/propose/decide: device attribution (entry.via.device, 1-120 chars)" },
        viaLabel: { type: "string", description: "post/propose/decide: label attribution (entry.via.label, 1-120 chars)" },
      },
      required: ["op"],
      additionalProperties: false,
    },
  },
];

interface JsonRpcError {
  code: number;
  message: string;
}

function ok(id: unknown, result: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

function fail(id: unknown, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

function textResult(text: string, isError = false): { content: Array<{ type: "text"; text: string }>; isError?: boolean } {
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

export class McpServer {
  private readonly inbox: InboundRecord[] = [];
  private readonly known = new Map<string, InboundRecord>();
  private readonly replyWaiters = new Map<string, { resolve: (record: InboundRecord) => void; timer: NodeJS.Timeout }>();
  private readonly name: string;

  constructor(private readonly client: McpClientPort, options: { name?: string } = {}) {
    this.name = options.name ?? process.env.GENTLE_INTERCOM_MCP_NAME ?? `mcp-${process.pid}`;
    this.client.on("message", (from, message) => this.recordInbound(from, message));
  }

  private recordInbound(from: SessionInfo, message: Message): void {
    const record: InboundRecord = {
      id: message.id,
      from: from.name || from.id,
      fromId: from.id,
      text: message.content?.text ?? "",
      timestamp: message.timestamp,
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.expectsReply ? { expectsReply: true } : {}),
    };
    this.known.set(record.id, record);

    // If an intercom_ask is waiting for this reply, hand it over and do not
    // also queue it: it would otherwise show up twice.
    if (message.replyTo) {
      const waiter = this.replyWaiters.get(message.replyTo);
      if (waiter) {
        this.replyWaiters.delete(message.replyTo);
        clearTimeout(waiter.timer);
        waiter.resolve(record);
        return;
      }
    }
    this.inbox.push(record);
  }

  private waitForReply(messageId: string, timeoutMs: number): Promise<InboundRecord | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.replyWaiters.delete(messageId);
        resolve(null);
      }, timeoutMs);
      timer.unref?.();
      this.replyWaiters.set(messageId, { resolve, timer });
    });
  }

  private async callTool(name: string, args: Record<string, unknown> = {}): Promise<string> {
    switch (name) {
      case "intercom_list": {
        const sessions = await this.client.listSessions();
        const lines = sessions.map((s) => {
          const self = s.id === this.client.sessionId ? " [self]" : "";
          return `- ${s.name || "(unnamed)"} (${s.id}) — ${s.status ?? "?"} — ${s.cwd}${self}`;
        });
        return lines.length > 0 ? lines.join("\n") : "No intercom sessions are connected.";
      }
      case "intercom_status": {
        const sessions = await this.client.listSessions();
        return [
          `Connected: ${this.client.isConnected() ? "yes" : "no"}`,
          `Session: ${this.name} (${this.client.sessionId ?? "unregistered"})`,
          `Active sessions: ${sessions.length}`,
          `Pending: ${this.inbox.length}`,
        ].join("\n");
      }
      case "intercom_send": {
        const to = requireString(args.to, "to");
        const message = requireString(args.message, "message");
        const result = await this.client.send(to, {
          text: message,
          ...(args.noWake === true ? { noWake: true } : {}),
        });
        return result.delivered
          ? `Sent to ${to} (${result.id}).`
          : `Not delivered to ${to}: ${result.reason ?? "unknown reason"}`;
      }
      case "intercom_ask": {
        const to = requireString(args.to, "to");
        const message = requireString(args.message, "message");
        const timeoutMs = typeof args.timeoutMs === "number" && args.timeoutMs > 0 ? args.timeoutMs : 30_000;
        const result = await this.client.send(to, { text: message, expectsReply: true });
        if (!result.delivered) {
          return `Not delivered to ${to}: ${result.reason ?? "unknown reason"}`;
        }
        const reply = await this.waitForReply(result.id, timeoutMs);
        if (reply) {
          return `Reply from ${reply.from}: ${reply.text}`;
        }
        // The host's model is not waiting any more: tell the broker the ask is deferred so the
        // recipient can ask back and the edge stays replyable until the broker's own timeout.
        const deferred = typeof this.client.deferAsk === "function"
          ? await this.client.deferAsk(result.id).catch(() => false)
          : false;
        return `No reply from ${to} within ${timeoutMs} ms. The ask (${result.id}) is still open${deferred ? " and deferred" : ""}; check intercom_pending for the answer.`;
      }
      case "intercom_reply": {
        const replyTo = requireString(args.replyTo, "replyTo");
        const message = requireString(args.message, "message");
        const original = this.known.get(replyTo);
        if (!original) {
          throw new Error(`Unknown message id "${replyTo}": call intercom_pending first to load incoming messages.`);
        }
        const result = await this.client.send(original.fromId, { text: message, replyTo });
        return result.delivered
          ? `Replied to ${original.from} (${result.id}).`
          : `Reply not delivered: ${result.reason ?? "unknown reason"}`;
      }
      case "intercom_room": {
        const op = requireString(args.op, "op").trim().toLowerCase();
        const fail = (text: string) => text;
        const roomName = typeof args.room === "string" ? args.room.trim() : "";
        const formatReply = (reply: RoomReply): string => {
          if (reply.kind === "ack") {
            return reply.ok
              ? `OK${reply.seq !== undefined ? ` (seq ${reply.seq})` : ""}${reply.entry ? ` — ${reply.entry.kind} ${reply.entry.id}` : ""}`
              : `Refused: ${reply.reason ?? "no reason"}${reply.code ? ` (${reply.code})` : ""}`;
          }
          if (reply.kind === "error") return `Failed: ${reply.reason} (${reply.code})`;
          if (reply.kind === "list") {
            return reply.rooms.length > 0
              ? reply.rooms.map((item) => `- #${item.room} (${item.members} member${item.members === 1 ? "" : "s"}, last seq ${item.lastSeq})`).join("\n")
              : "No rooms granted to this session.";
          }
          if (reply.kind === "acl") {
            return reply.acl.length > 0 ? reply.acl.map((item) => `- ${item.participant}: ${item.level}`).join("\n") : "Empty ACL.";
          }
          if (reply.kind === "links") {
            return reply.links.length > 0
              ? reply.links.map((link) => `- #${link.from} → ${link.level}${link.filter ? ` (${JSON.stringify(link.filter)})` : ""}`).join("\n")
              : "No links.";
          }
          const lines = reply.entries.map((entry) => {
            const entryVia = entry.via ? [entry.via.label, entry.via.device].filter(Boolean).join("/") : "";
            const extras = [entry.origin ? `via #${entry.origin.room}` : "", entryVia ? `via ${entryVia}` : "", entry.topic ? `topic: ${entry.topic}` : "", entry.replyTo ? `replyTo: ${entry.replyTo}` : "", entry.basis?.length ? `basis: ${entry.basis.join(", ")}` : "", entry.supersedes ? `supersedes: ${entry.supersedes}` : ""].filter(Boolean).join("; ");
            return `- #${entry.seq} [${entry.kind}] ${entry.from.name || entry.from.id}${extras ? ` (${extras})` : ""}: ${entry.text}`;
          });
          return lines.length > 0 ? `#${roomName} (last seq ${reply.nextSeq}):\n${lines.join("\n")}` : `#${roomName} has no entries in this range (last seq ${reply.nextSeq}).`;
        };
        const client = this.client;
        try {
          if (op === "list") {
            if (typeof client.roomList !== "function") return fail("This client does not support rooms.");
            return formatReply(await client.roomList());
          }
          if (!roomName) return fail("Room operations need a room name.");
          if (op === "join") {
            if (typeof client.roomJoin !== "function") return fail("This client does not support rooms.");
            return formatReply(await client.roomJoin(roomName));
          }
          if (op === "leave") {
            if (typeof client.roomLeave !== "function") return fail("This client does not support rooms.");
            return formatReply(await client.roomLeave(roomName));
          }
          if (op === "links" || op === "link" || op === "unlink") {
            if (typeof client.roomLinks !== "function") return fail("This client does not support rooms.");
            const from = typeof args.sourceRoom === "string" ? args.sourceRoom.trim() : undefined;
            if (op !== "links" && !from) return fail(`Room ${op} needs a source room.`);
            const level = typeof args.level === "string" ? args.level.trim().toLowerCase() : undefined;
            const filter = {
              ...(Array.isArray(args.kinds) && args.kinds.length > 0 ? { kinds: args.kinds.filter((item): item is string => typeof item === "string") } : {}),
              ...(Array.isArray(args.topics) && args.topics.length > 0 ? { topics: args.topics.filter((item): item is string => typeof item === "string") } : {}),
            };
            return formatReply(await client.roomLinks(roomName, op === "links" ? "list" : op === "link" ? "set" : "remove", {
              ...(from ? { from } : {}),
              ...(level ? { level } : {}),
              ...(Object.keys(filter).length > 0 ? { filter } : {}),
            }));
          }
          if (op === "acl" || op === "grant" || op === "revoke") {
            if (typeof client.roomAcl !== "function") return fail("This client does not support rooms.");
            const participant = typeof args.participant === "string" ? args.participant.trim() : undefined;
            const level = typeof args.level === "string" ? args.level.trim().toLowerCase() : undefined;
            const reply = await client.roomAcl(roomName, op === "acl" ? "list" : op, {
              ...(participant ? { participant } : {}),
              ...(level ? { level } : {}),
            });
            if (reply.kind !== "acl") return formatReply(reply);
            const roster = typeof client.listSessions === "function" ? await client.listSessions().catch(() => null) : null;
            const resolved = resolveRoomAcl(reply.acl, roster);
            const warning = op === "grant" && participant ? roomAclGrantWarning(participant, roster) : undefined;
            const lines = resolved.length > 0
              ? resolved.map((item) => `- ${item.participant}: ${item.level} ${roomAclAnnotation(item)}`).join("\n")
              : "Empty ACL.";
            return `${lines}${warning ? `\nwarning: ${warning}` : ""}`;
          }
          if (op === "read") {
            if (typeof client.roomRead !== "function") return fail("This client does not support rooms.");
            return formatReply(await client.roomRead(roomName, {
              ...(typeof args.since === "number" ? { since: args.since } : {}),
              ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
            }));
          }
          if (op === "post" || op === "propose" || op === "decide") {
            if (typeof client.roomPost !== "function") return fail("This client does not support rooms.");
            const message = requireString(args.message, "message");
            const kind = op === "post" ? "message" : op === "propose" ? "proposal" : op === "decide" ? "decision" : op;
            return formatReply(await client.roomPost(roomName, {
              entryId: randomUUID(),
              kind,
              text: message,
              ...(kind !== "message" && typeof args.topic === "string" ? { topic: args.topic } : {}),
              ...(typeof args.replyTo === "string" ? { replyTo: args.replyTo } : {}),
              ...(kind === "decision" && Array.isArray(args.basis) ? { basis: args.basis.filter((item): item is string => typeof item === "string") } : {}),
              ...(typeof args.supersedes === "string" ? { supersedes: args.supersedes } : {}),
              ...(typeof args.viaDevice === "string" || typeof args.viaLabel === "string"
                ? { via: { ...(typeof args.viaDevice === "string" ? { device: args.viaDevice } : {}), ...(typeof args.viaLabel === "string" ? { label: args.viaLabel } : {}) } }
                : {}),
              ...(args.noWake === true ? { noWake: true } : {}),
            }));
          }
          return fail("Unknown room op; use list, join, leave, post, propose, decide, read, grant, revoke, acl, link, unlink or links.");
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      }
      case "intercom_pending": {
        if (this.inbox.length === 0) {
          return "No pending messages.";
        }
        const peek = args.peek === true;
        const list = peek ? [...this.inbox] : this.inbox.splice(0, this.inbox.length);
        return list
          .map((r) => {
            const flags = r.expectsReply ? " [expectsReply]" : "";
            return `- from ${r.from} (${r.fromId}) id=${r.id}${flags}\n  ${r.text}`;
          })
          .join("\n");
      }
      default:
        throw new Error(`Unknown tool "${name}"`);
    }
  }

  /** Handle one JSON-RPC line. Returns the response line, or null for notifications. */
  async handleLine(line: string): Promise<string | null> {
    const trimmed = line.trim();
    if (!trimmed) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return fail(null, -32700, "Parse error");
    }
    if (typeof parsed !== "object" || parsed === null) {
      return fail(null, -32600, "Invalid Request");
    }
    const msg = parsed as { id?: unknown; method?: unknown; params?: unknown };
    if (typeof msg.method !== "string") {
      // A response from the client to a request we never send: ignore.
      return null;
    }
    const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
    const id = hasId ? msg.id : null;

    if (!hasId) {
      // Notification (notifications/initialized, notifications/cancelled, ...): no response.
      return null;
    }

    switch (msg.method) {
      case "initialize": {
        const params = (msg.params ?? {}) as { protocolVersion?: unknown };
        const protocolVersion =
          typeof params.protocolVersion === "string" && params.protocolVersion
            ? params.protocolVersion
            : MCP_DEFAULT_PROTOCOL_VERSION;
        return ok(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
        });
      }
      case "ping":
        return ok(id, {});
      case "tools/list":
        return ok(id, { tools: MCP_TOOLS });
      case "tools/call": {
        const params = (msg.params ?? {}) as { name?: unknown; arguments?: unknown };
        const toolName = typeof params.name === "string" ? params.name : "";
        const args =
          typeof params.arguments === "object" && params.arguments !== null
            ? (params.arguments as Record<string, unknown>)
            : {};
        try {
          const text = await this.callTool(toolName, args);
          return ok(id, textResult(text));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return ok(id, textResult(message, true));
        }
      }
      default:
        return fail(id, -32601, `Method not found: ${msg.method}`);
    }
  }
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required string argument "${name}".`);
  }
  return value;
}

function readArg(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  return argv[index + 1];
}

/**
 * Run the stdio MCP server against the gentle-intercom broker. Exits on stdin
 * EOF after disconnecting the session.
 */
export async function runMcpMain(options: {
  argv?: readonly string[];
  stdin?: Readable;
  stdout?: Writable;
  stderr?: Writable;
} = {}): Promise<number> {
  const argv = options.argv ?? process.argv.slice(2);
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const now = Date.now();
  const name = readArg(argv, "--name") ?? process.env.GENTLE_INTERCOM_MCP_NAME ?? `mcp-${process.pid}`;
  const registration: SessionRegistration = {
    cwd: process.cwd(),
    model: process.env.GENTLE_INTERCOM_MCP_MODEL ?? "mcp-client",
    pid: process.pid,
    startedAt: now,
    lastActivity: now,
    name,
    status: "idle",
  };

  const client = new IntercomClient({ roomEntries: false });
  try {
    const config = loadConfig();
    await spawnBrokerIfNeeded(config.brokerCommand, config.brokerArgs);
    await client.connect(registration);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`gentle-intercom-mcp: cannot connect to the intercom broker: ${message}\n`);
    return 1;
  }

  const server = new McpServer(client, { name });
  const rl = createInterface({ input: options.stdin ?? process.stdin });
  try {
    for await (const line of rl) {
      const response = await server.handleLine(line);
      if (response !== null) {
        stdout.write(response + "\n");
      }
    }
  } finally {
    try {
      await client.disconnect();
    } catch {
      // best effort on teardown
    }
  }
  return 0;
}
