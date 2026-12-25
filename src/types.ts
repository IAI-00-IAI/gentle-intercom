export const EXTENSION_BUS_FEATURE = "extension-bus-v1";
export const EXACT_SEND_FEATURE = "exact-send-v1";
export const ASK_DEFER_FEATURE = "ask-defer-v1";
export const ROOMS_FEATURE = "rooms-v1";
export const ROOM_LINKS_FEATURE = "room-links-v1";
export const ROOM_VIA_FEATURE = "room-via-v1";
export const ROOM_LINKS_OUTGOING_FEATURE = "room-links-outgoing-v1";

export type RoomLevel = "read" | "comment" | "propose" | "decide" | "admin";

export interface RoomAclEntry {
  participant: string;
  level: RoomLevel;
}

export type RoomEntryKind = "message" | "proposal" | "decision";

/** Self-asserted origin metadata for an entry (display/provenance, not authentication). */
export interface RoomVia {
  device?: string;
  label?: string;
}

export interface RoomLinkFilter {
  kinds?: RoomEntryKind[];
  topics?: string[];
}

/** A destination room forwards entries from `from` under this level and filter. */
export interface RoomLink {
  from: string;
  level: RoomLevel;
  filter?: RoomLinkFilter;
}

/** A link leaving a room: the destination room that accepts entries from it. */
export interface RoomOutgoingLink {
  room: string;
  level: RoomLevel;
  filter?: RoomLinkFilter;
}

/** One immutable entry in a room log. */
export interface RoomEntry {
  seq: number;
  id: string;
  room: string;
  kind: RoomEntryKind;
  from: { id: string; name?: string };
  ts: number;
  text: string;
  replyTo?: string;
  topic?: string;
  basis?: string[];
  supersedes?: string;
  attachments?: Attachment[];
  noWake?: boolean;
  /** Present on entries forwarded from another room: source room, entry id and the rooms traversed. */
  origin?: { room: string; id: string; chain: string[] };
  /** Optional attribution: which device and/or label the entry came through (self-asserted). */
  via?: RoomVia;
}

export interface RoomInfo {
  room: string;
  members: number;
  lastSeq: number;
}

/** What a client asks the broker to append to a room. */
export interface RoomPostInput {
  entryId: string;
  kind: RoomEntryKind;
  text: string;
  replyTo?: string;
  topic?: string;
  basis?: string[];
  supersedes?: string;
  attachments?: Attachment[];
  noWake?: boolean;
  /** Admin-only relay: append as this participant (federated entries). */
  onBehalfOf?: string;
  /** Optional attribution: device and/or label the entry came through (self-asserted). */
  via?: RoomVia;
}
/** Broker refused a register because another live process holds the session id. */
export const SESSION_HELD_ERROR_CODE = "E_SESSION_HELD";

export type DeliveryState = "socket_delivered" | "queued" | "failed" | "unknown";

export interface DeliveryDetails {
  delivery: DeliveryState;
  code?: string;
  retryable: boolean;
  outcomeKnown: boolean;
  /** Set when the broker delivered a reply to an ask that was no longer open as a plain message. */
  demoted?: "late_reply";
}

export type HerdrLocation =
  | {
      status: "current";
      workspace: { id: string; label: string };
      tab: { id: string; label: string };
      paneId: string;
      /** Time when the broker requested the live Herdr snapshot. */
      refreshedAt: number;
    }
  | { status: "not_hosted" }
  | {
      status: "unavailable";
      paneId: string;
      reason: "herdr_unavailable" | "unsupported" | "command_failed" | "pane_missing" | "invalid_response";
      detail?: string;
    };

export interface SessionInfo {
  id: string;
  /** Broker-owned lifetime of this live endpoint. */
  endpointEpoch?: string;
  name?: string;
  /** True only when the extension synthesized name for an unnamed runtime. */
  runtimeFallbackAlias?: boolean;
  cwd: string;
  model: string;
  pid: number;
  startedAt: number;
  lastActivity: number;
  status?: string;
  peerUid?: number;
  trustedLocal?: boolean;
  /** Live context-window usage, pushed via presence from the source session's
   *  getContextUsage(). contextPct is 0..100 (rounded); contextTokens /
   *  contextWindow are raw token counts. All optional: unknown right after a
   *  compaction (before the next assistant response), when no model is selected,
   *  or on older clients that never report it. */
  contextPct?: number;
  contextTokens?: number;
  contextWindow?: number;
  /** tmux pane id (e.g. "%212") of the session's terminal, read from
   *  $TMUX_PANE at registration. Present only when the session runs inside a
   *  tmux pane; absent for cloud, headless, IDE-embedded, or Herdr sessions.
   *  The pane id is immutable for the process lifetime — unlike the window
   *  name, which is mutable — so a peer can live-resolve the current window
   *  from it via tmux when it needs to introspect or drive that pane. */
  tmuxPane?: string;
  /** Launch-time Herdr pane alias. It may differ from the current pane id after a move. */
  herdrPaneId?: string;
  /** herdr-core terminal address (HC_TERMINAL_ID) of a session hosted by the Herdr app. */
  herdrTerminalId?: string;
  /** Present on list responses. `current` is freshly resolved for that request;
   *  other states explicitly distinguish non-Herdr sessions from failures. */
  herdrLocation?: HerdrLocation;
}

export type SessionHolder = Pick<SessionInfo, "pid" | "cwd" | "name">;

export interface CrossMachineOrigin {
  name: string;
  sessionId: string;
  machine: string;
}

export interface CrossMachineProvenance {
  type: "ssh-relay";
  version: 1;
  origin: CrossMachineOrigin;
  trust: "ssh-asserted";
}

export interface Message {
  id: string;
  timestamp: number;
  senderSequence?: number;
  brokerReceivedAt?: number;
  brokerDeliveredAt?: number;
  receiverReceivedAt?: number;
  injectedAt?: number;
  supersedes?: string;
  retryOf?: string;
  replyTo?: string;
  /** Broker-set only: the ask this message answered after the ask was no longer open. Display-only. */
  lateReplyTo?: string;
  expectsReply?: boolean;
  /** Sender asked that this message not start a turn in an idle receiver. */
  noWake?: boolean;
  provenance?: MessageProvenance;
  crossMachine?: CrossMachineProvenance;
  content: {
    text: string;
    attachments?: Attachment[];
  };
  /** Present on room notice messages delivered as inbox mail for offline participants. */
  roomNotice?: { room: string; seq: number; kind: RoomEntryKind; entryId: string };
}

export interface MessageProvenance {
  type: "extension_outbox";
  extensionId: string;
  extensionName: string;
  requestId: string;
}

export interface Attachment {
  type: "file" | "snippet" | "context";
  name: string;
  content: string;
  language?: string;
  sha256?: string;
}

export type MessageReceiptStatus = "receiver_received" | "queued" | "injected" | "acknowledged" | "expired" | "cancelled" | "superseded" | "cancellation_requested";

export interface MessageReceipt {
  messageId: string;
  status: MessageReceiptStatus;
  timestamp: number;
  detail?: string;
}

export type MessageControlAction = "cancel" | "supersede";

export interface MessageControl {
  messageId: string;
  action: MessageControlAction;
  timestamp: number;
  supersededBy?: string;
  detail?: string;
}

export interface ExtensionCapability {
  namespace: string;
  ownerEligible: boolean;
}

export type SessionRegistration = Omit<SessionInfo, "id" | "endpointEpoch" | "peerUid" | "trustedLocal" | "herdrLocation"> & {
  extensions?: ExtensionCapability[];
  /** Broker-only join hint; never returned in the public roster. */
  herdrSessionPath?: string;
  /** The client sends `receiver_received` for every message it is handed, so the broker may wait for it before reporting delivery. */
  acknowledgesReceipts?: boolean;
  /** The client sends a frame at least this often, so the broker may drop it after several silent intervals. */
  livenessIntervalMs?: number;
};

export type ClientMessage =
  | { type: "register"; session: SessionRegistration; sessionId?: string; stateId?: string; scopeId?: string; features?: string[] }
  | { type: "unregister" }
  | { type: "extension_capabilities_update"; extensions: ExtensionCapability[] }
  | { type: "list"; requestId: string }
  | { type: "send"; to: string; message: Message; targetId?: string; targetEpoch?: string }
  | { type: "message_receipt"; receipt: MessageReceipt }
  | { type: "cancel_message"; messageId: string }
  | { type: "cancel_ask"; messageId: string }
  | { type: "defer_ask"; messageId: string; requestId: string }
  | { type: "room_join"; requestId: string; room: string }
  | { type: "room_leave"; requestId: string; room: string }
  | { type: "room_post"; requestId: string; room: string; entry: RoomPostInput }
  | { type: "room_read"; requestId: string; room: string; since?: number; limit?: number }
  | { type: "room_list"; requestId: string }
  | { type: "room_acl"; requestId: string; room: string; action: "list" | "grant" | "revoke"; participant?: string; level?: RoomLevel }
  | { type: "room_links"; requestId: string; room: string; action: "list" | "set" | "remove" | "outgoing"; from?: string; level?: RoomLevel; filter?: RoomLinkFilter }
  | { type: "presence"; name?: string; runtimeFallbackAlias?: boolean; status?: string; model?: string; contextPct?: number | null; contextTokens?: number | null; contextWindow?: number | null }
  | {
      type: "extension_publish";
      namespace: string;
      audience: "owner" | "capable";
      ownerEpoch?: string;
      ownerOnly?: boolean;
      payload: unknown;
    }
  | {
      type: "extension_state_commit";
      namespace: string;
      ownerEpoch: string;
      expectedRevision: number;
      payload: unknown;
    };

export type BrokerMessage =
  | { type: "registered"; sessionId: string; features?: string[] }
  | { type: "sessions"; requestId: string; sessions: SessionInfo[] }
  | { type: "message"; from: SessionInfo; message: Message }
  | { type: "presence_update"; session: SessionInfo }
  | { type: "session_joined"; session: SessionInfo }
  | { type: "session_left"; sessionId: string }
  | { type: "error"; error: string; code?: string; holder?: SessionHolder }
  | ({ type: "delivered"; messageId: string } & DeliveryDetails)
  | ({ type: "delivery_failed"; messageId: string; reason: string } & DeliveryDetails)
  | { type: "message_receipt"; from: SessionInfo; receipt: MessageReceipt }
  | { type: "message_control"; from: SessionInfo; control: MessageControl }
  | { type: "ask_deferred"; messageId: string; fromSessionId: string }
  | { type: "ask_control_result"; requestId: string; action: "defer"; messageId: string; applied: boolean }
  | { type: "room_ack"; requestId: string; room: string; ok: boolean; code?: string; reason?: string; seq?: number; entry?: RoomEntry }
  | { type: "room_entry"; room: string; entry: RoomEntry }
  | { type: "room_entries"; requestId: string; room: string; entries: RoomEntry[]; nextSeq: number }
  | { type: "room_list_result"; requestId: string; rooms: RoomInfo[] }
  | { type: "room_acl_result"; requestId: string; room: string; acl: RoomAclEntry[] }
  | { type: "room_links_result"; requestId: string; room: string; links: RoomLink[]; outgoing?: RoomOutgoingLink[] }
  | { type: "room_error"; requestId: string; room?: string; code: string; reason: string }
  | { type: "extension_owner"; namespace: string; ownerId?: string; ownerEpoch?: string }
  | {
      type: "extension_message";
      namespace: string;
      fromSessionId: string;
      ownerId?: string;
      ownerEpoch?: string;
      payload: unknown;
    }
  | {
      type: "extension_state";
      namespace: string;
      revision: number;
      payload: unknown;
    }
  | {
      type: "extension_state_result";
      namespace: string;
      committed: boolean;
      revision: number;
      reason?: string;
    };
