import net from "net";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from "fs";
import { join } from "path";
import { createHash, randomUUID } from "crypto";
import { writeMessage, createMessageReader, MAX_FRAME_BYTES } from "./framing.ts";
import { isMessage, isMessageReceipt, isSessionId, isSessionRegistration, messageDeliveryFingerprint } from "./protocol.ts";
import {
  ensureIntercomRuntimeDir,
  getBrokerListenTarget,
  getBrokerPortFilePath,
  getIntercomDirPath,
  INTERCOM_DIR_MODE,
  INTERCOM_PROTOCOL_NAME,
  INTERCOM_PROTOCOL_VERSION,
  INTERCOM_RUNTIME_FILE_MODE,
  restrictIntercomRuntimeFile,
  type BrokerConnectTarget,
} from "./paths.ts";
import { getAskTimeoutMs, getBrokerIdleShutdownMs } from "../config.ts";
import { envRenamed } from "../env-compat.ts";
import { sameCwd } from "../cwd.ts";
import { ASK_DEFER_FEATURE, EXACT_SEND_FEATURE, EXTENSION_BUS_FEATURE, ROOM_LINKS_FEATURE, ROOM_LINKS_OUTGOING_FEATURE, ROOMS_FEATURE, ROOM_VIA_FEATURE, SESSION_HELD_ERROR_CODE } from "../types.ts";
import { validateRoomAttachments } from "../rooms-attachments.ts";
import type { ClientMessage, DeliveryState, SessionInfo, Message, BrokerMessage, ExtensionCapability, MessageControl, MessageReceiptStatus, RoomAclEntry, RoomEntry, RoomInfo, RoomLevel, RoomLink, RoomLinkFilter, RoomOutgoingLink, RoomVia } from "../types.ts";
import { ExtensionStateManager } from "./extension-state.ts";
import { assertNoLiveBroker } from "./runtime-claim.ts";
import { resolveHerdrLocations } from "../herdr-location.ts";

/**
 * What this broker can do, announced in `health_ok`.
 *
 * `attachments` because the envelope already carries them; `wake` because the
 * receiving side now decides per message instead of injecting unconditionally.
 * A peer that sends no list predates capabilities and is still a peer.
 */
const SELF_CAPABILITIES = ["wake", "attachments"] as const;

const INTERCOM_DIR = getIntercomDirPath();
const LISTEN_TARGET = getBrokerListenTarget();
const PID_PATH = join(INTERCOM_DIR, "broker.pid");
const PORT_PATH = getBrokerPortFilePath(INTERCOM_DIR);
const PENDING_ASKS_DIR = join(INTERCOM_DIR, "pending-asks");
const ROOMS_DIR = join(INTERCOM_DIR, "rooms");
const ROOM_NOTICES_DIR = join(INTERCOM_DIR, "room-notices");
const ROOM_NOTICE_TTL_MS = 24 * 60 * 60 * 1000;
const BROKER_STATE_ID = randomUUID();
const MAX_SESSIONS = 128;
const MAX_UNREGISTERED_CONNECTIONS = 32;
const REGISTRATION_TIMEOUT_MS = 1000;
const RATE_LIMIT_CAPACITY = 240;
const RATE_LIMIT_REFILL_PER_SECOND = 120;
const PRESENCE_HEARTBEAT_MS = 1000;
const MAX_EXTENSIONS_PER_SESSION = 32;
const MAX_EXTENSION_MESSAGE_BYTES = 16 * 1024;
const MAX_EXTENSION_STATE_BYTES = 64 * 1024;
const MESSAGE_RECEIPT_ROUTE_RETENTION_MS = 60 * 60 * 1000;
const DISCONNECTED_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAILBOX_MESSAGE_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_MAILBOX_MESSAGES = 256;
const DELIVERY_RECORD_RETENTION_MS = 60 * 60 * 1000;
const MAX_DELIVERY_RECORDS = 4096;
// Must stay below the client's 10s send timeout, so an unconfirmed send resolves as unknown instead of throwing.
const RECEIPT_TIMEOUT_MS = readPositiveIntEnv(envRenamed("GENTLE_INTERCOM_RECEIPT_TIMEOUT_MS", "PI_INTERCOM_RECEIPT_TIMEOUT_MS"), 5000, 10_000);
const RECEIPT_PROOF_STATUSES = new Set<MessageReceiptStatus>(["receiver_received", "acknowledged", "queued", "injected"]);
const LIVENESS_MISSED_INTERVALS = 3;
const LIVENESS_SWEEP_MS = readPositiveIntEnv(envRenamed("GENTLE_INTERCOM_LIVENESS_SWEEP_MS", "PI_INTERCOM_LIVENESS_SWEEP_MS"), 10_000);
const TCP_KEEPALIVE_DELAY_MS = 30_000;

function readPositiveIntEnv(raw: string | undefined, fallback: number, limit = Infinity): number {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 && value < limit ? value : fallback;
}

function serializedPayloadSize(payload: unknown): number | null {
  try {
    const json = JSON.stringify(payload);
    return json === undefined ? null : Buffer.byteLength(json, "utf8");
  } catch {
    return null;
  }
}

interface ConnectedSession {
  socket: net.Socket;
  info: SessionInfo;
  key: string;
  scopeId?: string;
  lastPresenceBroadcastAt: number;
  ownerOrder: number;
  extensions?: ExtensionCapability[];
  /** Capabilities this client advertised at register; used to avoid sending it frames it cannot parse. */
  features?: string[];
  /** Stable Pi session identity used only for live Herdr snapshot joins. This
   * is a self-asserted local-client hint, not authenticated location evidence. */
  herdrSessionPath?: string;
  acknowledgesReceipts: boolean;
  /** Heartbeat interval the client promised; absent for clients that never heartbeat. */
  livenessIntervalMs?: number;
  lastInboundAt: number;
}

/** A socket delivery whose success reply waits for the receiver's receipt. */
interface PendingReceipt {
  senderSocket: net.Socket;
  fromKey: string;
  messageId: string;
  targetSocket: net.Socket;
  scopeId?: string;
  replyTo?: string;
  demoted?: "late_reply";
  timer: NodeJS.Timeout;
}

interface DeliveryRecord {
  fingerprint: string;
  state: DeliveryState;
  demoted?: "late_reply";
  reason?: string;
  code?: string;
  retryable: boolean;
  createdAt: number;
}

interface NamespaceOwner {
  namespace: string;
  sessionKey: string;
  sessionId: string;
  socket: net.Socket;
  epoch: string;
  scopeId?: string;
}

interface ConnectionState {
  socket: net.Socket;
  tokens: number;
  lastRefillAt: number;
}

interface AskEdge {
  from: string;
  to: string;
  scopeId?: string;
  createdAt: number;
  /** A deferred ask no longer blocks the pair: the target may ask back and a reply is still accepted until expiry. */
  state: "blocking" | "deferred";
}

interface PendingAskRecord {
  askId: string;
  messageId: string;
  asker: { sessionId: string; name: string | null };
  target: { sessionId: string; name: string | null };
  question: string;
  createdAt: number;
  expiresAt: number;
}

interface MessageReceiptRoute {
  from: string;
  to: string;
  /** Set for asks, so only an ask can be answered by a late reply. Asks are never queued. */
  expectsReply?: boolean;
  createdAt: number;
}

interface DisconnectedSession {
  info: SessionInfo;
  key: string;
  scopeId?: string;
  disconnectedAt: number;
}

interface MailboxMessage {
  from: SessionInfo;
  fromKey: string;
  fromScopeId?: string;
  target: SessionInfo;
  targetKey: string;
  targetScopeId?: string;
  message: Message;
  queuedAt: number;
}

function normalizeScopeId(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error("Invalid register scopeId");
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

// Clients share this host, so a signal-0 probe tells whether a claimed pid still runs.
// EPERM means it exists under another user.
function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isRecord(error) && error.code === "EPERM";
  }
}

function sameScope(a: string | undefined, b: string | undefined): boolean {
  return a === b;
}

function scopedSessionKey(scopeId: string | undefined, sessionId: string): string {
  return JSON.stringify([scopeId ?? null, sessionId]);
}

function scopedExtensionKey(scopeId: string | undefined, namespace: string): string {
  return JSON.stringify([scopeId ?? null, namespace]);
}

function scopedExtensionStateNamespace(scopeId: string | undefined, namespace: string): string {
  if (!scopeId) {
    return namespace;
  }
  return JSON.stringify(["scope", createHash("sha256").update(scopeId).digest("hex"), namespace]);
}

function scopedPendingAskRecordPath(scopeId: string | undefined, messageId: string): string {
  if (!scopeId) {
    return pendingAskRecordPath(messageId);
  }
  const scopeHash = createHash("sha256").update(scopeId).digest("hex");
  return join(PENDING_ASKS_DIR, `${scopeHash}-${encodeURIComponent(messageId)}.json`);
}

const ROOM_LEVELS: readonly RoomLevel[] = ["read", "comment", "propose", "decide", "admin"];

function isRoomName(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);
}

function isRoomLevel(value: unknown): value is RoomLevel {
  return typeof value === "string" && (ROOM_LEVELS as readonly string[]).includes(value);
}

function roomLevelRank(level: RoomLevel): number {
  return ROOM_LEVELS.indexOf(level);
}

function isPersistedRoomEntry(value: unknown): value is RoomEntry {
  if (!isRecord(value) || !isRecord(value.from)) return false;
  return typeof value.id === "string"
    && typeof value.room === "string"
    && (value.kind === "message" || value.kind === "proposal" || value.kind === "decision")
    && typeof value.text === "string"
    && typeof value.ts === "number"
    && typeof value.seq === "number"
    && typeof value.from.id === "string";
}

function isPersistedRoomAclEntry(value: unknown): value is RoomAclEntry {
  return isRecord(value) && typeof value.participant === "string" && isRoomLevel(value.level);
}

const MAX_ROOM_HOPS = 4;

function isRoomEntryKind(value: unknown): value is RoomEntry["kind"] {
  return value === "message" || value === "proposal" || value === "decision";
}

function validateRoomLinkFilter(value: unknown): RoomLinkFilter | undefined | null {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  const filter: RoomLinkFilter = {};
  if (value.kinds !== undefined) {
    if (!Array.isArray(value.kinds) || value.kinds.length === 0 || !value.kinds.every(isRoomEntryKind)) return null;
    filter.kinds = [...value.kinds] as RoomEntry["kind"][];
  }
  if (value.topics !== undefined) {
    if (!Array.isArray(value.topics) || value.topics.length === 0 || !value.topics.every((topic) => typeof topic === "string" && topic.length > 0)) return null;
    filter.topics = [...value.topics] as string[];
  }
  return filter;
}

/** device/label: optional strings 1-64 chars, no control characters; at least one present. */
function validateRoomVia(value: unknown): RoomVia | undefined | null {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  for (const key of Object.keys(value)) {
    if (key !== "device" && key !== "label") return null;
  }
  const via: RoomVia = {};
  for (const key of ["device", "label"] as const) {
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > 120 || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
    via[key] = trimmed;
  }
  if (via.device === undefined && via.label === undefined) return null;
  return via;
}

function isPersistedRoomLink(value: unknown): value is RoomLink {
  return isRecord(value)
    && typeof value.from === "string"
    && isRoomLevel(value.level)
    && (value.filter === undefined || validateRoomLinkFilter(value.filter) !== null);
}

/** Pending inbox notice for an offline room participant (delivered on register). */
interface RoomNoticeRecord {
  identity: string;
  room: string;
  entryId: string;
  from: SessionInfo;
  message: Message;
  createdAt: number;
}

interface BrokerRoom {
  name: string;
  scopeId?: string;
  entries: RoomEntry[];
  /** Next sequence number to assign; entries carry 1..nextSeq-1. */
  nextSeq: number;
  acl: RoomAclEntry[];
  links: RoomLink[];
  /** Session keys (scope + id) that joined the room; membership is live, not persisted. */
  members: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPendingAskRecord(value: unknown): value is PendingAskRecord {
  if (!isRecord(value) || !isRecord(value.asker) || !isRecord(value.target)) {
    return false;
  }
  return typeof value.askId === "string"
    && typeof value.messageId === "string"
    && typeof value.asker.sessionId === "string"
    && (typeof value.asker.name === "string" || value.asker.name === null)
    && typeof value.target.sessionId === "string"
    && (typeof value.target.name === "string" || value.target.name === null)
    && typeof value.question === "string"
    && Number.isSafeInteger(value.createdAt)
    && Number.isSafeInteger(value.expiresAt)
    && value.expiresAt >= value.createdAt;
}

function pendingAskRecordPath(messageId: string): string {
  return join(PENDING_ASKS_DIR, `${encodeURIComponent(messageId)}.json`);
}

function ensurePendingAskRecordDir(): void {
  mkdirSync(PENDING_ASKS_DIR, { recursive: true, mode: INTERCOM_DIR_MODE });
  if (process.platform !== "win32") {
    chmodSync(PENDING_ASKS_DIR, INTERCOM_DIR_MODE);
  }
}

class IntercomBroker {
  private sessions = new Map<string, ConnectedSession>();
  private askEdges = new Map<string, AskEdge>();
  private rooms = new Map<string, BrokerRoom>();
  private messageReceiptRoutes = new Map<string, MessageReceiptRoute>();
  private disconnectedSessions = new Map<string, DisconnectedSession>();
  private mailboxMessages: MailboxMessage[] = [];
  private deliveryRecords = new Map<string, DeliveryRecord>();
  private pendingReceipts = new Map<string, PendingReceipt>();
  private connections = new Set<net.Socket>();
  private unregisteredConnections = new Set<net.Socket>();
  private server: net.Server;
  private lastLivenessSweepAt = Date.now();
  private shutdownTimer: NodeJS.Timeout | null = null;
  private readonly askTimeoutMs = getAskTimeoutMs();
  private readonly brokerIdleShutdownMs = getBrokerIdleShutdownMs();
  private namespaceOwners = new Map<string, NamespaceOwner>();
  private nextOwnerOrder = 1;
  private extensionStateManager: ExtensionStateManager;

  constructor() {
    ensureIntercomRuntimeDir(INTERCOM_DIR);
    ensurePendingAskRecordDir();
    this.prunePendingAskRecords();
    this.extensionStateManager = new ExtensionStateManager(INTERCOM_DIR);
    if (typeof LISTEN_TARGET === "string" && process.platform !== "win32") {
      try {
        unlinkSync(LISTEN_TARGET);
      } catch {
        // A clean startup has no stale socket to remove.
      }
    }
    this.server = net.createServer(this.handleConnection.bind(this));
  }

  start(): void {
    const onListening = () => {
      if (typeof LISTEN_TARGET === "string") {
        restrictIntercomRuntimeFile(LISTEN_TARGET);
      } else {
        const address = this.server.address();
        if (!address || typeof address === "string") {
          throw new Error("Intercom TCP broker started without a TCP address");
        }
        const endpoint: BrokerConnectTarget = {
          transport: "tcp",
          host: LISTEN_TARGET.host,
          port: address.port,
          stateId: BROKER_STATE_ID,
        };
        writeFileSync(PORT_PATH, `${JSON.stringify(endpoint)}\n`, { mode: INTERCOM_RUNTIME_FILE_MODE });
        restrictIntercomRuntimeFile(PORT_PATH);
      }
      writeFileSync(PID_PATH, String(process.pid), { mode: INTERCOM_RUNTIME_FILE_MODE });
      restrictIntercomRuntimeFile(PID_PATH);
      console.log(`Intercom broker started (pid: ${process.pid})`);
    };

    if (typeof LISTEN_TARGET === "string") {
      this.server.listen(LISTEN_TARGET, onListening);
    } else {
      this.server.listen({ host: LISTEN_TARGET.host, port: LISTEN_TARGET.port }, onListening);
    }
    process.on("SIGTERM", () => this.shutdown());
    process.on("SIGINT", () => this.shutdown());
    setInterval(() => this.evictSilentSessions(), LIVENESS_SWEEP_MS).unref();
  }

  // Local pipes/Unix sockets close when their owning process exits. Silence on an
  // open socket only means the client's event loop may be busy (e.g. synchronous
  // tools), not that it died. Keep heartbeat eviction only for TCP, where a dead
  // peer can leave a half-open connection; socket close/error handles local cleanup.
  private evictSilentSessions(): void {
    if (typeof LISTEN_TARGET === "string") return;
    const now = Date.now();
    const sinceLastSweepMs = now - this.lastLivenessSweepAt;
    this.lastLivenessSweepAt = now;
    // A sweep this late means the broker itself was paused (system sleep suspends the
    // broker and its clients together); a missed tick plus 1s covers ordinary timer lag.
    if (sinceLastSweepMs > 2 * LIVENESS_SWEEP_MS + 1000) {
      for (const session of this.sessions.values()) session.lastInboundAt = now;
      return;
    }
    for (const session of this.sessions.values()) {
      if (session.livenessIntervalMs === undefined) continue;
      const silentMs = now - session.lastInboundAt;
      if (silentMs <= session.livenessIntervalMs * LIVENESS_MISSED_INTERVALS) continue;
      console.log(`Dropping session ${session.info.id}: no heartbeat for ${silentMs}ms`);
      session.socket.destroy();
    }
  }

  private handleConnection(socket: net.Socket): void {
    this.connections.add(socket);
    // Lets the OS notice a dead peer on the TCP transport; pipes and Unix sockets ignore it.
    socket.setKeepAlive(true, TCP_KEEPALIVE_DELAY_MS);
    let sessionKey: string | null = null;
    let registrationTimeout: NodeJS.Timeout | null = null;
    const armRegistrationTimeout = () => {
      if (registrationTimeout) {
        clearTimeout(registrationTimeout);
      }
      this.unregisteredConnections.delete(socket);
      this.unregisteredConnections.add(socket);
      this.evictOldestUnregisteredConnections(socket);
      registrationTimeout = setTimeout(() => {
        if (!sessionKey) {
          socket.destroy();
        }
      }, REGISTRATION_TIMEOUT_MS);
      registrationTimeout.unref?.();
    };
    const clearRegistrationTimeout = () => {
      if (registrationTimeout) {
        clearTimeout(registrationTimeout);
        registrationTimeout = null;
      }
      this.unregisteredConnections.delete(socket);
    };
    armRegistrationTimeout();
    const connection: ConnectionState = {
      socket,
      tokens: RATE_LIMIT_CAPACITY,
      lastRefillAt: Date.now(),
    };

    const reader = createMessageReader((msg) => {
      if (!this.consumeToken(connection)) {
        writeMessage(socket, { type: "error", error: "Intercom broker rate limit exceeded" });
        socket.destroy(new Error("Intercom broker rate limit exceeded"));
        return;
      }
      const session = sessionKey ? this.sessions.get(sessionKey) : undefined;
      if (session?.socket === socket) session.lastInboundAt = Date.now();
      this.handleMessage(socket, msg, sessionKey, (id) => {
        sessionKey = id;
        if (id) {
          clearRegistrationTimeout();
        } else {
          armRegistrationTimeout();
        }
      });
    }, (error) => {
      socket.destroy(error);
    });

    socket.on("data", reader);

    socket.on("close", () => {
      clearRegistrationTimeout();
      this.connections.delete(socket);
      this.settlePendingReceiptsForSocket(socket);
      if (sessionKey) {
        const existing = this.sessions.get(sessionKey);
        if (existing?.socket === socket) {
          this.rememberDisconnectedSession(existing);
          this.sessions.delete(sessionKey);
          this.clearMessageReceiptRoutesForSession(sessionKey);
          this.broadcast({ type: "session_left", sessionId: existing.info.id }, sessionKey, existing.scopeId);
          this.recomputeNamespaceOwners();
          this.scheduleShutdownCheck();
        }
      }
    });

    socket.on("error", (error) => {
      console.error("Socket error:", error);
    });
  }

  private evictOldestUnregisteredConnections(currentSocket: net.Socket): void {
    while (this.unregisteredConnections.size > MAX_UNREGISTERED_CONNECTIONS) {
      const [oldest] = this.unregisteredConnections;
      if (!oldest) {
        return;
      }
      if (oldest === currentSocket && this.unregisteredConnections.size === 1) {
        return;
      }
      this.unregisteredConnections.delete(oldest);
      oldest.destroy();
    }
  }

  private consumeToken(connection: ConnectionState, now = Date.now()): boolean {
    const elapsedMs = now - connection.lastRefillAt;
    if (elapsedMs > 0) {
      connection.tokens = Math.min(
        RATE_LIMIT_CAPACITY,
        connection.tokens + elapsedMs * RATE_LIMIT_REFILL_PER_SECOND / 1000,
      );
      connection.lastRefillAt = now;
    }
    if (connection.tokens < 1) {
      return false;
    }
    connection.tokens -= 1;
    return true;
  }

  private scheduleShutdownCheck(delayMs = this.brokerIdleShutdownMs): void {
    if (this.shutdownTimer) return;

    this.shutdownTimer = setTimeout(() => {
      this.shutdownTimer = null;
      if (this.sessions.size > 0) return;
      const now = Date.now();
      this.pruneMailboxMessages(now);
      // Queued mail keeps the broker up until it is delivered or expires; recheck at the next expiry.
      if (this.mailboxMessages.length > 0) {
        const oldestQueuedAt = Math.min(...this.mailboxMessages.map(entry => entry.queuedAt));
        this.scheduleShutdownCheck(Math.max(oldestQueuedAt + MAILBOX_MESSAGE_RETENTION_MS - now + 1, 1000));
        return;
      }
      console.log("No sessions connected, shutting down");
      this.shutdown();
    }, delayMs);
  }

  private handleMessage(
    socket: net.Socket,
    msg: unknown,
    currentKey: string | null,
    setKey: (key: string | null) => void,
  ): void {
    if (typeof msg !== "object" || msg === null || !("type" in msg) || typeof msg.type !== "string") {
      throw new Error("Invalid client message");
    }

    const clientMessage = msg as { type: string } & Record<string, unknown>;
    const requiresEndpointAuth = typeof LISTEN_TARGET !== "string";
    const hasEndpointAuth = clientMessage.stateId === BROKER_STATE_ID;

    if (clientMessage.type === "health") {
      if (typeof clientMessage.requestId !== "string") {
        throw new Error("Invalid health message");
      }
      if (requiresEndpointAuth && !hasEndpointAuth) {
        throw new Error("Invalid intercom TCP endpoint credentials");
      }
      writeMessage(socket, {
        type: "health_ok",
        requestId: clientMessage.requestId,
        protocol: INTERCOM_PROTOCOL_NAME,
        version: INTERCOM_PROTOCOL_VERSION,
          // Announced, not required: a peer that sends no list predates capabilities
          // and is still a peer. What the pair may then do is negotiated, not assumed.
          capabilities: SELF_CAPABILITIES,
      });
      return;
    }

    if (requiresEndpointAuth && clientMessage.type === "register" && !hasEndpointAuth) {
      throw new Error("Invalid intercom TCP endpoint credentials");
    }

    if (currentKey === null && clientMessage.type !== "register") {
      throw new Error(`Received ${clientMessage.type} before register`);
    }

    switch (clientMessage.type) {
      case "register": {
        if (!isSessionRegistration(clientMessage.session)) {
          throw new Error("Invalid register message");
        }

        if (currentKey) {
          throw new Error("Received duplicate register message");
        }
        
        let id: string = randomUUID();
        if (clientMessage.sessionId !== undefined) {
          if (!isSessionId(clientMessage.sessionId)) {
            throw new Error("Invalid register sessionId");
          }
          id = clientMessage.sessionId;
        }
        const scopeId = normalizeScopeId(clientMessage.scopeId);
        const key = scopedSessionKey(scopeId, id);
        const session = clientMessage.session;
        const clientFeatures = clientMessage.features;
        if (clientFeatures !== undefined && (!Array.isArray(clientFeatures) || !clientFeatures.every((feature) => typeof feature === "string"))) {
          throw new Error("Invalid register features field");
        }
        const extensions = session.extensions;
        if (extensions !== undefined) {
          if (!Array.isArray(extensions) || extensions.length > MAX_EXTENSIONS_PER_SESSION) {
            throw new Error(`Invalid extensions field (maximum ${MAX_EXTENSIONS_PER_SESSION})`);
          }
          for (const extension of extensions) {
            if (!this.validateExtensionCapability(extension)) {
              throw new Error(`Invalid extension capability: ${JSON.stringify(extension)}`);
            }
          }
        }

        this.pruneDisconnectedSessions();
        this.pruneMailboxMessages();
        const previous = this.sessions.get(key);
        if (!previous && this.sessions.size >= MAX_SESSIONS) {
          writeMessage(socket, { type: "error", error: "Too many registered intercom sessions" });
          socket.destroy();
          break;
        }
        if (previous && previous.info.pid !== session.pid && isProcessAlive(previous.info.pid)) {
          // Another live process holds this id. Keep it; handing the id over makes the
          // two processes evict each other on every reconnect (#155).
          const holder = previous.info;
          writeMessage(socket, {
            type: "error",
            code: SESSION_HELD_ERROR_CODE,
            error: `Intercom session ${id} is held by live process ${holder.pid} in ${holder.cwd}`,
            holder: { pid: holder.pid, cwd: holder.cwd, ...(holder.name !== undefined ? { name: holder.name } : {}) },
          });
          socket.end();
          break;
        }
        if (previous) {
          this.clearMessageReceiptRoutesForSession(key);
          previous.socket.end();
        }
        setKey(key);
        const info: SessionInfo = {
          id,
          endpointEpoch: randomUUID(),
          ...(session.name !== undefined ? { name: session.name } : {}),
          ...(session.runtimeFallbackAlias !== undefined ? { runtimeFallbackAlias: session.runtimeFallbackAlias } : {}),
          cwd: session.cwd,
          model: session.model,
          pid: session.pid,
          startedAt: session.startedAt,
          lastActivity: session.lastActivity,
          ...(session.status !== undefined ? { status: session.status } : {}),
          ...(session.tmuxPane !== undefined ? { tmuxPane: session.tmuxPane } : {}),
          ...(session.herdrPaneId !== undefined ? { herdrPaneId: session.herdrPaneId } : {}),
          ...(session.herdrTerminalId !== undefined ? { herdrTerminalId: session.herdrTerminalId } : {}),
          trustedLocal: typeof LISTEN_TARGET === "string" && process.platform !== "win32",
        };

        const connectedSession: ConnectedSession = {
          socket,
          info,
          key,
          ...(scopeId ? { scopeId } : {}),
          lastPresenceBroadcastAt: Date.now(),
          ownerOrder: previous?.ownerOrder ?? this.nextOwnerOrder++,
          extensions,
          ...(clientFeatures !== undefined ? { features: [...clientFeatures] } : {}),
          ...(session.herdrSessionPath ? { herdrSessionPath: session.herdrSessionPath } : {}),
          acknowledgesReceipts: session.acknowledgesReceipts === true,
          ...(session.livenessIntervalMs !== undefined ? { livenessIntervalMs: session.livenessIntervalMs } : {}),
          lastInboundAt: Date.now(),
        };
        this.sessions.set(key, connectedSession);
        this.disconnectedSessions.delete(key);
        
        if (this.shutdownTimer) {
          clearTimeout(this.shutdownTimer);
          this.shutdownTimer = null;
        }

        // This must be the first broker message. Older clients ignore the
        // additive features field; newer clients use it to avoid sending
        // extension operations to an older broker.
        writeMessage(socket, {
          type: "registered",
          sessionId: id,
          features: [EXTENSION_BUS_FEATURE, EXACT_SEND_FEATURE, ASK_DEFER_FEATURE, ROOMS_FEATURE, ROOM_LINKS_FEATURE, ROOM_VIA_FEATURE, ROOM_LINKS_OUTGOING_FEATURE],
        });
        this.broadcast({ type: "session_joined", session: info }, key, scopeId);

        this.recomputeNamespaceOwners();
        this.flushMailboxForSession(connectedSession);
        this.flushRoomNotices(connectedSession);

        if (extensions) {
          for (const ext of extensions) {
            const owner = this.namespaceOwners.get(scopedExtensionKey(scopeId, ext.namespace));
            writeMessage(socket, {
              type: "extension_owner",
              namespace: ext.namespace,
              ...(owner ? { ownerId: owner.sessionId, ownerEpoch: owner.epoch } : {}),
            });
            const state = this.extensionStateManager.loadState(scopedExtensionStateNamespace(scopeId, ext.namespace));
            if (state) {
              writeMessage(socket, {
                type: "extension_state",
                namespace: ext.namespace,
                revision: state.revision,
                payload: state.payload,
              });
            }
          }
        }
        break;
      }

      case "unregister": {
        if (!currentKey) {
          throw new Error("Received unregister before register");
        }
        const existing = this.sessions.get(currentKey);
        if (existing?.socket === socket) {
          this.rememberDisconnectedSession(existing);
          this.sessions.delete(currentKey);
          this.clearMessageReceiptRoutesForSession(currentKey);
          this.broadcast({ type: "session_left", sessionId: existing.info.id }, currentKey, existing.scopeId);
          this.recomputeNamespaceOwners();
          this.scheduleShutdownCheck();
        }
        setKey(null);
        break;
      }

      case "extension_capabilities_update": {
        if (!currentKey) {
          throw new Error("Received extension_capabilities_update before register");
        }
        const session = this.sessions.get(currentKey);
        if (!session || session.socket !== socket) {
          throw new Error("Extension capability session not found");
        }
        const extensions = clientMessage.extensions;
        if (!Array.isArray(extensions) || extensions.length > MAX_EXTENSIONS_PER_SESSION) {
          throw new Error(`Invalid extensions field (maximum ${MAX_EXTENSIONS_PER_SESSION})`);
        }
        for (const extension of extensions) {
          if (!this.validateExtensionCapability(extension)) {
            throw new Error(`Invalid extension capability: ${JSON.stringify(extension)}`);
          }
        }
        session.extensions = extensions;
        this.recomputeNamespaceOwners();
        for (const extension of extensions) {
          const owner = this.namespaceOwners.get(scopedExtensionKey(session.scopeId, extension.namespace));
          writeMessage(socket, {
            type: "extension_owner",
            namespace: extension.namespace,
            ...(owner ? { ownerId: owner.sessionId, ownerEpoch: owner.epoch } : {}),
          });
          const state = this.extensionStateManager.loadState(scopedExtensionStateNamespace(session.scopeId, extension.namespace));
          if (state) {
            writeMessage(socket, {
              type: "extension_state",
              namespace: extension.namespace,
              revision: state.revision,
              payload: state.payload,
            });
          }
        }
        break;
      }

      case "list": {
        if (typeof clientMessage.requestId !== "string") {
          throw new Error("Invalid list message");
        }

        const requester = currentKey ? this.sessions.get(currentKey) : undefined;
        if (!requester || requester.socket !== socket) {
          throw new Error("List session not found");
        }
        const sessions = Array.from(this.sessions.values())
          .filter(session => sameScope(session.scopeId, requester.scopeId))
          .map(s => s.info);
        const requestId = clientMessage.requestId;
        // Resolve all hosted panes from one bounded live snapshot. Never retain
        // the result: moved panes must be re-resolved by the next list request.
        const herdrSessionPaths = new Map(
          Array.from(this.sessions.values())
            .filter(session => sameScope(session.scopeId, requester.scopeId) && session.herdrSessionPath)
            .map(session => [session.info.id, session.herdrSessionPath!] as const),
        );
        void resolveHerdrLocations(sessions, { sessionPaths: herdrSessionPaths })
          .then((resolvedSessions) => writeMessage(socket, { type: "sessions", requestId, sessions: resolvedSessions }))
          .catch((cause) => {
            const detail = cause instanceof Error ? cause.message : String(cause);
            const fallback = sessions.map((session) => {
              const paneId = session.herdrPaneId ?? session.herdrTerminalId;
              return {
                ...session,
                herdrLocation: paneId
                  ? { status: "unavailable" as const, paneId, reason: "command_failed" as const, detail }
                  : { status: "not_hosted" as const },
              };
            });
            writeMessage(socket, { type: "sessions", requestId, sessions: fallback });
          });
        break;
      }

      case "send": {
        if (!currentKey) {
          throw new Error("Received send before register");
        }
        const message = clientMessage.message;
        const messageId = isMessage(message) ? message.id : "unknown";

        if (typeof clientMessage.to !== "string" || !isMessage(message)) {
          this.writeDeliveryFailure(socket, messageId, "Invalid message format", "E_INVALID_MESSAGE");
          break;
        }
        // lateReplyTo is broker-owned: only a late reply demoted below carries it.
        delete message.lateReplyTo;
        const fromSession = this.sessions.get(currentKey);
        if (!fromSession || fromSession.socket !== socket) {
          this.writeDeliveryFailure(socket, message.id, "Sender session not found", "E_SENDER_NOT_FOUND");
          break;
        }

        const brokerReceivedAt = Date.now();
        this.pruneAskEdges();
        this.pruneMessageReceiptRoutes(brokerReceivedAt);
        const replyEdge = message.replyTo ? this.askEdges.get(message.replyTo) : undefined;

        const hasTargetId = clientMessage.targetId !== undefined;
        const hasTargetEpoch = clientMessage.targetEpoch !== undefined;
        if (
          hasTargetId !== hasTargetEpoch
          || (hasTargetId && (typeof clientMessage.targetId !== "string" || clientMessage.targetId.length === 0))
          || (hasTargetEpoch && (typeof clientMessage.targetEpoch !== "string" || clientMessage.targetEpoch.length === 0))
        ) {
          this.writeDeliveryFailure(socket, message.id, "Exact target requires an id and endpoint epoch", "E_INVALID_TARGET");
          break;
        }
        // An exact ID of a disconnected session wins over a live name or ID
        // prefix, including a live session the client pinned: the client cannot
        // see disconnected sessions.
        const disconnectedTargets = this.findDisconnectedSessions(clientMessage.to, fromSession.scopeId);
        const disconnectedExact = disconnectedTargets.some((session) => session.info.id === clientMessage.to);
        if (hasTargetId && hasTargetEpoch && !disconnectedExact) {
          const targetId = clientMessage.targetId as string;
          const targetEpoch = clientMessage.targetEpoch as string;
          const fingerprint = messageDeliveryFingerprint(message, targetId);
          if (this.replayOrReject(socket, currentKey, message.id, fingerprint)) {
            break;
          }
          const exactTarget = this.sessions.get(scopedSessionKey(fromSession.scopeId, targetId));
          if (!exactTarget) {
            this.recordDelivery(currentKey, message.id, fingerprint, "failed", "Session not found", "E_TARGET_NOT_FOUND");
            this.writeDeliveryFailure(socket, message.id, "Session not found", "E_TARGET_NOT_FOUND");
            break;
          }
          if (exactTarget.info.endpointEpoch !== targetEpoch) {
            this.recordDelivery(currentKey, message.id, fingerprint, "failed", "Target endpoint changed before delivery", "E_TARGET_REBOUND", true);
            this.writeDeliveryFailure(socket, message.id, "Target endpoint changed before delivery", "E_TARGET_REBOUND", true);
            break;
          }
          clientMessage.to = targetId;
        }

        const targets = disconnectedExact ? [] : this.findSessions(clientMessage.to, fromSession.scopeId);
        if (targets.length === 1) {
          const target = targets[0];
          const fingerprint = messageDeliveryFingerprint(message, target.info.id);
          if (this.replayOrReject(socket, currentKey, message.id, fingerprint)) {
            break;
          }
          if (message.replyTo && !replyEdge && !this.demoteLateReply(message, currentKey, target.key)) {
            this.writeDeliveryFailure(socket, message.id, "Reply target does not match a pending ask", "E_REPLY_TARGET");
            break;
          }
          if (message.supersedes) {
            const supersededRoute = this.messageReceiptRoutes.get(message.supersedes);
            if (!supersededRoute || supersededRoute.from !== currentKey || supersededRoute.to !== target.key) {
              this.writeDeliveryFailure(socket, message.id, "Supersede target does not match a previous message from this sender to this receiver", "E_SUPERSEDE_TARGET");
              break;
            }
          }
          if (replyEdge && (replyEdge.to !== currentKey || replyEdge.from !== target.key)) {
            this.writeDeliveryFailure(socket, message.id, "Reply target does not match the pending ask", "E_REPLY_TARGET");
            break;
          }
          if (message.expectsReply) {
            const reverseEdge = Array.from(this.askEdges.entries()).find(([edgeMessageId, edge]) => edgeMessageId !== message.replyTo && edge.from === target.key && edge.to === currentKey && edge.state === "blocking");
            if (reverseEdge) {
              this.writeDeliveryFailure(socket, message.id, "Mutual ask refused: target session is already waiting for a reply from this session. Answer its pending ask with reply; a question can go in that reply.", "E_MUTUAL_ASK");
              break;
            }
            // An ask to a session that is working is refused here, at the moment it is made,
            // instead of being accepted and dying of old age. Measured 2026-12-11: a question to
            // a busy session waited out its own timeout while the receiver was in a turn, and the
            // answer arrived to a closed ask. A refusal that can be read beats a timeout that
            // says nothing.
            const targetStatus = target.info.status;
            if (targetStatus !== undefined && targetStatus !== "idle") {
              this.writeDeliveryFailure(
                socket,
                message.id,
                `Ask refused: "${target.info.name ?? target.key}" is busy (${targetStatus}). ` +
                  `A question would expire before it could be read. Send it without expecting a ` +
                  `reply, or ask again when that session is idle.`,
                "E_TARGET_BUSY",
              );
              break;
            }
            this.writePendingAskRecord(message, fromSession, target.info, brokerReceivedAt);
            this.askEdges.set(message.id, {
              from: currentKey,
              to: target.key,
              ...(fromSession.scopeId ? { scopeId: fromSession.scopeId } : {}),
              createdAt: brokerReceivedAt,
              state: "blocking",
            });
          }
          const deliveredMessage: Message = {
            ...message,
            brokerReceivedAt,
            brokerDeliveredAt: Date.now(),
          };
          if (message.supersedes) {
            const control: MessageControl = {
              action: "supersede",
              messageId: message.supersedes,
              supersededBy: message.id,
              timestamp: Date.now(),
            };
            writeMessage(target.socket, {
              type: "message_control",
              from: fromSession.info,
              control,
            });
            this.updateDeliveryRecord(currentKey, message.supersedes, "failed", `Superseded by ${message.id}`, "E_DELIVERY_SUPERSEDED");
          }
          this.messageReceiptRoutes.set(message.id, { from: currentKey, to: target.key, ...(message.expectsReply ? { expectsReply: true } : {}), createdAt: brokerReceivedAt });
          writeMessage(target.socket, {
            type: "message",
            from: fromSession.info,
            message: deliveredMessage,
          });
          this.completeSocketDelivery(socket, currentKey, fromSession.scopeId, target, message, fingerprint);
          break;
        }

        if (targets.length > 1) {
          this.writeDeliveryFailure(socket, message.id, `Multiple sessions named \"${clientMessage.to}\" are connected. Use the session ID instead.`, "E_AMBIGUOUS_TARGET");
          break;
        }

        if (disconnectedTargets.length === 1) {
          const disconnectedTarget = disconnectedTargets[0]!;
          const target = disconnectedTarget.info;
          const fingerprint = messageDeliveryFingerprint(message, target.id);
          if (this.replayOrReject(socket, currentKey, message.id, fingerprint)) {
            break;
          }
          // No late-reply demotion here: a disconnected session's receipt routes are cleared.
          if (message.replyTo && !replyEdge) {
            this.writeDeliveryFailure(socket, message.id, "Reply target does not match a pending ask", "E_REPLY_TARGET");
            break;
          }
          if (message.supersedes) {
            this.writeDeliveryFailure(socket, message.id, "Supersede target is not connected", "E_SUPERSEDE_TARGET");
            break;
          }
          if (replyEdge && (replyEdge.to !== currentKey || replyEdge.from !== disconnectedTarget.key)) {
            this.writeDeliveryFailure(socket, message.id, "Reply target does not match the pending ask", "E_REPLY_TARGET");
            break;
          }
          if (message.expectsReply) {
            this.writeDeliveryFailure(socket, message.id, "Target session is not currently connected; blocking asks are not queued", "E_TARGET_DISCONNECTED");
            break;
          }
          const liveMailboxTarget = this.findUniqueLiveSessionForDisconnectedSession(disconnectedTarget, currentKey);
          if (liveMailboxTarget) {
            const deliveredMessage: Message = {
              ...message,
              brokerReceivedAt,
              brokerDeliveredAt: Date.now(),
            };
            this.messageReceiptRoutes.set(message.id, { from: currentKey, to: liveMailboxTarget.key, createdAt: brokerReceivedAt });
            writeMessage(liveMailboxTarget.socket, {
              type: "message",
              from: fromSession.info,
              message: deliveredMessage,
            });
            this.completeSocketDelivery(socket, currentKey, fromSession.scopeId, liveMailboxTarget, message, fingerprint);
            break;
          }
          this.queueMailboxMessage(fromSession, disconnectedTarget, message, brokerReceivedAt);
          this.releaseReplyEdge(message.replyTo, fromSession.scopeId);
          this.recordDelivery(currentKey, message.id, fingerprint, "queued");
          this.writeDeliverySuccess(socket, message.id, "queued");
          break;
        }

        if (disconnectedTargets.length > 1) {
          this.writeDeliveryFailure(socket, message.id, `Multiple disconnected sessions named \"${clientMessage.to}\" can receive queued mail. Use the session ID instead.`, "E_AMBIGUOUS_TARGET");
          break;
        }

        this.writeDeliveryFailure(socket, message.id, "Session not found", "E_TARGET_NOT_FOUND");
        break;
      }

      case "message_receipt": {
        if (!currentKey) {
          throw new Error("Received message_receipt before register");
        }
        if (!isMessageReceipt(clientMessage.receipt)) {
          throw new Error("Invalid message_receipt message");
        }
        this.pruneMessageReceiptRoutes();
        const route = this.messageReceiptRoutes.get(clientMessage.receipt.messageId);
        const receiver = this.sessions.get(currentKey);
        const sender = route ? this.sessions.get(route.from) : undefined;
        if (route?.to === currentKey && receiver?.socket === socket && RECEIPT_PROOF_STATUSES.has(clientMessage.receipt.status)) {
          this.confirmPendingReceipt(this.deliveryRecordKey(route.from, clientMessage.receipt.messageId), socket);
        } else if (route?.to === currentKey && receiver?.socket === socket && clientMessage.receipt.status === "expired") {
          this.rejectPendingReceipt(this.deliveryRecordKey(route.from, clientMessage.receipt.messageId), socket, clientMessage.receipt.detail ?? "Receiver refused the message");
        }
        if (route?.to === currentKey && receiver?.socket === socket && sender) {
          writeMessage(sender.socket, {
            type: "message_receipt",
            from: receiver.info,
            receipt: clientMessage.receipt,
          });
        }
        break;
      }

      case "cancel_message": {
        if (!currentKey) {
          throw new Error("Received cancel_message before register");
        }
        if (typeof clientMessage.messageId !== "string") {
          throw new Error("Invalid cancel_message message");
        }
        this.pruneMessageReceiptRoutes();
        this.pruneMailboxMessages();
        const sender = this.sessions.get(currentKey);
        const queuedIndex = this.mailboxMessages.findIndex(entry => entry.message.id === clientMessage.messageId && entry.fromKey === currentKey);
        if (queuedIndex >= 0 && sender?.socket === socket) {
          this.mailboxMessages.splice(queuedIndex, 1);
          this.updateDeliveryRecord(currentKey, clientMessage.messageId, "failed", "Sender cancelled the queued delivery", "E_DELIVERY_CANCELLED");
          const edge = this.askEdges.get(clientMessage.messageId);
          if (edge?.from === currentKey) {
            this.askEdges.delete(clientMessage.messageId);
            this.removePendingAskRecord(clientMessage.messageId, sender.scopeId);
          }
          writeMessage(socket, { type: "delivered", messageId: clientMessage.messageId });
          break;
        }
        const route = this.messageReceiptRoutes.get(clientMessage.messageId);
        const receiver = route ? this.sessions.get(route.to) : undefined;
        if (route?.from !== currentKey || sender?.socket !== socket || !receiver) {
          writeMessage(socket, {
            type: "delivery_failed",
            messageId: clientMessage.messageId,
            reason: "Message cannot be cancelled by this session",
          });
          break;
        }
        writeMessage(receiver.socket, {
          type: "message_control",
          from: sender.info,
          control: {
            action: "cancel",
            messageId: clientMessage.messageId,
            timestamp: Date.now(),
          },
        });
        const edge = this.askEdges.get(clientMessage.messageId);
        if (edge?.from === currentKey) {
          this.askEdges.delete(clientMessage.messageId);
          this.removePendingAskRecord(clientMessage.messageId, sender.scopeId);
        }
        this.updateDeliveryRecord(currentKey, clientMessage.messageId, "failed", "Sender cancelled the delivery", "E_DELIVERY_CANCELLED");
        writeMessage(socket, { type: "delivered", messageId: clientMessage.messageId });
        break;
      }

      case "cancel_ask": {
        if (!currentKey) {
          throw new Error("Received cancel_ask before register");
        }
        if (typeof clientMessage.messageId !== "string") {
          throw new Error("Invalid cancel_ask message");
        }
        const session = this.sessions.get(currentKey);
        const edge = this.askEdges.get(clientMessage.messageId);
        if (session?.socket === socket && edge?.from === currentKey) {
          this.askEdges.delete(clientMessage.messageId);
          this.removePendingAskRecord(clientMessage.messageId, session.scopeId);
        }
        break;
      }

      case "defer_ask": {
        if (!currentKey) {
          throw new Error("Received defer_ask before register");
        }
        if (
          typeof clientMessage.messageId !== "string"
          || clientMessage.messageId.length === 0
          || typeof clientMessage.requestId !== "string"
          || clientMessage.requestId.length === 0
        ) {
          throw new Error("Invalid defer_ask message");
        }
        const session = this.sessions.get(currentKey);
        const edge = this.askEdges.get(clientMessage.messageId);
        let applied = false;
        if (session?.socket === socket && edge?.from === currentKey && edge.state === "blocking") {
          edge.state = "deferred";
          applied = true;
          const target = this.sessions.get(edge.to);
          // Only a client that advertised ask-defer can parse the frame; an older
          // client treats an unknown broker message as a protocol error and dies.
          if (target?.features?.includes(ASK_DEFER_FEATURE)) {
            writeMessage(target.socket, {
              type: "ask_deferred",
              messageId: clientMessage.messageId,
              fromSessionId: session.info.id,
            });
          }
        }
        writeMessage(socket, {
          type: "ask_control_result",
          requestId: clientMessage.requestId,
          action: "defer",
          messageId: clientMessage.messageId,
          applied,
        });
        break;
      }

      case "presence": {
        if (!currentKey) {
          throw new Error("Received presence before register");
        }
        const session = this.sessions.get(currentKey);
        if (session?.socket === socket) {
          let changed = false;
          if (clientMessage.name !== undefined) {
            if (typeof clientMessage.name !== "string") {
              throw new Error("Invalid presence name");
            }
            if (session.info.name !== clientMessage.name) {
              session.info.name = clientMessage.name;
              changed = true;
            }
          }
          if (clientMessage.runtimeFallbackAlias !== undefined) {
            if (typeof clientMessage.runtimeFallbackAlias !== "boolean") {
              throw new Error("Invalid presence runtimeFallbackAlias");
            }
            if (session.info.runtimeFallbackAlias !== clientMessage.runtimeFallbackAlias) {
              session.info.runtimeFallbackAlias = clientMessage.runtimeFallbackAlias;
              changed = true;
            }
          }
          if (clientMessage.status !== undefined) {
            if (typeof clientMessage.status !== "string") {
              throw new Error("Invalid presence status");
            }
            if (session.info.status !== clientMessage.status) {
              session.info.status = clientMessage.status;
              changed = true;
            }
          }
          if (clientMessage.model !== undefined) {
            if (typeof clientMessage.model !== "string") {
              throw new Error("Invalid presence model");
            }
            if (session.info.model !== clientMessage.model) {
              session.info.model = clientMessage.model;
              changed = true;
            }
          }
          // Context-usage fields: a number updates, an explicit null CLEARS (the
          // value is unknown right after a compaction — delete rather than carry
          // the stale-high value forward), undefined leaves the field untouched.
          if (clientMessage.contextPct !== undefined) {
            if (clientMessage.contextPct === null) {
              if (session.info.contextPct !== undefined) { delete session.info.contextPct; changed = true; }
            } else if (typeof clientMessage.contextPct !== "number") {
              throw new Error("Invalid presence contextPct");
            } else if (session.info.contextPct !== clientMessage.contextPct) {
              session.info.contextPct = clientMessage.contextPct;
              changed = true;
            }
          }
          if (clientMessage.contextTokens !== undefined) {
            if (clientMessage.contextTokens === null) {
              if (session.info.contextTokens !== undefined) { delete session.info.contextTokens; changed = true; }
            } else if (typeof clientMessage.contextTokens !== "number") {
              throw new Error("Invalid presence contextTokens");
            } else if (session.info.contextTokens !== clientMessage.contextTokens) {
              session.info.contextTokens = clientMessage.contextTokens;
              changed = true;
            }
          }
          if (clientMessage.contextWindow !== undefined) {
            if (clientMessage.contextWindow === null) {
              if (session.info.contextWindow !== undefined) { delete session.info.contextWindow; changed = true; }
            } else if (typeof clientMessage.contextWindow !== "number") {
              throw new Error("Invalid presence contextWindow");
            } else if (session.info.contextWindow !== clientMessage.contextWindow) {
              session.info.contextWindow = clientMessage.contextWindow;
              changed = true;
            }
          }
          const now = Date.now();
          session.info.lastActivity = now;
          if (changed || now - session.lastPresenceBroadcastAt >= PRESENCE_HEARTBEAT_MS) {
            session.lastPresenceBroadcastAt = now;
            this.broadcast({ type: "presence_update", session: session.info }, currentKey, session.scopeId);
          }
        }
        break;
      }

      case "extension_publish": {
        this.handleExtensionPublish(socket, currentKey, clientMessage);
        break;
      }

      case "extension_state_commit": {
        this.handleExtensionStateCommit(socket, currentKey, clientMessage);
        break;
      }

      case "room_join":
      case "room_leave":
      case "room_post":
      case "room_read":
      case "room_list":
      case "room_acl":
      case "room_links": {
        this.handleRoomRequest(socket, currentKey, clientMessage);
        break;
      }

      default:
        throw new Error(`Unknown client message type: ${clientMessage.type}`);
    }
  }

  // ---------------------------------------------------------------- rooms (rooms-v1)

  private roomKey(scopeId: string | undefined, room: string): string {
    return JSON.stringify([scopeId ?? null, room]);
  }

  private roomDir(scopeId: string | undefined): string {
    return join(ROOMS_DIR, scopeId ? createHash("sha256").update(scopeId).digest("hex") : "default");
  }

  private roomLogPath(scopeId: string | undefined, room: string): string {
    return join(this.roomDir(scopeId), `${encodeURIComponent(room)}.jsonl`);
  }

  private roomAclPath(scopeId: string | undefined, room: string): string {
    return join(this.roomDir(scopeId), `${encodeURIComponent(room)}.acl.json`);
  }

  private ensureRoomDir(scopeId: string | undefined): void {
    const dir = this.roomDir(scopeId);
    mkdirSync(dir, { recursive: true, mode: INTERCOM_DIR_MODE });
    if (process.platform !== "win32") {
      chmodSync(dir, INTERCOM_DIR_MODE);
    }
  }

  private loadRoom(scopeId: string | undefined, name: string): BrokerRoom | undefined {
    const key = this.roomKey(scopeId, name);
    const existing = this.rooms.get(key);
    if (existing) return existing;
    const logPath = this.roomLogPath(scopeId, name);
    const aclPath = this.roomAclPath(scopeId, name);
    if (!existsSync(logPath) && !existsSync(aclPath)) return undefined;
    const entries: RoomEntry[] = [];
    if (existsSync(logPath)) {
      let raw = "";
      try {
        raw = readFileSync(logPath, "utf-8");
      } catch {
        raw = "";
      }
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isPersistedRoomEntry(parsed)) entries.push(parsed);
        } catch {
          // A broken line is skipped rather than allowed to hide the whole log.
        }
      }
    }
    let acl: RoomAclEntry[] = [];
    if (existsSync(aclPath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(aclPath, "utf-8"));
        if (Array.isArray(parsed)) acl = parsed.filter(isPersistedRoomAclEntry);
      } catch {
        acl = [];
      }
    }
    let links: RoomLink[] = [];
    const linksPath = this.roomLinksPath(scopeId, name);
    if (existsSync(linksPath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(linksPath, "utf-8"));
        if (Array.isArray(parsed)) links = parsed.filter(isPersistedRoomLink);
      } catch {
        links = [];
      }
    }
    const room: BrokerRoom = {
      name,
      ...(scopeId ? { scopeId } : {}),
      entries,
      nextSeq: entries.reduce((max, entry) => Math.max(max, entry.seq), 0) + 1,
      acl,
      links,
      members: new Set(),
    };
    this.rooms.set(key, room);
    return room;
  }

  private roomLinksPath(scopeId: string | undefined, room: string): string {
    return join(this.roomDir(scopeId), `${encodeURIComponent(room)}.links.json`);
  }

  private writeRoomLinks(room: BrokerRoom): void {
    this.ensureRoomDir(room.scopeId);
    const path = this.roomLinksPath(room.scopeId, room.name);
    writeFileSync(path, `${JSON.stringify(room.links, null, 2)}\n`, { mode: INTERCOM_RUNTIME_FILE_MODE });
    restrictIntercomRuntimeFile(path);
  }

  private ensureRoomsWithLinksLoaded(scopeId: string | undefined): void {
    const dir = this.roomDir(scopeId);
    if (!existsSync(dir)) return;
    let files: string[] = [];
    try {
      files = readdirSync(dir);
    } catch {
      return;
    }
    for (const file of files) {
      if (!file.endsWith(".links.json")) continue;
      try {
        this.loadRoom(scopeId, decodeURIComponent(file.slice(0, -".links.json".length)));
      } catch {
        // An undecodable name is not a room.
      }
    }
  }

  private roomLevelForIdentities(room: BrokerRoom, id: string, name?: string): RoomLevel | null {
    const candidates = new Set<string>([id.toLowerCase()]);
    if (name) candidates.add(name.toLowerCase());
    let best: RoomLevel | null = null;
    for (const entry of room.acl) {
      if (candidates.has(entry.participant.toLowerCase())) {
        if (best === null || roomLevelRank(entry.level) > roomLevelRank(best)) best = entry.level;
      }
    }
    return best;
  }

  /** P(room): every participant with current ACL level >= read, plus log authors that match the ACL. */
  private roomParticipantIdentities(room: BrokerRoom): Set<string> {
    const set = new Set<string>();
    for (const acl of room.acl) {
      if (roomLevelRank(acl.level) < roomLevelRank("read")) continue;
      const participant = acl.participant.trim();
      if (!participant || participant.startsWith("#")) continue;
      set.add(participant.toLowerCase());
    }
    for (const entry of room.entries) {
      if (this.roomLevelForIdentities(room, entry.from.id, entry.from.name) === null) continue;
      set.add(entry.from.id.toLowerCase());
      if (entry.from.name) set.add(entry.from.name.toLowerCase());
    }
    return set;
  }

  /**
   * Which proposals each entry belongs to: a proposal is its own thread; replies inherit
   * the thread of what they answer; decisions citing a proposal via replyTo or basis join
   * its thread(s); an entry with no replyTo/basis thread falls back to the latest prior
   * proposal with the same topic.
   */
  private roomProposalAssociations(room: BrokerRoom): Map<string, Set<string>> {
    const byId = new Map(room.entries.map((entry) => [entry.id, entry]));
    const resolved = new Map<string, Set<string>>();
    const latestProposalByTopic = new Map<string, string>();
    for (const entry of room.entries) {
      if (entry.kind === "proposal") {
        resolved.set(entry.id, new Set([entry.id]));
        if (entry.topic) latestProposalByTopic.set(entry.topic, entry.id);
        continue;
      }
      const proposals = new Set<string>();
      if (entry.replyTo) {
        const target = byId.get(entry.replyTo);
        if (target?.kind === "proposal") proposals.add(target.id);
        for (const proposal of resolved.get(entry.replyTo) ?? []) proposals.add(proposal);
      }
      if (entry.kind === "decision" && entry.basis) {
        for (const basisId of entry.basis) {
          const target = byId.get(basisId);
          if (target?.kind === "proposal") proposals.add(target.id);
          for (const proposal of resolved.get(basisId) ?? []) proposals.add(proposal);
        }
      }
      if (proposals.size === 0 && entry.topic) {
        const latest = latestProposalByTopic.get(entry.topic);
        if (latest) proposals.add(latest);
      }
      resolved.set(entry.id, proposals);
    }
    return resolved;
  }

  /** Q(P): authors of the entries in the thread(s) of the proposal(s) `entry` belongs to, current ACL >= read. */
  private proposalParticipantIdentities(room: BrokerRoom, entry: RoomEntry): Set<string> {
    const set = new Set<string>();
    const associations = this.roomProposalAssociations(room);
    const entryProposals = associations.get(entry.id);
    if (!entryProposals || entryProposals.size === 0) return set;
    for (const candidate of room.entries) {
      const candidateProposals = associations.get(candidate.id);
      if (!candidateProposals) continue;
      let shares = false;
      for (const proposal of candidateProposals) {
        if (entryProposals.has(proposal)) { shares = true; break; }
      }
      if (!shares) continue;
      if (this.roomLevelForIdentities(room, candidate.from.id, candidate.from.name) === null) continue;
      set.add(candidate.from.id.toLowerCase());
      if (candidate.from.name) set.add(candidate.from.name.toLowerCase());
    }
    return set;
  }

  private roomEntryExtraTargets(room: BrokerRoom, entry: RoomEntry): Set<string> {
    if (entry.kind === "proposal" || entry.kind === "decision") return this.roomParticipantIdentities(room);
    if (entry.kind === "message") return this.proposalParticipantIdentities(room, entry);
    return new Set();
  }

  private buildRoomNotice(room: BrokerRoom, entry: RoomEntry): { from: SessionInfo; message: Message } {
    const ts = Date.now();
    const author = entry.from.name ?? entry.from.id;
    const connectedAuthor = [...this.sessions.values()].find((session) =>
      session.info.id === entry.from.id
      || (entry.from.name !== undefined && session.info.name?.toLowerCase() === entry.from.name.toLowerCase()));
    const from: SessionInfo = connectedAuthor
      ? { ...connectedAuthor.info }
      : {
          id: entry.from.id,
          ...(entry.from.name ? { name: entry.from.name } : {}),
          cwd: `room:#${room.name}`,
          model: "room",
          pid: 0,
          startedAt: ts,
          lastActivity: ts,
        };
    const detail = entry.kind === "proposal"
      ? `proposal by ${author}${entry.topic ? ` (topic: ${entry.topic})` : ""}`
      : entry.kind === "decision"
        ? `decision by ${author}${entry.topic ? ` (topic: ${entry.topic})` : ""}${entry.basis?.length ? ` (basis: ${entry.basis.join(", ")})` : ""}`
        : `message from ${author}${entry.topic ? ` (topic: ${entry.topic})` : ""}${entry.replyTo ? ` (replyTo: ${entry.replyTo})` : ""}`;
    const message: Message = {
      id: `room-notice:${room.name}:${entry.id}`,
      timestamp: ts,
      ...(entry.noWake ? { noWake: true } : {}),
      content: { text: `[room #${room.name} seq ${entry.seq}] ${detail}: ${entry.text}` },
      roomNotice: { room: room.name, seq: entry.seq, kind: entry.kind, entryId: entry.id },
    };
    return { from, message };
  }

  private roomNoticesPath(scopeId: string | undefined): string {
    return join(ROOM_NOTICES_DIR, `${scopeId ? createHash("sha256").update(scopeId).digest("hex") : "default"}.jsonl`);
  }

  private loadRoomNotices(scopeId: string | undefined): RoomNoticeRecord[] {
    const path = this.roomNoticesPath(scopeId);
    if (!existsSync(path)) return [];
    const now = Date.now();
    const records: RoomNoticeRecord[] = [];
    try {
      for (const line of readFileSync(path, "utf-8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed) && typeof parsed.identity === "string" && typeof parsed.room === "string" && typeof parsed.entryId === "string" && isRecord(parsed.message) && typeof parsed.createdAt === "number") {
            if (now - parsed.createdAt > ROOM_NOTICE_TTL_MS) continue;
            records.push(parsed as unknown as RoomNoticeRecord);
          }
        } catch {
          // skip broken line
        }
      }
    } catch {
      return [];
    }
    return records;
  }

  private saveRoomNotices(scopeId: string | undefined, records: RoomNoticeRecord[]): void {
    mkdirSync(ROOM_NOTICES_DIR, { recursive: true, mode: INTERCOM_DIR_MODE });
    const path = this.roomNoticesPath(scopeId);
    const body = records.length > 0 ? `${records.map((record) => JSON.stringify(record)).join("\n")}\n` : "";
    writeFileSync(path, body, { mode: INTERCOM_RUNTIME_FILE_MODE });
    restrictIntercomRuntimeFile(path);
  }

  private appendRoomNotice(scopeId: string | undefined, record: RoomNoticeRecord): void {
    const records = this.loadRoomNotices(scopeId).filter((item) => !(item.identity === record.identity && item.entryId === record.entryId));
    records.push(record);
    this.saveRoomNotices(scopeId, records);
  }

  private flushRoomNotices(session: ConnectedSession): void {
    const records = this.loadRoomNotices(session.scopeId);
    if (records.length === 0) return;
    const identities = new Set<string>([session.info.id.toLowerCase()]);
    if (session.info.name) identities.add(session.info.name.toLowerCase());
    const matched = records.filter((record) => identities.has(record.identity.toLowerCase()));
    if (matched.length === 0) return;
    const delivered = new Set<string>();
    for (const record of matched) {
      if (delivered.has(record.message.id)) continue;
      delivered.add(record.message.id);
      writeMessage(session.socket, { type: "message", from: record.from, message: { ...record.message, brokerDeliveredAt: Date.now() } });
    }
    this.saveRoomNotices(session.scopeId, records.filter((record) => !identities.has(record.identity.toLowerCase())));
  }

  private fanOutRoomEntry(room: BrokerRoom, entry: RoomEntry): void {
    const deliveredKeys = new Set<string>();
    // Only members that advertised rooms-v1 can parse the frame; older clients would die on it.
    for (const memberKey of room.members) {
      const member = this.sessions.get(memberKey);
      if (!member || member.socket.destroyed) continue;
      if (!member.features?.includes(ROOMS_FEATURE)) continue;
      writeMessage(member.socket, { type: "room_entry", room: room.name, entry });
      deliveredKeys.add(memberKey);
    }
    const targets = this.roomEntryExtraTargets(room, entry);
    targets.delete(entry.from.id.toLowerCase());
    if (entry.from.name) targets.delete(entry.from.name.toLowerCase());
    if (targets.size === 0) return;
    const connectedIdentities = new Set<string>();
    for (const session of this.sessions.values()) {
      if (!sameScope(session.scopeId, room.scopeId) || session.socket.destroyed) continue;
      const idLower = session.info.id.toLowerCase();
      const nameLower = session.info.name?.toLowerCase();
      connectedIdentities.add(idLower);
      if (nameLower) connectedIdentities.add(nameLower);
      if (!targets.has(idLower) && !(nameLower && targets.has(nameLower))) continue;
      if (deliveredKeys.has(session.key)) continue;
      if (session.features?.includes(ROOMS_FEATURE)) {
        writeMessage(session.socket, { type: "room_entry", room: room.name, entry });
      } else {
        // A connected participant that does not consume room_entry gets the inbox notice instead.
        const notice = this.buildRoomNotice(room, entry);
        writeMessage(session.socket, { type: "message", from: notice.from, message: notice.message });
      }
      deliveredKeys.add(session.key);
    }
    for (const identity of targets) {
      if (identity.includes("@fed:") || identity.startsWith("#")) continue;
      if (connectedIdentities.has(identity)) continue;
      const notice = this.buildRoomNotice(room, entry);
      this.appendRoomNotice(room.scopeId, {
        identity,
        room: room.name,
        entryId: entry.id,
        from: notice.from,
        message: notice.message,
        createdAt: Date.now(),
      });
    }
  }

  private forwardRoomEntry(source: BrokerRoom, entry: RoomEntry): void {
    this.ensureRoomsWithLinksLoaded(source.scopeId);
    const chain = entry.origin?.chain ?? [source.name];
    // chain has one entry per room visited: chain.length - 1 forwarding edges so far.
    if (chain.length - 1 >= MAX_ROOM_HOPS) return;
    for (const destination of this.rooms.values()) {
      if (destination === source) continue;
      if ((destination.scopeId ?? null) !== (source.scopeId ?? null)) continue;
      const links = destination.links.filter((link) => link.from === source.name);
      if (links.length === 0) continue;
      if (chain.includes(destination.name)) continue;
      if (destination.entries.some((existing) => existing.id === entry.id)) continue;
      const required: RoomLevel = entry.kind === "message" ? "comment" : entry.kind === "proposal" ? "propose" : "decide";
      const matching = links.find((link) => {
        if (roomLevelRank(link.level) < roomLevelRank(required)) return false;
        if (link.filter?.kinds && !link.filter.kinds.includes(entry.kind)) return false;
        if (link.filter?.topics && (!entry.topic || !link.filter.topics.includes(entry.topic))) return false;
        return true;
      });
      if (!matching) continue;
      const forwarded: RoomEntry = {
        ...entry,
        seq: destination.nextSeq,
        room: destination.name,
        origin: { room: entry.origin?.room ?? source.name, id: entry.origin?.id ?? entry.id, chain: [...chain, destination.name] },
      };
      destination.entries.push(forwarded);
      destination.nextSeq += 1;
      this.appendRoomEntry(destination, forwarded);
      this.fanOutRoomEntry(destination, forwarded);
      this.forwardRoomEntry(destination, forwarded);
    }
  }

  private writeRoomAcl(room: BrokerRoom): void {
    this.ensureRoomDir(room.scopeId);
    const aclPath = this.roomAclPath(room.scopeId, room.name);
    writeFileSync(aclPath, `${JSON.stringify(room.acl, null, 2)}\n`, { mode: INTERCOM_RUNTIME_FILE_MODE });
    restrictIntercomRuntimeFile(aclPath);
  }

  private appendRoomEntry(room: BrokerRoom, entry: RoomEntry): void {
    this.ensureRoomDir(room.scopeId);
    const logPath = this.roomLogPath(room.scopeId, room.name);
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`, { mode: INTERCOM_RUNTIME_FILE_MODE });
    restrictIntercomRuntimeFile(logPath);
  }

  private roomLevelFor(room: BrokerRoom, info: SessionInfo): RoomLevel | null {
    const candidates = new Set<string>([info.id.toLowerCase()]);
    if (info.name) candidates.add(info.name.toLowerCase());
    let best: RoomLevel | null = null;
    for (const entry of room.acl) {
      if (candidates.has(entry.participant.toLowerCase())) {
        if (best === null || roomLevelRank(entry.level) > roomLevelRank(best)) best = entry.level;
      }
    }
    return best;
  }

  private roomActorLevel(room: BrokerRoom, participant: string): RoomLevel | null {
    const entry = room.acl.find((item) => item.participant.toLowerCase() === participant.toLowerCase());
    return entry ? entry.level : null;
  }

  private handleRoomRequest(socket: net.Socket, currentKey: string, clientMessage: ClientMessage): void {
    const fail = (requestId: string, room: string | undefined, code: string, reason: string) => {
      writeMessage(socket, { type: "room_error", requestId, ...(room !== undefined ? { room } : {}), code, reason });
    };
    const ack = (requestId: string, room: string, ok: boolean, extra: { code?: string; reason?: string; seq?: number; entry?: RoomEntry } = {}) => {
      writeMessage(socket, { type: "room_ack", requestId, room, ok, ...extra });
    };
    const session = this.sessions.get(currentKey);
    if (!session || session.socket !== socket) {
      return;
    }
    const scopeId = session.scopeId;

    switch (clientMessage.type) {
      case "room_join": {
        const { requestId, room: roomName } = clientMessage;
        if (typeof requestId !== "string" || !isRoomName(roomName)) {
          fail(typeof requestId === "string" ? requestId : "", undefined, "E_ROOM_INVALID", "room_join needs a requestId and a valid room name");
          return;
        }
        let room = this.loadRoom(scopeId, roomName);
        if (!room) {
          // First join creates the room; the creator is its admin.
          room = {
            name: roomName,
            ...(scopeId ? { scopeId } : {}),
            entries: [],
            nextSeq: 1,
            acl: [{ participant: session.info.id, level: "admin" }],
            links: [],
            members: new Set(),
          };
          this.rooms.set(this.roomKey(scopeId, roomName), room);
          this.ensureRoomDir(scopeId);
          this.writeRoomAcl(room);
          writeFileSync(this.roomLogPath(scopeId, roomName), "", { mode: INTERCOM_RUNTIME_FILE_MODE });
        } else if (!this.roomLevelFor(room, session.info)) {
          ack(requestId, roomName, false, { code: "E_ROOM_FORBIDDEN", reason: `Room "${roomName}" is not granted to ${session.info.id}` });
          return;
        }
        room.members.add(currentKey);
        ack(requestId, roomName, true, { seq: room.nextSeq - 1 });
        return;
      }

      case "room_leave": {
        const { requestId, room: roomName } = clientMessage;
        if (typeof requestId !== "string" || !isRoomName(roomName)) {
          fail(typeof requestId === "string" ? requestId : "", undefined, "E_ROOM_INVALID", "room_leave needs a requestId and a valid room name");
          return;
        }
        const room = this.loadRoom(scopeId, roomName);
        room?.members.delete(currentKey);
        ack(requestId, roomName, true);
        return;
      }

      case "room_post": {
        const { requestId, room: roomName, entry: input } = clientMessage;
        if (typeof requestId !== "string" || !isRoomName(roomName) || !isRecord(input)) {
          fail(typeof requestId === "string" ? requestId : "", undefined, "E_ROOM_INVALID", "room_post needs a requestId, a room and an entry");
          return;
        }
        const room = this.loadRoom(scopeId, roomName);
        if (!room) {
          ack(requestId, roomName, false, { code: "E_ROOM_NOT_FOUND", reason: `Room "${roomName}" does not exist; join it first` });
          return;
        }
        const entryId = input.entryId;
        const kind = input.kind;
        const text = input.text;
        if (
          typeof entryId !== "string" || entryId.length === 0 || entryId.length > 128
          || (kind !== "message" && kind !== "proposal" && kind !== "decision")
          || typeof text !== "string" || text.trim().length === 0
        ) {
          ack(requestId, roomName, false, { code: "E_ROOM_INVALID", reason: "room_post needs entryId, kind (message|proposal|decision) and non-empty text" });
          return;
        }
        for (const field of ["replyTo", "topic", "supersedes", "onBehalfOf"] as const) {
          const value = input[field];
          if (value !== undefined && typeof value !== "string") {
            ack(requestId, roomName, false, { code: "E_ROOM_INVALID", reason: `${field} must be a string` });
            return;
          }
        }
        if (input.basis !== undefined && (!Array.isArray(input.basis) || !input.basis.every((item) => typeof item === "string"))) {
          ack(requestId, roomName, false, { code: "E_ROOM_INVALID", reason: "basis must be an array of entry ids" });
          return;
        }
        let roomAttachments: RoomEntry["attachments"];
        if (input.attachments !== undefined) {
          const validatedAttachments = validateRoomAttachments(input.attachments);
          if (!validatedAttachments.ok) {
            ack(requestId, roomName, false, { code: "E_ROOM_INVALID", reason: validatedAttachments.reason });
            return;
          }
          roomAttachments = validatedAttachments.attachments;
        }
        const via = validateRoomVia(input.via);
        if (via === null) {
          ack(requestId, roomName, false, { code: "E_ROOM_INVALID", reason: "via must be { device?, label? } with 1-120 char strings and at least one field" });
          return;
        }
        let actorId: string;
        let actorName: string | undefined;
        if (typeof input.onBehalfOf === "string") {
          // A gateway relays a federated post; only an admin may speak for someone else.
          const requesterLevel = this.roomLevelFor(room, session.info);
          if (requesterLevel !== "admin") {
            ack(requestId, roomName, false, { code: "E_ROOM_FORBIDDEN", reason: "onBehalfOf requires an admin session" });
            return;
          }
          actorId = input.onBehalfOf;
          actorName = undefined;
        } else {
          actorId = session.info.id;
          actorName = session.info.name;
        }
        const actorLevel = typeof input.onBehalfOf === "string"
          ? this.roomActorLevel(room, actorId)
          : this.roomLevelFor(room, session.info);
        // ACL first: an idempotent replay must never hand an entry to someone the room
        // does not grant, which would leak its text through a known entryId.
        if (actorLevel === null) {
          ack(requestId, roomName, false, {
            code: "E_ROOM_FORBIDDEN",
            reason: `Room "${roomName}" is not granted to ${actorId}`,
          });
          return;
        }
        const existing = room.entries.find((entry) => entry.id === entryId);
        if (existing) {
          if (existing.from.id === actorId) {
            ack(requestId, roomName, true, { seq: existing.seq, entry: existing });
          } else {
            ack(requestId, roomName, false, { code: "E_ROOM_DUPLICATE", reason: `entryId "${entryId}" is already used by another participant` });
          }
          return;
        }
        const required: RoomLevel = kind === "message" ? "comment" : kind === "proposal" ? "propose" : "decide";
        if (roomLevelRank(actorLevel) < roomLevelRank(required)) {
          ack(requestId, roomName, false, {
            code: "E_ROOM_FORBIDDEN",
            reason: `Room "${roomName}" needs level "${required}" to post a ${kind}; ${actorId} has ${actorLevel}`,
          });
          return;
        }
        if (typeof input.replyTo === "string" && !room.entries.some((entry) => entry.id === input.replyTo)) {
          ack(requestId, roomName, false, { code: "E_ROOM_REF", reason: "replyTo must name an entry in this room" });
          return;
        }
        if (typeof input.supersedes === "string" && !room.entries.some((entry) => entry.id === input.supersedes && entry.kind === "decision")) {
          ack(requestId, roomName, false, { code: "E_ROOM_REF", reason: "supersedes must name a decision in this room" });
          return;
        }
        if (Array.isArray(input.basis)) {
          const missing = input.basis.find((id) => !room.entries.some((entry) => entry.id === id));
          if (missing !== undefined) {
            ack(requestId, roomName, false, { code: "E_ROOM_REF", reason: `basis entry "${missing}" is not in this room` });
            return;
          }
        }
        const entry: RoomEntry = {
          seq: room.nextSeq,
          id: entryId,
          room: roomName,
          kind,
          from: { id: actorId, ...(actorName ? { name: actorName } : {}) },
          ts: Date.now(),
          text,
          ...(typeof input.replyTo === "string" ? { replyTo: input.replyTo } : {}),
          ...(typeof input.topic === "string" ? { topic: input.topic } : {}),
          ...(Array.isArray(input.basis) ? { basis: [...input.basis] as string[] } : {}),
          ...(typeof input.supersedes === "string" ? { supersedes: input.supersedes } : {}),
          ...(roomAttachments !== undefined ? { attachments: roomAttachments } : {}),
          ...(via !== undefined ? { via } : {}),
          ...(input.noWake === true ? { noWake: true } : {}),
        };
        room.entries.push(entry);
        room.nextSeq += 1;
        this.appendRoomEntry(room, entry);
        this.fanOutRoomEntry(room, entry);
        this.forwardRoomEntry(room, entry);
        ack(requestId, roomName, true, { seq: entry.seq, entry });
        return;
      }

      case "room_read": {
        const { requestId, room: roomName } = clientMessage;
        if (typeof requestId !== "string" || !isRoomName(roomName)) {
          fail(typeof requestId === "string" ? requestId : "", undefined, "E_ROOM_INVALID", "room_read needs a requestId and a valid room name");
          return;
        }
        const room = this.loadRoom(scopeId, roomName);
        if (!room) {
          fail(requestId, roomName, "E_ROOM_NOT_FOUND", `Room "${roomName}" does not exist`);
          return;
        }
        if (!this.roomLevelFor(room, session.info)) {
          fail(requestId, roomName, "E_ROOM_FORBIDDEN", `Room "${roomName}" is not granted to ${session.info.id}`);
          return;
        }
        if (clientMessage.since !== undefined && (!Number.isSafeInteger(clientMessage.since) || clientMessage.since < 0)) {
          fail(requestId, roomName, "E_ROOM_INVALID", "since must be a non-negative integer");
          return;
        }
        if (clientMessage.limit !== undefined && (!Number.isSafeInteger(clientMessage.limit) || clientMessage.limit <= 0)) {
          fail(requestId, roomName, "E_ROOM_INVALID", "limit must be a positive integer");
          return;
        }
        const since = clientMessage.since ?? 0;
        const limit = Math.min(clientMessage.limit ?? 50, 200);
        const entries = room.entries.filter((entry) => entry.seq > since).slice(0, limit);
        writeMessage(socket, { type: "room_entries", requestId, room: roomName, entries, nextSeq: room.nextSeq - 1 });
        return;
      }

      case "room_list": {
        const requestId = clientMessage.requestId;
        if (typeof requestId !== "string") {
          fail(typeof requestId === "string" ? requestId : "", undefined, "E_ROOM_INVALID", "room_list needs a requestId");
          return;
        }
        const names = new Set<string>();
        for (const key of this.rooms.keys()) {
          try {
            const [scope, name] = JSON.parse(key) as [string | null, string];
            if ((scope ?? null) === (scopeId ?? null)) names.add(name);
          } catch {
            // ignore an unreadable key
          }
        }
        const dir = this.roomDir(scopeId);
        if (existsSync(dir)) {
          let files: string[] = [];
          try {
            files = readdirSync(dir);
          } catch {
            files = [];
          }
          for (const file of files) {
            try {
              if (file.endsWith(".acl.json")) names.add(decodeURIComponent(file.slice(0, -".acl.json".length)));
              else if (file.endsWith(".jsonl")) names.add(decodeURIComponent(file.slice(0, -".jsonl".length)));
            } catch {
              // an undecodable file name is not a room
            }
          }
        }
        const rooms: RoomInfo[] = [];
        for (const name of names) {
          const room = this.loadRoom(scopeId, name);
          if (!room || !this.roomLevelFor(room, session.info)) continue;
          rooms.push({ room: name, members: room.members.size, lastSeq: room.nextSeq - 1 });
        }
        rooms.sort((a, b) => a.room.localeCompare(b.room));
        writeMessage(socket, { type: "room_list_result", requestId, rooms });
        return;
      }

      case "room_acl": {
        const { requestId, room: roomName, action } = clientMessage;
        if (typeof requestId !== "string" || !isRoomName(roomName) || (action !== "list" && action !== "grant" && action !== "revoke")) {
          fail(typeof requestId === "string" ? requestId : "", undefined, "E_ROOM_INVALID", "room_acl needs requestId, room and action list|grant|revoke");
          return;
        }
        const room = this.loadRoom(scopeId, roomName);
        if (!room) {
          fail(requestId, roomName, "E_ROOM_NOT_FOUND", `Room "${roomName}" does not exist`);
          return;
        }
        const level = this.roomLevelFor(room, session.info);
        if (level !== "admin") {
          fail(requestId, roomName, "E_ROOM_FORBIDDEN", `Room "${roomName}" ACL needs admin; ${session.info.id} has ${level ?? "none"}`);
          return;
        }
        if (action === "list") {
          writeMessage(socket, { type: "room_acl_result", requestId, room: roomName, acl: room.acl });
          return;
        }
        const participant = clientMessage.participant;
        if (typeof participant !== "string" || participant.trim().length === 0) {
          fail(requestId, roomName, "E_ROOM_INVALID", `${action} needs a participant`);
          return;
        }
        const key = participant.trim();
        if (action === "grant") {
          const grantLevel = clientMessage.level;
          if (!isRoomLevel(grantLevel)) {
            fail(requestId, roomName, "E_ROOM_INVALID", "grant needs a level: read|comment|propose|decide|admin");
            return;
          }
          const others = room.acl.filter((item) => item.participant.toLowerCase() !== key.toLowerCase());
          const current = room.acl.find((item) => item.participant.toLowerCase() === key.toLowerCase());
          if (current?.level === "admin" && grantLevel !== "admin" && !others.some((item) => item.level === "admin")) {
            fail(requestId, roomName, "E_ROOM_LAST_ADMIN", "cannot demote the last admin of the room; grant admin to someone else first");
            return;
          }
          others.push({ participant: key, level: grantLevel });
          room.acl = others;
        } else {
          const before = room.acl;
          const remaining = before.filter((item) => item.participant.toLowerCase() !== key.toLowerCase());
          if (remaining.length !== before.length) {
            if (!remaining.some((item) => item.level === "admin")) {
              fail(requestId, roomName, "E_ROOM_LAST_ADMIN", "cannot revoke the last admin of the room");
              return;
            }
            room.acl = remaining;
          }
        }
        this.writeRoomAcl(room);
        writeMessage(socket, { type: "room_acl_result", requestId, room: roomName, acl: room.acl });
        return;
      }

      case "room_links": {
        const { requestId, room: roomName, action } = clientMessage;
        if (typeof requestId !== "string" || !isRoomName(roomName) || (action !== "list" && action !== "set" && action !== "remove" && action !== "outgoing")) {
          fail(typeof requestId === "string" ? requestId : "", undefined, "E_ROOM_INVALID", "room_links needs requestId, room and action list|set|remove|outgoing");
          return;
        }
        const room = this.loadRoom(scopeId, roomName);
        if (!room) {
          fail(requestId, roomName, "E_ROOM_NOT_FOUND", `Room "${roomName}" does not exist`);
          return;
        }
        if (this.roomLevelFor(room, session.info) !== "admin") {
          fail(requestId, roomName, "E_ROOM_FORBIDDEN", `Room "${roomName}" links need admin; ${session.info.id} has ${this.roomLevelFor(room, session.info) ?? "none"}`);
          return;
        }
        if (action === "list") {
          writeMessage(socket, { type: "room_links_result", requestId, room: roomName, links: room.links });
          return;
        }
        if (action === "outgoing") {
          const outgoing: RoomOutgoingLink[] = [];
          const names = new Set<string>();
          for (const key of this.rooms.keys()) {
            try {
              const [entryScope, name] = JSON.parse(key) as [string | null, string];
              if ((entryScope ?? null) === (scopeId ?? null)) names.add(name);
            } catch {
              // ignore an unreadable key
            }
          }
          const dir = this.roomDir(scopeId);
          if (existsSync(dir)) {
            let files: string[] = [];
            try {
              files = readdirSync(dir);
            } catch {
              files = [];
            }
            for (const file of files) {
              if (!file.endsWith(".links.json")) continue;
              try {
                names.add(decodeURIComponent(file.slice(0, -".links.json".length)));
              } catch {
                // an undecodable file name is not a room
              }
            }
          }
          for (const name of names) {
            if (name === roomName) continue;
            const destination = this.loadRoom(scopeId, name);
            if (!destination) continue;
            for (const link of destination.links) {
              if (link.from !== roomName) continue;
              outgoing.push({
                room: name,
                level: link.level,
                ...(link.filter !== undefined ? { filter: link.filter } : {}),
              });
            }
          }
          outgoing.sort((a, b) => a.room.localeCompare(b.room));
          writeMessage(socket, { type: "room_links_result", requestId, room: roomName, links: [], outgoing });
          return;
        }
        const from = clientMessage.from;
        if (!isRoomName(from)) {
          fail(requestId, roomName, "E_ROOM_INVALID", `${action} needs a valid source room name`);
          return;
        }
        if (from === roomName) {
          fail(requestId, roomName, "E_ROOM_INVALID", "a room cannot be linked to itself");
          return;
        }
        if (action === "remove") {
          room.links = room.links.filter((link) => link.from !== from);
          this.writeRoomLinks(room);
          writeMessage(socket, { type: "room_links_result", requestId, room: roomName, links: room.links });
          return;
        }
        const level = clientMessage.level;
        if (!isRoomLevel(level) || roomLevelRank(level) < roomLevelRank("comment")) {
          fail(requestId, roomName, "E_ROOM_INVALID", "set needs a level comment|propose|decide|admin (read forwards nothing)");
          return;
        }
        const filter = validateRoomLinkFilter(clientMessage.filter);
        if (filter === null) {
          fail(requestId, roomName, "E_ROOM_INVALID", "filter must be { kinds?: message|proposal|decision[], topics?: string[] }");
          return;
        }
        const link: RoomLink = { from, level, ...(filter !== undefined ? { filter } : {}) };
        room.links = room.links.filter((item) => item.from !== from);
        room.links.push(link);
        this.writeRoomLinks(room);
        writeMessage(socket, { type: "room_links_result", requestId, room: roomName, links: room.links });
        return;
      }
    }
  }

  private rememberDisconnectedSession(session: ConnectedSession, now = Date.now()): void {
    this.disconnectedSessions.set(session.key, {
      info: { ...session.info },
      key: session.key,
      ...(session.scopeId ? { scopeId: session.scopeId } : {}),
      disconnectedAt: now,
    });
    this.pruneDisconnectedSessions(now);
  }

  private pruneDisconnectedSessions(now = Date.now()): void {
    for (const [sessionId, session] of this.disconnectedSessions) {
      if (now - session.disconnectedAt > DISCONNECTED_SESSION_RETENTION_MS) {
        this.disconnectedSessions.delete(sessionId);
      }
    }
  }

  private pruneMailboxMessages(now = Date.now()): void {
    for (let index = this.mailboxMessages.length - 1; index >= 0; index -= 1) {
      const entry = this.mailboxMessages[index]!;
      if (now - entry.queuedAt > MAILBOX_MESSAGE_RETENTION_MS) {
        if (entry.message.expectsReply) {
          this.askEdges.delete(entry.message.id);
          this.removePendingAskRecord(entry.message.id, entry.fromScopeId);
        }
        this.messageReceiptRoutes.delete(entry.message.id);
        this.updateDeliveryRecord(entry.fromKey, entry.message.id, "failed", "Mailbox delivery expired", "E_DELIVERY_EXPIRED");
        this.mailboxMessages.splice(index, 1);
      }
    }
  }

  private queueMailboxMessage(from: ConnectedSession, target: DisconnectedSession, message: Message, brokerReceivedAt: number): void {
    this.pruneMailboxMessages(brokerReceivedAt);
    while (this.mailboxMessages.length >= MAX_MAILBOX_MESSAGES) {
      const evicted = this.mailboxMessages.shift();
      if (!evicted) break;
      if (evicted.message.expectsReply) {
        this.askEdges.delete(evicted.message.id);
        this.removePendingAskRecord(evicted.message.id, evicted.fromScopeId);
      }
      this.messageReceiptRoutes.delete(evicted.message.id);
      this.updateDeliveryRecord(evicted.fromKey, evicted.message.id, "failed", "Mailbox capacity evicted the delivery", "E_DELIVERY_EVICTED");
    }
    this.mailboxMessages.push({
      from: { ...from.info },
      fromKey: from.key,
      ...(from.scopeId ? { fromScopeId: from.scopeId } : {}),
      target: { ...target.info },
      targetKey: target.key,
      ...(target.scopeId ? { targetScopeId: target.scopeId } : {}),
      message: { ...message, brokerReceivedAt },
      queuedAt: brokerReceivedAt,
    });
  }

  private writeDeliverySuccess(socket: net.Socket, messageId: string, delivery: "socket_delivered" | "queued", demoted?: "late_reply"): void {
    writeMessage(socket, { type: "delivered", messageId, delivery, retryable: false, outcomeKnown: true, ...(demoted ? { demoted } : {}) });
  }

  private writeDeliveryFailure(socket: net.Socket, messageId: string, reason: string, code: string, retryable = false): void {
    writeMessage(socket, { type: "delivery_failed", messageId, reason, delivery: "failed", code, retryable, outcomeKnown: true });
  }

  private releaseReplyEdge(replyTo: string | undefined, scopeId: string | undefined): void {
    if (!replyTo) return;
    this.askEdges.delete(replyTo);
    this.removePendingAskRecord(replyTo, scopeId);
  }

  // A reply whose ask is gone (expired, cancelled, or already answered) still carries
  // content the asker wants. When this broker delivered that ask from the target to this
  // sender, deliver the reply as a plain message. Without replyTo it cannot resolve a
  // waiter or trigger a "replies"-mode turn, so it is no stronger than a plain send.
  private demoteLateReply(message: Message, fromKey: string, targetKey: string): boolean {
    const replyTo = message.replyTo!;
    const route = this.messageReceiptRoutes.get(replyTo);
    if (!route?.expectsReply || route.from !== targetKey || route.to !== fromKey) return false;
    delete message.replyTo;
    message.lateReplyTo = replyTo;
    return true;
  }

  // A receiver that promised receipts must confirm before the sender hears "delivered":
  // a socket whose process died still accepts writes.
  private completeSocketDelivery(senderSocket: net.Socket, fromKey: string, scopeId: string | undefined, target: ConnectedSession, message: Message, fingerprint: string): void {
    const key = this.deliveryRecordKey(fromKey, message.id);
    const demoted = message.lateReplyTo ? "late_reply" : undefined;
    this.recordDelivery(fromKey, message.id, fingerprint, target.acknowledgesReceipts ? "unknown" : "socket_delivered");
    if (demoted) this.deliveryRecords.get(key)!.demoted = demoted;
    if (!target.acknowledgesReceipts) {
      this.releaseReplyEdge(message.replyTo, scopeId);
      this.writeDeliverySuccess(senderSocket, message.id, "socket_delivered", demoted);
      return;
    }
    const timer = setTimeout(() => {
      this.failPendingReceipt(key, `Receiver did not confirm receipt within ${RECEIPT_TIMEOUT_MS}ms`, "E_RECEIPT_TIMEOUT");
    }, RECEIPT_TIMEOUT_MS);
    timer.unref();
    this.pendingReceipts.set(key, {
      senderSocket,
      fromKey,
      messageId: message.id,
      targetSocket: target.socket,
      ...(scopeId ? { scopeId } : {}),
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(demoted ? { demoted } : {}),
      timer,
    });
  }

  private confirmPendingReceipt(key: string, receiverSocket: net.Socket): void {
    const pending = this.pendingReceipts.get(key);
    if (!pending || pending.targetSocket !== receiverSocket) return;
    clearTimeout(pending.timer);
    this.pendingReceipts.delete(key);
    // A cancel or supersede may already have settled the record while the receipt was in flight.
    if (this.deliveryRecords.get(key)?.state === "unknown") {
      this.updateDeliveryRecord(pending.fromKey, pending.messageId, "socket_delivered");
    }
    // Release the answered ask only now, so a retry of an unconfirmed reply still matches it.
    this.releaseReplyEdge(pending.replyTo, pending.scopeId);
    if (pending.senderSocket.writable) this.writeDeliverySuccess(pending.senderSocket, pending.messageId, "socket_delivered", pending.demoted);
  }

  // An expired receipt before any proof means the receiver refused the message: a known, final failure.
  private rejectPendingReceipt(key: string, receiverSocket: net.Socket, reason: string): void {
    const pending = this.pendingReceipts.get(key);
    if (!pending || pending.targetSocket !== receiverSocket) return;
    clearTimeout(pending.timer);
    this.pendingReceipts.delete(key);
    if (this.deliveryRecords.get(key)?.state === "unknown") {
      this.updateDeliveryRecord(pending.fromKey, pending.messageId, "failed", reason, "E_RECEIVER_REFUSED");
    }
    this.releaseReplyEdge(pending.messageId, pending.scopeId);
    if (pending.senderSocket.writable) this.writeDeliveryFailure(pending.senderSocket, pending.messageId, reason, "E_RECEIVER_REFUSED");
  }

  private failPendingReceipt(key: string, reason: string, code: string): void {
    const pending = this.pendingReceipts.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingReceipts.delete(key);
    // An unconfirmed ask keeps its edge, so a receiver that was only slow can still
    // reply. pruneAskEdges expires it after the ask timeout if no reply comes.
    if (pending.senderSocket.writable) {
      writeMessage(pending.senderSocket, { type: "delivery_failed", messageId: pending.messageId, reason, delivery: "unknown", code, retryable: true, outcomeKnown: false });
    }
  }

  private settlePendingReceiptsForSocket(socket: net.Socket): void {
    for (const [key, pending] of this.pendingReceipts) {
      // A closed sender socket is unwritable, so this reason only ever reaches a live sender.
      if (pending.targetSocket === socket || pending.senderSocket === socket) {
        this.failPendingReceipt(key, "Receiver disconnected before confirming receipt", "E_RECEIVER_DISCONNECTED");
      }
    }
  }

  private deliveryRecordKey(fromSessionId: string, messageId: string): string {
    return JSON.stringify([fromSessionId, messageId]);
  }

  private replayOrReject(socket: net.Socket, fromSessionId: string, messageId: string, fingerprint: string): boolean {
    this.pruneDeliveryRecords();
    const key = this.deliveryRecordKey(fromSessionId, messageId);
    const record = this.deliveryRecords.get(key);
    if (!record) return false;
    if (record.fingerprint !== fingerprint) {
      this.writeDeliveryFailure(socket, messageId, "Message id was reused with different authored content", "E_MESSAGE_ID_REUSE");
      return true;
    }
    if (record.state === "unknown") {
      const pending = this.pendingReceipts.get(key);
      if (pending) {
        // The receipt is still in flight; its outcome answers this retry.
        pending.senderSocket = socket;
        return true;
      }
      // Receivers drop duplicate message ids, so a retry of an unconfirmed delivery is safe.
      this.deliveryRecords.delete(key);
      return false;
    }
    if (record.code === "E_TARGET_REBOUND" && record.retryable) {
      return false;
    }
    if (record.state === "socket_delivered" || record.state === "queued") {
      this.writeDeliverySuccess(socket, messageId, record.state, record.demoted);
    } else {
      this.writeDeliveryFailure(socket, messageId, record.reason ?? "Previous delivery failed", record.code ?? "E_DELIVERY_FAILED", record.retryable);
    }
    return true;
  }

  private recordDelivery(fromSessionId: string, messageId: string, fingerprint: string, state: DeliveryState, reason?: string, code?: string, retryable = false): void {
    this.pruneDeliveryRecords();
    while (this.deliveryRecords.size >= MAX_DELIVERY_RECORDS) {
      const oldest = this.deliveryRecords.keys().next().value;
      if (oldest === undefined) break;
      this.deliveryRecords.delete(oldest);
    }
    this.deliveryRecords.set(this.deliveryRecordKey(fromSessionId, messageId), {
      fingerprint,
      state,
      ...(reason ? { reason } : {}),
      ...(code ? { code } : {}),
      retryable,
      createdAt: Date.now(),
    });
  }

  private pruneDeliveryRecords(now = Date.now()): void {
    for (const [key, record] of this.deliveryRecords) {
      if (now - record.createdAt > DELIVERY_RECORD_RETENTION_MS) this.deliveryRecords.delete(key);
    }
  }

  private updateDeliveryRecord(fromSessionId: string, messageId: string, state: DeliveryState, reason?: string, code?: string): void {
    const record = this.deliveryRecords.get(this.deliveryRecordKey(fromSessionId, messageId));
    if (!record) return;
    record.state = state;
    record.reason = reason;
    record.code = code;
    record.retryable = false;
  }

  private flushMailboxForSession(session: ConnectedSession, now = Date.now()): void {
    this.pruneMailboxMessages(now);
    const sessionName = session.info.name?.toLowerCase();
    const uniqueMailboxIdentity = this.findLiveSessionsSharingMailboxIdentity(session).length === 1;

    for (let index = 0; index < this.mailboxMessages.length;) {
      const entry = this.mailboxMessages[index]!;
      if (!sameScope(entry.targetScopeId, session.scopeId)) {
        index += 1;
        continue;
      }
      const matchesId = entry.targetKey === session.key;
      const matchesSenderIdentity = Boolean(
        sessionName
        && sameScope(entry.fromScopeId, session.scopeId)
        && entry.from.name?.toLowerCase() === sessionName
        && sameCwd(entry.from.cwd, session.info.cwd),
      );
      const matchesUniqueName = Boolean(
        uniqueMailboxIdentity
        && sessionName
        && !matchesSenderIdentity
        && entry.target.name?.toLowerCase() === sessionName
        && sameCwd(entry.target.cwd, session.info.cwd),
      );
      if (!matchesId && !matchesUniqueName) {
        index += 1;
        continue;
      }
      // The only bulk write to one socket: pace it so a large mailbox cannot trip writeMessage's queue cap.
      if (session.socket.writableLength >= MAX_FRAME_BYTES) {
        session.socket.once("drain", () => {
          if (this.sessions.get(session.key) === session) this.flushMailboxForSession(session);
        });
        return;
      }

      this.mailboxMessages.splice(index, 1);
      const edge = this.askEdges.get(entry.message.id);
      if (edge?.to === entry.targetKey) {
        edge.to = session.key;
      }
      const deliveredMessage: Message = {
        ...entry.message,
        brokerDeliveredAt: Date.now(),
      };
      writeMessage(session.socket, {
        type: "message",
        from: entry.from,
        message: deliveredMessage,
      });
      this.messageReceiptRoutes.set(entry.message.id, {
        from: entry.fromKey,
        to: session.key,
        createdAt: entry.message.brokerReceivedAt ?? entry.queuedAt,
      });
      this.updateDeliveryRecord(entry.fromKey, entry.message.id, "socket_delivered");
    }
  }

  private pruneAskEdges(now = Date.now()): void {
    this.prunePendingAskRecords(now);
    for (const [messageId, edge] of this.askEdges) {
      if (now - edge.createdAt > this.askTimeoutMs) {
        this.askEdges.delete(messageId);
        this.removePendingAskRecord(messageId, edge.scopeId);
      }
    }
  }

  private clearAskEdgesForSession(sessionKey: string): void {
    for (const [messageId, edge] of this.askEdges) {
      if (edge.from === sessionKey || edge.to === sessionKey) {
        this.askEdges.delete(messageId);
        this.removePendingAskRecord(messageId, edge.scopeId);
      }
    }
  }

  private writePendingAskRecord(message: Message, from: ConnectedSession, target: SessionInfo, createdAt: number): void {
    ensurePendingAskRecordDir();
    const record: PendingAskRecord = {
      askId: message.id,
      messageId: message.id,
      asker: { sessionId: from.info.id, name: from.info.name ?? null },
      target: { sessionId: target.id, name: target.name ?? null },
      question: message.content.text,
      createdAt,
      expiresAt: createdAt + this.askTimeoutMs,
    };
    const filePath = scopedPendingAskRecordPath(from.scopeId, message.id);
    writeFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`, { mode: INTERCOM_RUNTIME_FILE_MODE });
    restrictIntercomRuntimeFile(filePath);
  }

  private removePendingAskRecord(messageId: string, scopeId?: string): void {
    try {
      unlinkSync(scopedPendingAskRecordPath(scopeId, messageId));
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") {
        throw error;
      }
    }
  }

  private prunePendingAskRecords(now = Date.now()): void {
    ensurePendingAskRecordDir();
    for (const entry of readdirSync(PENDING_ASKS_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const filePath = join(PENDING_ASKS_DIR, entry.name);
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(filePath, "utf-8"));
      } catch {
        unlinkSync(filePath);
        continue;
      }
      if (!isPendingAskRecord(parsed) || now > parsed.expiresAt) {
        unlinkSync(filePath);
      }
    }
  }

  private pruneMessageReceiptRoutes(now = Date.now()): void {
    for (const [messageId, route] of this.messageReceiptRoutes) {
      if (now - route.createdAt > MESSAGE_RECEIPT_ROUTE_RETENTION_MS) {
        this.messageReceiptRoutes.delete(messageId);
      }
    }
  }

  private clearMessageReceiptRoutesForSession(sessionKey: string): void {
    for (const [messageId, route] of this.messageReceiptRoutes) {
      if (route.from === sessionKey || route.to === sessionKey) {
        this.messageReceiptRoutes.delete(messageId);
      }
    }
  }

  private findSessions(nameOrId: string, scopeId: string | undefined): ConnectedSession[] {
    const byId = this.sessions.get(scopedSessionKey(scopeId, nameOrId));
    if (byId) {
      return [byId];
    }

    const lowerName = nameOrId.toLowerCase();
    const byName = Array.from(this.sessions.values()).filter(session => sameScope(session.scopeId, scopeId) && session.info.name?.toLowerCase() === lowerName);
    if (byName.length > 0) {
      return byName;
    }

    return Array.from(this.sessions.entries())
      .filter(([, session]) => sameScope(session.scopeId, scopeId) && session.info.id.startsWith(nameOrId))
      .map(([, session]) => session);
  }

  private findDisconnectedSessions(nameOrId: string, scopeId: string | undefined): DisconnectedSession[] {
    this.pruneDisconnectedSessions();
    const byId = this.disconnectedSessions.get(scopedSessionKey(scopeId, nameOrId));
    if (byId) {
      return [byId];
    }

    const lowerName = nameOrId.toLowerCase();
    const byName = Array.from(this.disconnectedSessions.values()).filter(session => sameScope(session.scopeId, scopeId) && session.info.name?.toLowerCase() === lowerName);
    if (byName.length > 0) {
      return byName;
    }

    return Array.from(this.disconnectedSessions.entries())
      .filter(([, session]) => sameScope(session.scopeId, scopeId) && session.info.id.startsWith(nameOrId))
      .map(([, session]) => session);
  }

  private findUniqueLiveSessionForDisconnectedSession(disconnected: DisconnectedSession, senderKey?: string): ConnectedSession | null {
    const matches = this.findLiveSessionsSharingMailboxIdentity(disconnected)
      .filter((session) => session.key !== senderKey);
    return matches.length === 1 ? matches[0]! : null;
  }

  /**
   * Mailbox identity is an explicit name plus directory, never name alone. A
   * runtime fallback alias is derived from the session id rather than chosen as
   * a durable identity, so it must not transfer mail to another process. This
   * also prevents two unnamed UUIDv7 sessions started close together from
   * inheriting each other's mailbox through a shared short alias.
   *
   * Directories compare through sameCwd so a relaunch that reports the same
   * directory differently (trailing slash, "."/"..", or a symlink such as macOS
   * /tmp vs /private/tmp) still matches.
   */
  private findLiveSessionsSharingMailboxIdentity(sessionInfo: ConnectedSession | DisconnectedSession): ConnectedSession[] {
    const lowerName = sessionInfo.info.name?.toLowerCase();
    if (!lowerName || sessionInfo.info.runtimeFallbackAlias) {
      return [];
    }
    return Array.from(this.sessions.values()).filter(session =>
      sameScope(session.scopeId, sessionInfo.scopeId)
      && !session.info.runtimeFallbackAlias
      && session.info.name?.toLowerCase() === lowerName
      && sameCwd(session.info.cwd, sessionInfo.info.cwd)
    );
  }

  private broadcast(msg: BrokerMessage, exclude?: string, scopeId?: string): void {
    for (const [id, session] of this.sessions) {
      if (id !== exclude && sameScope(session.scopeId, scopeId)) {
        writeMessage(session.socket, msg);
      }
    }
  }

  private validateExtensionCapability(cap: unknown): cap is ExtensionCapability {
    if (typeof cap !== "object" || cap === null) {
      return false;
    }
    const c = cap as Record<string, unknown>;
    if (typeof c.namespace !== "string" || typeof c.ownerEligible !== "boolean") {
      return false;
    }
    return this.validateNamespace(c.namespace);
  }

  private validateNamespace(ns: string): boolean {
    // ^[a-z0-9][a-z0-9._/-]{0,63}$
    if (ns.length === 0 || ns.length > 64) {
      return false;
    }
    if (!/^[a-z0-9]/.test(ns)) {
      return false;
    }
    if (!/^[a-z0-9][a-z0-9._/-]*$/.test(ns)) {
      return false;
    }
    return true;
  }

  private recomputeNamespaceOwners(): void {
    const namespaces = new Map<string, { namespace: string; scopeId?: string }>();
    for (const [key, owner] of this.namespaceOwners) {
      namespaces.set(key, {
        namespace: owner.namespace,
        ...(owner.scopeId ? { scopeId: owner.scopeId } : {}),
      });
    }
    for (const session of this.sessions.values()) {
      for (const extension of session.extensions ?? []) {
        namespaces.set(scopedExtensionKey(session.scopeId, extension.namespace), {
          namespace: extension.namespace,
          ...(session.scopeId ? { scopeId: session.scopeId } : {}),
        });
      }
    }

    // For each namespace, elect owner by (startedAt, sessionId).
    for (const [namespaceKey, scopedNamespace] of namespaces) {
      const { namespace, scopeId } = scopedNamespace;
      const candidates: Array<{ sessionKey: string; session: ConnectedSession }> = [];
      for (const [sessionKey, session] of this.sessions) {
        if (session.extensions) {
          const hasNamespace = session.extensions.some(
            (ext) => sameScope(session.scopeId, scopeId) && ext.namespace === namespace && ext.ownerEligible
          );
          if (hasNamespace) {
            candidates.push({ sessionKey, session });
          }
        }
      }

      if (candidates.length === 0) {
        if (this.namespaceOwners.delete(namespaceKey)) {
          for (const session of this.sessions.values()) {
            const isCapable = sameScope(session.scopeId, scopeId)
              && session.extensions?.some((extension) => extension.namespace === namespace);
            if (isCapable) {
              writeMessage(session.socket, { type: "extension_owner", namespace });
            }
          }
        }
        continue;
      }

      // Use broker-owned registration order so clients cannot seize authority
      // by backdating their advertised session start time. Stable-ID socket
      // replacements preserve the original order.
      candidates.sort((a, b) => {
        if (a.session.ownerOrder !== b.session.ownerOrder) {
          return a.session.ownerOrder - b.session.ownerOrder;
        }
        return a.session.info.id.localeCompare(b.session.info.id);
      });

      const winner = candidates[0];
      const existing = this.namespaceOwners.get(namespaceKey);

      const ownerChanged = !existing || existing.sessionKey !== winner.sessionKey;
      const socketChanged = existing && existing.socket !== winner.session.socket;

      if (ownerChanged || socketChanged) {
        const epoch = randomUUID();
        this.namespaceOwners.set(namespaceKey, {
          namespace,
          sessionKey: winner.sessionKey,
          sessionId: winner.session.info.id,
          socket: winner.session.socket,
          epoch,
          ...(scopeId ? { scopeId } : {}),
        });

        for (const session of this.sessions.values()) {
          if (session.extensions?.length) {
            const isCapable = sameScope(session.scopeId, scopeId)
              && session.extensions.some((ext) => ext.namespace === namespace);
            if (isCapable) {
              writeMessage(session.socket, {
                type: "extension_owner",
                namespace,
                ownerId: winner.session.info.id,
                ownerEpoch: epoch,
              });
            }
          }
        }
      }
    }
  }

  private handleExtensionPublish(
    socket: net.Socket,
    currentKey: string | null,
    msg: Record<string, unknown>
  ): void {
    if (!currentKey) {
      throw new Error("Received extension_publish before register");
    }

    const session = this.sessions.get(currentKey);
    if (!session || session.socket !== socket) {
      writeMessage(socket, { type: "error", error: "Session not found" });
      return;
    }

    if (!session.extensions?.length) {
      writeMessage(socket, { type: "error", error: "Session has not advertised extension capability" });
      return;
    }

    const namespace = msg.namespace;
    const audience = msg.audience;
    const ownerOnly = msg.ownerOnly === true;
    const ownerEpoch = msg.ownerEpoch;
    const payload = msg.payload;

    if (typeof namespace !== "string" || !this.validateNamespace(namespace)) {
      writeMessage(socket, { type: "error", error: "Invalid namespace" });
      return;
    }

    if (audience !== "owner" && audience !== "capable") {
      writeMessage(socket, { type: "error", error: "Invalid audience" });
      return;
    }

    const payloadSize = serializedPayloadSize(payload);
    if (payloadSize === null || payloadSize > MAX_EXTENSION_MESSAGE_BYTES) {
      writeMessage(socket, { type: "error", error: "Invalid extension payload or payload exceeds 16 KiB limit" });
      return;
    }

    // Verify sender has capability for this namespace
    const hasCapability = session.extensions?.some((ext) => ext.namespace === namespace);
    if (!hasCapability) {
      writeMessage(socket, { type: "error", error: "Sender does not have capability for this namespace" });
      return;
    }

    const owner = this.namespaceOwners.get(scopedExtensionKey(session.scopeId, namespace));
    if ((audience === "owner" || ownerOnly) && !owner) {
      writeMessage(socket, { type: "error", error: "No owner for this namespace" });
      return;
    }

    // For owner-only messages, validate exact socket and epoch
    if (ownerOnly && owner) {
      if (typeof ownerEpoch !== "string") {
        writeMessage(socket, { type: "error", error: "ownerEpoch required for owner-only messages" });
        return;
      }
      if (currentKey !== owner.sessionKey || socket !== owner.socket || ownerEpoch !== owner.epoch) {
        writeMessage(socket, { type: "error", error: "Owner validation failed" });
        return;
      }
    }

    // Route message to appropriate audience
    for (const [recipientId, recipientSession] of this.sessions) {
      if (!sameScope(recipientSession.scopeId, session.scopeId)) {
        continue;
      }
      if (!recipientSession.extensions?.length) {
        continue;
      }

      const isCapable = recipientSession.extensions.some((ext) => ext.namespace === namespace);
      if (!isCapable) {
        continue;
      }

      const shouldReceive =
        audience === "capable" ||
        (audience === "owner" && owner !== undefined &&
          recipientId === owner.sessionKey &&
          recipientSession.socket === owner.socket);

      if (shouldReceive) {
        writeMessage(recipientSession.socket, {
          type: "extension_message",
          namespace,
          fromSessionId: session.info.id,
          ...(owner ? { ownerId: owner.sessionId, ownerEpoch: owner.epoch } : {}),
          payload,
        });
      }
    }
  }

  private handleExtensionStateCommit(
    socket: net.Socket,
    currentKey: string | null,
    msg: Record<string, unknown>
  ): void {
    if (!currentKey) {
      throw new Error("Received extension_state_commit before register");
    }

    const session = this.sessions.get(currentKey);
    if (!session || session.socket !== socket) {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace: String(msg.namespace || ""),
        committed: false,
        revision: 0,
        reason: "Session not found",
      });
      return;
    }

    if (!session.extensions?.length) {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace: String(msg.namespace || ""),
        committed: false,
        revision: 0,
        reason: "Session has not advertised extension capability",
      });
      return;
    }

    const namespace = msg.namespace;
    const ownerEpoch = msg.ownerEpoch;
    const expectedRevision = msg.expectedRevision;
    const payload = msg.payload;

    if (typeof namespace !== "string" || !this.validateNamespace(namespace)) {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace: String(namespace),
        committed: false,
        revision: 0,
        reason: "Invalid namespace",
      });
      return;
    }
    const stateNamespace = scopedExtensionStateNamespace(session.scopeId, namespace);

    if (typeof ownerEpoch !== "string") {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace,
        committed: false,
        revision: this.extensionStateManager.getCurrentRevision(stateNamespace),
        reason: "Invalid ownerEpoch",
      });
      return;
    }

    if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace,
        committed: false,
        revision: this.extensionStateManager.getCurrentRevision(stateNamespace),
        reason: "Invalid expectedRevision",
      });
      return;
    }

    const payloadSize = serializedPayloadSize(payload);
    if (payloadSize === null || payloadSize > MAX_EXTENSION_STATE_BYTES) {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace,
        committed: false,
        revision: this.extensionStateManager.getCurrentRevision(stateNamespace),
        reason: "Invalid extension state or payload exceeds 64 KiB limit",
      });
      return;
    }

    // Verify sender has capability for this namespace
    const hasCapability = session.extensions?.some((ext) => ext.namespace === namespace);
    if (!hasCapability) {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace,
        committed: false,
        revision: this.extensionStateManager.getCurrentRevision(stateNamespace),
        reason: "Sender does not have capability for this namespace",
      });
      return;
    }

    const owner = this.namespaceOwners.get(scopedExtensionKey(session.scopeId, namespace));
    if (!owner) {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace,
        committed: false,
        revision: this.extensionStateManager.getCurrentRevision(stateNamespace),
        reason: "No owner for this namespace",
      });
      return;
    }

    // Validate owner, socket, and epoch
    if (currentKey !== owner.sessionKey || socket !== owner.socket || ownerEpoch !== owner.epoch) {
      writeMessage(socket, {
        type: "extension_state_result",
        namespace,
        committed: false,
        revision: this.extensionStateManager.getCurrentRevision(stateNamespace),
        reason: "Owner validation failed",
      });
      return;
    }

    const result = this.extensionStateManager.commitState(stateNamespace, expectedRevision, payload);

    // Send result to committer
    writeMessage(socket, {
      type: "extension_state_result",
      namespace,
      committed: result.committed,
      revision: result.revision,
      reason: result.reason,
    });

    // If committed, broadcast new state to all capable sessions
    if (result.committed) {
      for (const recipientSession of this.sessions.values()) {
        if (!sameScope(recipientSession.scopeId, session.scopeId)) {
          continue;
        }
        if (!recipientSession.extensions?.length) {
          continue;
        }

        const isCapable = recipientSession.extensions.some((ext) => ext.namespace === namespace);
        if (isCapable) {
          writeMessage(recipientSession.socket, {
            type: "extension_state",
            namespace,
            revision: result.revision,
            payload,
          });
        }
      }
    }
  }

  private shutdown(): void {
    console.log("Broker shutting down");
    for (const session of this.sessions.values()) {
      session.socket.end();
    }
    this.sessions.clear();
    this.askEdges.clear();
    this.messageReceiptRoutes.clear();
    this.disconnectedSessions.clear();
    this.mailboxMessages.length = 0;
    if (typeof LISTEN_TARGET === "string" && process.platform !== "win32") {
      try {
        unlinkSync(LISTEN_TARGET);
      } catch {
        // The socket may already be gone if shutdown started after a disconnect.
      }
    }
    try {
      unlinkSync(PORT_PATH);
    } catch {
      // The TCP endpoint file only exists when opt-in TCP transport is active.
    }
    try {
      unlinkSync(PID_PATH);
    } catch {
      // The PID file may already be gone if startup never completed.
    }
    this.server.close();
    process.exit(0);
  }
}

await assertNoLiveBroker(PID_PATH);
new IntercomBroker().start();
