import { EventEmitter } from "events";
import net from "net";
import { randomUUID } from "crypto";
import { writeMessage, createMessageReader } from "./framing.ts";
import { getBrokerConnectTarget, type BrokerConnectTarget } from "./paths.ts";
import { isMessage, isMessageControl, isMessageReceipt, isSessionInfo } from "./protocol.ts";
import { getIntercomScopeId } from "../config.ts";
import { envRenamed } from "../env-compat.ts";
import { ASK_DEFER_FEATURE, EXACT_SEND_FEATURE, EXTENSION_BUS_FEATURE, ROOM_LINKS_FEATURE, ROOM_LINKS_OUTGOING_FEATURE, ROOMS_FEATURE, SESSION_HELD_ERROR_CODE, type DeliveryDetails } from "../types.ts";
import type {
  Attachment,
  BrokerMessage,
  CrossMachineProvenance,
  ClientMessage,
  Message,
  MessageControl,
  MessageProvenance,
  MessageReceipt,
  RoomAclEntry,
  RoomEntry,
  RoomInfo,
  RoomLevel,
  RoomLink,
  RoomLinkFilter,
  RoomOutgoingLink,
  RoomPostInput,
  SessionInfo,
  SessionHolder,
  SessionRegistration,
} from "../types.ts";

export type RoomReply =
  | { kind: "ack"; ok: boolean; code?: string; reason?: string; seq?: number; entry?: RoomEntry }
  | { kind: "entries"; entries: RoomEntry[]; nextSeq: number }
  | { kind: "list"; rooms: RoomInfo[] }
  | { kind: "acl"; acl: RoomAclEntry[] }
  | { kind: "links"; links: RoomLink[] }
  | { kind: "outgoing-links"; links: RoomOutgoingLink[] }
  | { kind: "error"; code: string; reason: string };

interface SendOptions {
  text: string;
  attachments?: Attachment[];
  replyTo?: string;
  expectsReply?: boolean;
  noWake?: boolean;
  messageId?: string;
  supersedes?: string;
  retryOf?: string;
  provenance?: MessageProvenance;
  crossMachine?: CrossMachineProvenance;
}

export interface SendResult extends DeliveryDetails {
  id: string;
  delivered: boolean;
  reason?: string;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function getLivenessIntervalMs(): number {
  const raw = Number.parseInt(envRenamed("GENTLE_INTERCOM_LIVENESS_INTERVAL_MS", "PI_INTERCOM_LIVENESS_INTERVAL_MS") ?? "", 10);
  return Number.isSafeInteger(raw) && raw > 0 ? raw : 30_000;
}

function getLivenessTimeoutMs(): number {
  const raw = Number.parseInt(envRenamed("GENTLE_INTERCOM_LIVENESS_TIMEOUT_MS", "PI_INTERCOM_LIVENESS_TIMEOUT_MS") ?? "", 10);
  return Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, getLivenessIntervalMs()) : 5_000;
}

function connectToBrokerTarget(target: BrokerConnectTarget): net.Socket {
  return typeof target === "string"
    ? net.connect(target)
    : net.connect({ host: target.host, port: target.port });
}

/** connect() rejected because another live process holds the requested session id. */
export class IntercomSessionHeldError extends Error {
  readonly code = SESSION_HELD_ERROR_CODE;
  constructor(message: string, readonly holder: SessionHolder) {
    super(message);
    this.name = "IntercomSessionHeldError";
  }
}

function parseSessionHolder(value: unknown): SessionHolder {
  const { pid, cwd, name } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof pid !== "number" || typeof cwd !== "string") throw new Error("Invalid session holder");
  return { pid, cwd, ...(typeof name === "string" ? { name } : {}) };
}

export class IntercomClient extends EventEmitter {
  /** Whether this client consumes room_entry pushes; CLI/MCP do not. */
  private readonly advertiseRoomEntries: boolean;
  private socket: net.Socket | null = null;

  constructor(options: { roomEntries?: boolean } = {}) {
    super();
    this.advertiseRoomEntries = options.roomEntries !== false;
  }
  private _sessionId: string | null = null;
  private _features = new Set<string>();
  private pendingSends = new Map<string, { resolve: (r: SendResult) => void; reject: (e: Error) => void }>();
  private pendingLists = new Map<string, { resolve: (sessions: SessionInfo[]) => void; reject: (e: Error) => void }>();
  private pendingAskControls = new Map<string, { resolve: (applied: boolean) => void }>();
  private pendingRooms = new Map<string, { resolve: (reply: RoomReply) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private nextSenderSequence = 1;
  private disconnecting = false;
  private disconnectError: Error | null = null;
  private livenessTimer: NodeJS.Timeout | null = null;
  private livenessInFlight = false;

  private failPending(error: Error): void {
    for (const pending of this.pendingSends.values()) {
      pending.reject(error);
    }
    this.pendingSends.clear();
    for (const pending of this.pendingLists.values()) {
      pending.reject(error);
    }
    this.pendingLists.clear();
    for (const pending of this.pendingAskControls.values()) {
      pending.resolve(false);
    }
    this.pendingAskControls.clear();
    for (const pending of this.pendingRooms.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRooms.clear();
  }

  get sessionId(): string | null {
    return this._sessionId;
  }

  supportsFeature(feature: string): boolean {
    return this._features.has(feature);
  }

  isConnected(): boolean {
    const socket = this.socket;
    return Boolean(socket && this._sessionId && !this.disconnecting && !socket.destroyed && !socket.writableEnded && socket.writable);
  }

  /**
   * Start the liveness heartbeat. Must be called once the connection is
   * registered. The heartbeat periodically round-trips a lightweight list
   * request and tears down the socket if the broker does not respond within
   * the liveness timeout, so a half-open connection is detected within a
   * bounded window instead of silently lingering forever.
   */
  private startLivenessHeartbeat(): void {
    this.stopLivenessHeartbeat();
    this.livenessTimer = setInterval(() => {
      this.runLivenessProbe();
    }, getLivenessIntervalMs());
    this.livenessTimer.unref?.();
  }

  private stopLivenessHeartbeat(): void {
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
    this.livenessInFlight = false;
  }

  private async runLivenessProbe(): Promise<void> {
    if (this.livenessInFlight || !this.isConnected()) {
      return;
    }
    this.livenessInFlight = true;
    try {
      await this.listSessions({ timeoutMs: getLivenessTimeoutMs() });
    } catch (error) {
      // A timeout or write error means the socket is half-open: the broker is
      // gone but the OS never delivered a close event. Destroy the socket so
      // the onClose handler emits "disconnected" and the extension reconnects.
      const socket = this.socket;
      if (socket && !socket.destroyed) {
        this.disconnectError = toError(error);
        socket.destroy();
      }
    } finally {
      this.livenessInFlight = false;
    }
  }

  private requireActiveSocket(): net.Socket {
    if (this.disconnecting) {
      throw new Error("Client disconnecting");
    }

    const socket = this.socket;
    if (!socket || !this._sessionId) {
      throw new Error("Not connected");
    }

    if (socket.destroyed || socket.writableEnded || !socket.writable) {
      throw new Error("Client disconnected");
    }

    return socket;
  }

  connect(session: SessionRegistration, sessionId?: string): Promise<void> {
    if (this.socket) {
      return Promise.reject(new Error("Already connected"));
    }

    return new Promise((resolve, reject) => {
      let socket: net.Socket;
      let target: BrokerConnectTarget;
      try {
        target = getBrokerConnectTarget();
        socket = connectToBrokerTarget(target);
      } catch (error) {
        reject(toError(error));
        return;
      }
      this.socket = socket;
      this.disconnectError = null;
      let settled = false;
      const timeout = setTimeout(() => {
        if (!this._sessionId) {
          cleanupConnectionAttempt();
          cleanupSocketListeners();
          if (this.socket === socket) {
            this.socket = null;
          }
          socket.destroy();
          reject(new Error("Connection timeout"));
        }
      }, 10000);
      
      let connectionEstablished = false;
      
      const onRegistered = () => {
        settled = true;
        connectionEstablished = true;
        cleanupConnectionAttempt();
        this.startLivenessHeartbeat();
        resolve();
      };
      
      const onError = (err: Error) => {
        settled = true;
        cleanupConnectionAttempt();
        cleanupSocketListeners();
        if (this.socket === socket) {
          this.socket = null;
        }
        socket.destroy();
        reject(err);
      };
      
      const onClose = () => {
        const wasConnecting = !settled && !this._sessionId;
        const wasDisconnecting = this.disconnecting;
        const disconnectError = this.disconnectError ?? new Error("Client disconnected");
        this.disconnecting = false;
        this.stopLivenessHeartbeat();
        cleanupConnectionAttempt();
        cleanupSocketListeners();
        this.failPending(disconnectError);
        if (this.socket === socket) {
          this.socket = null;
        }
        this._sessionId = null;
        this._features.clear();
        this.disconnectError = null;
        if (connectionEstablished && !wasDisconnecting) {
          this.emit("disconnected", disconnectError);
        }
        if (wasConnecting) {
          reject(new Error("Connection closed before registration"));
        }
      };

      const onSocketError = (err: Error) => {
        if (connectionEstablished) {
          this.disconnectError = err;
          this.emit("error", err);
          // A socket error after registration means the connection is dead.
          // Destroy the socket so onClose fires and emits "disconnected",
          // driving the extension's reconnect path. Without this, a half-open
          // socket can linger with isConnected() returning true.
          if (!socket.destroyed) {
            socket.destroy();
          }
        }
      };

      const onReaderError = (error: Error) => {
        if (!connectionEstablished && error.cause instanceof IntercomSessionHeldError) {
          onError(error.cause);
          return;
        }
        const protocolError = new Error(`Intercom protocol error: ${error.message}`, { cause: error });
        if (!connectionEstablished) {
          onError(protocolError);
          return;
        }
        this.disconnectError = protocolError;
        this.emit("error", protocolError);
        socket.destroy();
      };

      const reader = createMessageReader((msg) => {
        this.handleBrokerMessage(msg);
      }, onReaderError);
      
      const cleanupConnectionAttempt = () => {
        this.off("_registered", onRegistered);
        socket.off("error", onError);
        clearTimeout(timeout);
      };

      const cleanupSocketListeners = () => {
        socket.off("data", reader);
        socket.off("error", onSocketError);
        socket.off("close", onClose);
      };
      
      socket.on("data", reader);
      socket.on("error", onError);
      socket.on("close", onClose);
      
      socket.on("error", onSocketError);
      this.once("_registered", onRegistered);
      
      try {
        const scopeId = getIntercomScopeId();
        writeMessage(socket, {
          type: "register",
          session: { ...session, livenessIntervalMs: getLivenessIntervalMs() },
          features: [ASK_DEFER_FEATURE, ...(this.advertiseRoomEntries ? [ROOMS_FEATURE] : [])],
          ...(sessionId ? { sessionId } : {}),
          ...(scopeId ? { scopeId } : {}),
          ...(typeof target === "string" ? {} : { stateId: target.stateId }),
        });
      } catch (error) {
        cleanupConnectionAttempt();
        cleanupSocketListeners();
        if (this.socket === socket) {
          this.socket = null;
        }
        socket.destroy();
        reject(toError(error));
      }
    });
  }

  private handleBrokerMessage(msg: unknown): void {
    if (typeof msg !== "object" || msg === null || !("type" in msg) || typeof msg.type !== "string") {
      throw new Error("Invalid broker message");
    }

    const brokerMessage = msg as { type: string } & Record<string, unknown>;

    if (this._sessionId === null && brokerMessage.type !== "registered" && brokerMessage.type !== "error") {
      throw new Error(`Received ${brokerMessage.type} before registered`);
    }

    switch (brokerMessage.type) {
      case "registered": {
        if (typeof brokerMessage.sessionId !== "string") {
          throw new Error("Invalid registered message");
        }

        if (this._sessionId !== null) {
          throw new Error("Received duplicate registered message");
        }

        if (
          brokerMessage.features !== undefined
          && (!Array.isArray(brokerMessage.features) || !brokerMessage.features.every((feature) => typeof feature === "string"))
        ) {
          throw new Error("Invalid registered features");
        }

        this._sessionId = brokerMessage.sessionId;
        this._features = new Set((brokerMessage.features as string[] | undefined) ?? []);
        const registered: BrokerMessage = {
          type: "registered",
          sessionId: brokerMessage.sessionId,
          ...(this._features.size > 0 ? { features: [...this._features] } : {}),
        };
        this.emit("broker_message", registered);
        this.emit("_registered", registered);
        break;
      }

      case "sessions": {
        const { requestId, sessions } = brokerMessage;
        if (typeof requestId !== "string" || !Array.isArray(sessions) || !sessions.every(isSessionInfo)) {
          throw new Error("Invalid sessions message");
        }

        const pending = this.pendingLists.get(requestId);
        if (!pending) {
          // Late list responses can still arrive after the caller has already timed out.
          return;
        }

        this.pendingLists.delete(requestId);
        pending.resolve(sessions);
        break;
      }

      case "message": {
        const { from, message } = brokerMessage;
        if (!isSessionInfo(from) || !isMessage(message)) {
          throw new Error("Invalid message event");
        }

        this.emit("message", from, message);
        break;
      }

      case "delivered": {
        const { messageId, delivery, retryable, outcomeKnown } = brokerMessage;
        if (typeof messageId !== "string" || (delivery !== undefined && delivery !== "socket_delivered" && delivery !== "queued") || (retryable !== undefined && typeof retryable !== "boolean") || (outcomeKnown !== undefined && typeof outcomeKnown !== "boolean")) {
          throw new Error("Invalid delivered message");
        }

        const pending = this.pendingSends.get(messageId);
        if (!pending) {
          // Late send responses are harmless once the caller has already timed out.
          return;
        }

        this.pendingSends.delete(messageId);
        pending.resolve({ id: messageId, delivered: true, delivery: delivery === "queued" ? "queued" : "socket_delivered", retryable: retryable === true, outcomeKnown: outcomeKnown !== false, ...(typeof brokerMessage.code === "string" ? { code: brokerMessage.code } : {}), ...(brokerMessage.demoted === "late_reply" ? { demoted: "late_reply" as const } : {}) });
        break;
      }

      case "delivery_failed": {
        const { messageId, reason, delivery, retryable, outcomeKnown } = brokerMessage;
        if (typeof messageId !== "string" || typeof reason !== "string" || (delivery !== undefined && delivery !== "failed" && delivery !== "unknown") || (retryable !== undefined && typeof retryable !== "boolean") || (outcomeKnown !== undefined && typeof outcomeKnown !== "boolean")) {
          throw new Error("Invalid delivery_failed message");
        }

        const pending = this.pendingSends.get(messageId);
        if (!pending) {
          // Late send responses are harmless once the caller has already timed out.
          return;
        }

        this.pendingSends.delete(messageId);
        pending.resolve({ id: messageId, delivered: false, reason, delivery: delivery === "unknown" ? "unknown" : "failed", retryable: retryable === true, outcomeKnown: outcomeKnown !== false, ...(typeof brokerMessage.code === "string" ? { code: brokerMessage.code } : {}) });
        break;
      }

      case "message_receipt": {
        if (!isSessionInfo(brokerMessage.from) || !isMessageReceipt(brokerMessage.receipt)) {
          throw new Error("Invalid message_receipt event");
        }
        this.emit("broker_message", brokerMessage as BrokerMessage);
        this.emit("message_receipt", brokerMessage.from, brokerMessage.receipt);
        break;
      }

      case "message_control": {
        if (!isSessionInfo(brokerMessage.from) || !isMessageControl(brokerMessage.control)) {
          throw new Error("Invalid message_control event");
        }
        this.emit("broker_message", brokerMessage as BrokerMessage);
        this.emit("message_control", brokerMessage.from, brokerMessage.control);
        break;
      }

      case "ask_control_result": {
        if (
          typeof brokerMessage.requestId !== "string"
          || brokerMessage.action !== "defer"
          || typeof brokerMessage.messageId !== "string"
          || typeof brokerMessage.applied !== "boolean"
        ) {
          throw new Error("Invalid ask_control_result");
        }
        const pending = this.pendingAskControls.get(brokerMessage.requestId);
        if (!pending) {
          // A late control result after the caller stopped waiting is harmless.
          return;
        }
        this.pendingAskControls.delete(brokerMessage.requestId);
        pending.resolve(brokerMessage.applied);
        break;
      }

      case "ask_deferred": {
        if (typeof brokerMessage.messageId !== "string" || typeof brokerMessage.fromSessionId !== "string") {
          throw new Error("Invalid ask_deferred");
        }
        this.emit("broker_message", brokerMessage as BrokerMessage);
        this.emit("ask_deferred", brokerMessage.messageId, brokerMessage.fromSessionId);
        break;
      }

      case "room_ack": {
        if (typeof brokerMessage.requestId !== "string" || typeof brokerMessage.room !== "string" || typeof brokerMessage.ok !== "boolean") {
          throw new Error("Invalid room_ack");
        }
        this.resolveRoom(brokerMessage.requestId, {
          kind: "ack",
          ok: brokerMessage.ok,
          ...(typeof brokerMessage.code === "string" ? { code: brokerMessage.code } : {}),
          ...(typeof brokerMessage.reason === "string" ? { reason: brokerMessage.reason } : {}),
          ...(typeof brokerMessage.seq === "number" ? { seq: brokerMessage.seq } : {}),
          ...(brokerMessage.entry !== undefined ? { entry: brokerMessage.entry as RoomEntry } : {}),
        });
        break;
      }

      case "room_entries": {
        if (typeof brokerMessage.requestId !== "string" || typeof brokerMessage.room !== "string" || !Array.isArray(brokerMessage.entries) || typeof brokerMessage.nextSeq !== "number") {
          throw new Error("Invalid room_entries");
        }
        this.resolveRoom(brokerMessage.requestId, { kind: "entries", entries: brokerMessage.entries as RoomEntry[], nextSeq: brokerMessage.nextSeq });
        break;
      }

      case "room_list_result": {
        if (typeof brokerMessage.requestId !== "string" || !Array.isArray(brokerMessage.rooms)) {
          throw new Error("Invalid room_list_result");
        }
        this.resolveRoom(brokerMessage.requestId, { kind: "list", rooms: brokerMessage.rooms as RoomInfo[] });
        break;
      }

      case "room_acl_result": {
        if (typeof brokerMessage.requestId !== "string" || typeof brokerMessage.room !== "string" || !Array.isArray(brokerMessage.acl)) {
          throw new Error("Invalid room_acl_result");
        }
        this.resolveRoom(brokerMessage.requestId, { kind: "acl", acl: brokerMessage.acl as RoomAclEntry[] });
        break;
      }

      case "room_links_result": {
        if (typeof brokerMessage.requestId !== "string" || typeof brokerMessage.room !== "string" || !Array.isArray(brokerMessage.links)) {
          throw new Error("Invalid room_links_result");
        }
        if (Array.isArray(brokerMessage.outgoing)) {
          this.resolveRoom(brokerMessage.requestId, { kind: "outgoing-links", links: brokerMessage.outgoing as RoomOutgoingLink[] });
          break;
        }
        this.resolveRoom(brokerMessage.requestId, { kind: "links", links: brokerMessage.links as RoomLink[] });
        break;
      }

      case "room_error": {
        if (typeof brokerMessage.requestId !== "string" || typeof brokerMessage.code !== "string" || typeof brokerMessage.reason !== "string") {
          throw new Error("Invalid room_error");
        }
        this.resolveRoom(brokerMessage.requestId, { kind: "error", code: brokerMessage.code, reason: brokerMessage.reason });
        break;
      }

      case "room_entry": {
        if (typeof brokerMessage.room !== "string" || typeof brokerMessage.entry !== "object" || brokerMessage.entry === null) {
          throw new Error("Invalid room_entry");
        }
        this.emit("broker_message", brokerMessage as BrokerMessage);
        this.emit("room_entry", brokerMessage.room, brokerMessage.entry as RoomEntry);
        break;
      }

      case "session_joined": {
        if (!isSessionInfo(brokerMessage.session)) {
          throw new Error("Invalid session_joined message");
        }

        const message: BrokerMessage = { type: "session_joined", session: brokerMessage.session };
        this.emit("broker_message", message);
        this.emit("session_joined", brokerMessage.session);
        break;
      }

      case "session_left": {
        if (typeof brokerMessage.sessionId !== "string") {
          throw new Error("Invalid session_left message");
        }

        const message: BrokerMessage = { type: "session_left", sessionId: brokerMessage.sessionId };
        this.emit("broker_message", message);
        this.emit("session_left", brokerMessage.sessionId);
        break;
      }

      case "presence_update": {
        if (!isSessionInfo(brokerMessage.session)) {
          throw new Error("Invalid presence_update message");
        }

        const message: BrokerMessage = { type: "presence_update", session: brokerMessage.session };
        this.emit("broker_message", message);
        this.emit("presence_update", brokerMessage.session);
        break;
      }

      case "error": {
        if (typeof brokerMessage.error !== "string") {
          throw new Error("Invalid error message");
        }

        if (this._sessionId === null) {
          if (brokerMessage.code === SESSION_HELD_ERROR_CODE) {
            throw new IntercomSessionHeldError(brokerMessage.error, parseSessionHolder(brokerMessage.holder));
          }
          throw new Error(brokerMessage.error);
        }
        this.emit("error", new Error(brokerMessage.error));
        break;
      }

      case "extension_owner": {
        const hasOwnerId = typeof brokerMessage.ownerId === "string";
        const hasOwnerEpoch = typeof brokerMessage.ownerEpoch === "string";
        if (
          typeof brokerMessage.namespace !== "string"
          || hasOwnerId !== hasOwnerEpoch
          || (brokerMessage.ownerId !== undefined && !hasOwnerId)
          || (brokerMessage.ownerEpoch !== undefined && !hasOwnerEpoch)
        ) {
          throw new Error("Invalid extension_owner message");
        }
        this.emit("broker_message", brokerMessage as BrokerMessage);
        this.emit("extension_owner", brokerMessage);
        break;
      }

      case "extension_message": {
        const hasOwnerId = typeof brokerMessage.ownerId === "string";
        const hasOwnerEpoch = typeof brokerMessage.ownerEpoch === "string";
        if (
          typeof brokerMessage.namespace !== "string"
          || typeof brokerMessage.fromSessionId !== "string"
          || hasOwnerId !== hasOwnerEpoch
          || (brokerMessage.ownerId !== undefined && !hasOwnerId)
          || (brokerMessage.ownerEpoch !== undefined && !hasOwnerEpoch)
        ) {
          throw new Error("Invalid extension_message");
        }
        this.emit("broker_message", brokerMessage as BrokerMessage);
        this.emit("extension_message", brokerMessage);
        break;
      }

      case "extension_state": {
        if (
          typeof brokerMessage.namespace !== "string"
          || !Number.isSafeInteger(brokerMessage.revision)
          || Number(brokerMessage.revision) < 0
        ) {
          throw new Error("Invalid extension_state");
        }
        this.emit("broker_message", brokerMessage as BrokerMessage);
        this.emit("extension_state", brokerMessage);
        break;
      }

      case "extension_state_result": {
        if (
          typeof brokerMessage.namespace !== "string"
          || typeof brokerMessage.committed !== "boolean"
          || !Number.isSafeInteger(brokerMessage.revision)
          || Number(brokerMessage.revision) < 0
          || (brokerMessage.reason !== undefined && typeof brokerMessage.reason !== "string")
        ) {
          throw new Error("Invalid extension_state_result");
        }
        this.emit("broker_message", brokerMessage as BrokerMessage);
        this.emit("extension_state_result", brokerMessage);
        break;
      }

      default:
        throw new Error(`Unknown broker message type: ${brokerMessage.type}`);
    }
  }

  async disconnect(): Promise<void> {
    const socket = this.socket;
    if (!socket) {
      return;
    }

    this.disconnecting = true;
    this.disconnectError = null;
    this.stopLivenessHeartbeat();
    this.failPending(new Error("Client disconnected"));

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        socket.off("close", onClose);
        socket.off("error", onError);
        resolve();
      };
      const onClose = () => finish();
      const onError = () => {
        socket.destroy();
      };
      const timeout = setTimeout(() => {
        socket.destroy();
      }, 2000);

      socket.once("close", onClose);
      socket.once("error", onError);

      try {
        writeMessage(socket, { type: "unregister" });
        socket.end();
      } catch {
        // Disconnect should still finish even if the unregister write fails.
        socket.destroy();
      }
    });
  }

  updateExtensionCapabilities(extensions: SessionRegistration["extensions"]): void {
    if (!this.supportsFeature(EXTENSION_BUS_FEATURE)) return;
    const socket = this.requireActiveSocket();
    writeMessage(socket, { type: "extension_capabilities_update", extensions: extensions ?? [] });
  }

  listSessions(options: { timeoutMs?: number } = {}): Promise<SessionInfo[]> {
    let socket: net.Socket;
    try {
      socket = this.requireActiveSocket();
    } catch (error) {
      return Promise.reject(toError(error));
    }
    
    return new Promise((resolve, reject) => {
      const requestId = randomUUID();
      const wrappedResolve = (sessions: SessionInfo[]) => {
        clearTimeout(timeout);
        resolve(sessions);
      };
      const wrappedReject = (error: Error) => {
        clearTimeout(timeout);
        reject(error);
      };
      const timeout = setTimeout(() => {
        if (this.pendingLists.has(requestId)) {
          this.pendingLists.delete(requestId);
          wrappedReject(new Error("List sessions timeout"));
        }
      }, options.timeoutMs ?? 5000);
      this.pendingLists.set(requestId, { resolve: wrappedResolve, reject: wrappedReject });
      try {
        writeMessage(socket, { type: "list", requestId });
      } catch (error) {
        clearTimeout(timeout);
        this.pendingLists.delete(requestId);
        reject(toError(error));
      }
    });
  }

  async send(to: string, options: SendOptions): Promise<SendResult> {
    let socket: net.Socket;
    try {
      socket = this.requireActiveSocket();
    } catch (error) {
      throw toError(error);
    }
    
    const messageId = options.messageId ?? randomUUID();
    const message: Message = {
      id: messageId,
      timestamp: Date.now(),
      senderSequence: this.nextSenderSequence++,
      supersedes: options.supersedes,
      retryOf: options.retryOf,
      replyTo: options.replyTo,
      expectsReply: options.expectsReply,
      noWake: options.noWake,
      provenance: options.provenance,
      crossMachine: options.crossMachine,
      content: {
        text: options.text,
        attachments: options.attachments,
      },
    };

    const sendOnce = (targetId?: string, targetEpoch?: string): Promise<SendResult> => new Promise((resolve, reject) => {
      const wrappedResolve = (result: SendResult) => {
        clearTimeout(timeout);
        resolve(result);
      };
      const wrappedReject = (error: Error) => {
        clearTimeout(timeout);
        reject(error);
      };
      const timeout = setTimeout(() => {
        if (this.pendingSends.has(messageId)) {
          this.pendingSends.delete(messageId);
          wrappedReject(new Error("Send timeout"));
        }
      }, 10000);
      this.pendingSends.set(messageId, { resolve: wrappedResolve, reject: wrappedReject });

      try {
        writeMessage(socket, { type: "send", to, message, ...(targetId && targetEpoch ? { targetId, targetEpoch } : {}) });
      } catch (error) {
        clearTimeout(timeout);
        this.pendingSends.delete(messageId);
        reject(toError(error));
      }
    });

    if (!this.supportsFeature(EXACT_SEND_FEATURE) || options.replyTo) {
      return sendOnce();
    }

    const resolveTarget = async (): Promise<{ id: string; epoch: string } | null> => {
      const sessions = await this.listSessions();
      const byId = sessions.find((session) => session.id === to);
      const byName = byId ? [] : sessions.filter((session) => session.name?.toLowerCase() === to.toLowerCase());
      const byPrefix = byId || byName.length > 0 ? [] : sessions.filter((session) => session.id.startsWith(to));
      const matches = byId ? [byId] : byName.length > 0 ? byName : byPrefix;
      const target = matches.length === 1 ? matches[0]! : null;
      return target?.endpointEpoch ? { id: target.id, epoch: target.endpointEpoch } : null;
    };

    const target = await resolveTarget();
    if (!target) return sendOnce();
    const result = await sendOnce(target.id, target.epoch);
    if (result.code !== "E_TARGET_REBOUND") return result;
    const reboundTarget = await resolveTarget();
    return reboundTarget ? sendOnce(reboundTarget.id, reboundTarget.epoch) : result;
  }

  cancelMessage(messageId: string): Promise<SendResult> {
    let socket: net.Socket;
    try {
      socket = this.requireActiveSocket();
    } catch (error) {
      return Promise.reject(toError(error));
    }

    return new Promise((resolve, reject) => {
      const wrappedResolve = (result: SendResult) => {
        clearTimeout(timeout);
        resolve(result);
      };
      const wrappedReject = (error: Error) => {
        clearTimeout(timeout);
        reject(error);
      };
      const timeout = setTimeout(() => {
        if (this.pendingSends.has(messageId)) {
          this.pendingSends.delete(messageId);
          wrappedReject(new Error("Cancel timeout"));
        }
      }, 10000);
      this.pendingSends.set(messageId, { resolve: wrappedResolve, reject: wrappedReject });

      try {
        writeMessage(socket, { type: "cancel_message", messageId });
      } catch (error) {
        clearTimeout(timeout);
        this.pendingSends.delete(messageId);
        reject(toError(error));
      }
    });
  }

  sendMessageReceipt(receipt: MessageReceipt): void {
    if (this.disconnecting) {
      return;
    }

    const socket = this.socket;
    if (!socket || !this._sessionId || socket.destroyed || socket.writableEnded || !socket.writable) {
      return;
    }

    writeMessage(socket, { type: "message_receipt", receipt });
  }

  cancelAsk(messageId: string): void {
    if (this.disconnecting) {
      return;
    }

    const socket = this.socket;
    if (!socket || !this._sessionId || socket.destroyed || socket.writableEnded || !socket.writable) {
      return;
    }

    try {
      writeMessage(socket, { type: "cancel_ask", messageId });
    } catch {
      // Cancellation is best-effort; local waiter cleanup must still proceed.
    }
  }

  /**
   * Ask the broker to turn this sender's blocking ask edge into a deferred one.
   * Resolves true only when the broker confirmed the change; an older broker that
   * does not advertise ask-defer is never sent the frame (it would reject it).
   */
  deferAsk(messageId: string): Promise<boolean> {
    if (this.disconnecting || !this.supportsFeature(ASK_DEFER_FEATURE)) {
      return Promise.resolve(false);
    }
    const socket = this.socket;
    if (!socket || !this._sessionId || socket.destroyed || socket.writableEnded || !socket.writable) {
      return Promise.resolve(false);
    }
    const requestId = randomUUID();
    return new Promise((resolve) => {
      let timeout: NodeJS.Timeout | undefined;
      const settle = (applied: boolean) => {
        if (timeout) clearTimeout(timeout);
        this.pendingAskControls.delete(requestId);
        resolve(applied);
      };
      timeout = setTimeout(() => settle(false), 2000);
      timeout.unref?.();
      this.pendingAskControls.set(requestId, { resolve: settle });
      try {
        writeMessage(socket, { type: "defer_ask", messageId, requestId });
      } catch {
        settle(false);
      }
    });
  }

  /** Send one room request and wait for its broker reply (ack, entries, list, acl or error). */
  private roomRequest(message: Extract<ClientMessage, { type: "room_join" | "room_leave" | "room_post" | "room_read" | "room_list" | "room_acl" | "room_links" }>, timeoutMs = 5000): Promise<RoomReply> {
    let socket: net.Socket;
    try {
      if (!this.supportsFeature(ROOMS_FEATURE)) {
        throw new Error(`Connected broker does not support ${ROOMS_FEATURE}`);
      }
      socket = this.requireActiveSocket();
    } catch (error) {
      return Promise.reject(toError(error));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingRooms.delete(message.requestId)) {
          reject(new Error("Room request timeout"));
        }
      }, timeoutMs);
      timer.unref?.();
      this.pendingRooms.set(message.requestId, { resolve: (reply) => { clearTimeout(timer); resolve(reply); }, reject: (error) => { clearTimeout(timer); reject(error); }, timer });
      try {
        writeMessage(socket, message);
      } catch (error) {
        clearTimeout(timer);
        this.pendingRooms.delete(message.requestId);
        reject(toError(error));
      }
    });
  }

  private resolveRoom(requestId: string, reply: RoomReply): void {
    const pending = this.pendingRooms.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingRooms.delete(requestId);
    pending.resolve(reply);
  }

  roomJoin(room: string): Promise<RoomReply> {
    return this.roomRequest({ type: "room_join", requestId: randomUUID(), room });
  }

  roomLeave(room: string): Promise<RoomReply> {
    return this.roomRequest({ type: "room_leave", requestId: randomUUID(), room });
  }

  roomPost(room: string, entry: RoomPostInput): Promise<RoomReply> {
    return this.roomRequest({ type: "room_post", requestId: randomUUID(), room, entry });
  }

  roomRead(room: string, options: { since?: number; limit?: number } = {}): Promise<RoomReply> {
    return this.roomRequest({
      type: "room_read",
      requestId: randomUUID(),
      room,
      ...(options.since !== undefined ? { since: options.since } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    });
  }

  roomList(): Promise<RoomReply> {
    return this.roomRequest({ type: "room_list", requestId: randomUUID() });
  }

  roomAcl(room: string, action: "list" | "grant" | "revoke", options: { participant?: string; level?: RoomLevel } = {}): Promise<RoomReply> {
    return this.roomRequest({
      type: "room_acl",
      requestId: randomUUID(),
      room,
      action,
      ...(options.participant !== undefined ? { participant: options.participant } : {}),
      ...(options.level !== undefined ? { level: options.level } : {}),
    });
  }

  roomLinks(room: string, action: "list" | "set" | "remove" | "outgoing", options: { from?: string; level?: RoomLevel; filter?: RoomLinkFilter } = {}): Promise<RoomReply> {
    // Links arrived after rooms-v1 existed: an older broker advertises rooms-v1 and would
    // treat the room_links frame as an unknown client message and drop the socket.
    if (!this.supportsFeature(ROOM_LINKS_FEATURE)) {
      return Promise.resolve({
        kind: "error",
        code: "E_ROOM_LINKS_UNSUPPORTED",
        reason: "Connected broker does not support room-links-v1",
      });
    }
    if (action === "outgoing" && !this.supportsFeature(ROOM_LINKS_OUTGOING_FEATURE)) {
      return Promise.resolve({
        kind: "error",
        code: "E_ROOM_LINKS_UNSUPPORTED",
        reason: "Connected broker does not support room-links-outgoing-v1",
      });
    }
    return this.roomRequest({
      type: "room_links",
      requestId: randomUUID(),
      room,
      action,
      ...(options.from !== undefined ? { from: options.from } : {}),
      ...(options.level !== undefined ? { level: options.level } : {}),
      ...(options.filter !== undefined ? { filter: options.filter } : {}),
    });
  }

  updatePresence(updates: { name?: string; runtimeFallbackAlias?: boolean; status?: string; model?: string; contextPct?: number | null; contextTokens?: number | null; contextWindow?: number | null }): void {
    if (this.disconnecting) {
      return;
    }

    const socket = this.socket;
    if (!socket || !this._sessionId || socket.destroyed || socket.writableEnded || !socket.writable) {
      return;
    }

    writeMessage(socket, { type: "presence", ...updates });
  }

  sendExtensionMessage(message: Extract<ClientMessage, { type: "extension_publish" | "extension_state_commit" }>): void {
    if (!this.supportsFeature(EXTENSION_BUS_FEATURE)) {
      throw new Error(`Connected broker does not support ${EXTENSION_BUS_FEATURE}`);
    }
    const socket = this.requireActiveSocket();
    writeMessage(socket, message);
  }

  onBrokerMessage(handler: (message: BrokerMessage) => void): () => void {
    this.on("broker_message", handler);
    return () => this.off("broker_message", handler);
  }

  onMessageReceipt(handler: (from: SessionInfo, receipt: MessageReceipt) => void): () => void {
    this.on("message_receipt", handler);
    return () => this.off("message_receipt", handler);
  }

  onMessageControl(handler: (from: SessionInfo, control: MessageControl) => void): () => void {
    this.on("message_control", handler);
    return () => this.off("message_control", handler);
  }
}
