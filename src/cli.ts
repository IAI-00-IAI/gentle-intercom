#!/usr/bin/env -S npx tsx
/**
 * Minimal CLI for scripted access to the local pi-intercom broker.
 *
 * Commands:
 *   npx --yes tsx ~/.pi/agent/npm/node_modules/pi-intercom/cli.ts list [--json]
 *   npx --yes tsx ~/.pi/agent/npm/node_modules/pi-intercom/cli.ts send --to worker --text "build failed" [--no-wake] [--name <bridge-name>] [--json]
 *   npx --yes tsx ~/.pi/agent/npm/node_modules/pi-intercom/cli.ts ask --to worker --text "status?" [--timeout-ms N] [--name <bridge-name>] [--json]
 *
 * The CLI registers as a regular session, so it shows up in the roster and
 * replies can be routed back to it while it stays connected (`ask`).
 *
 * Exit codes: 0 ok | 1 usage, connection, or delivery failure | 2 ask timeout.
 *
 * Because it talks to the same-machine broker only, it can also be run over
 * ssh on a remote machine to bridge coordination without opening any network
 * listener:
 *
 *   ssh myserver 'npx --yes tsx ~/.pi/agent/npm/node_modules/pi-intercom/cli.ts list'
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { getIntercomDirPath } from "./broker/paths.ts";
import { IntercomClient, type RoomReply } from "./broker/client.ts";
import { appendOutbox, buildRoomEnvelope, listOutbox, loadRemoteRooms, recordRemoteEntry, removeOutbox, saveRemoteRooms, type RoomEnvelope } from "./rooms-federation.ts";
import { FEDERATED_WAIT_MS_DEFAULT, FEDERATED_WAIT_MS_MAX, isSafeFederatedSessionId, resolveFederatedOrigin, runFederatedRoomCommand, waitForFederatedResult, type FederatedInboxMessage } from "./rooms-federated-cli.ts";
import { resolveRoomAcl, roomAclAnnotation, roomAclGrantWarning, type RoomAclResolved } from "./rooms-acl.ts";
import { validateRoomAttachments } from "./rooms-attachments.ts";
import { DEFAULT_GATEWAY_OPERATOR, GATEWAY_APPLY_OP, isValidGatewayFingerprint, parseRemoteParticipant, runGatewayApply } from "./rooms-gateway-cli.ts";
import { loadConfig } from "./config.ts";
import { spawnBrokerIfNeeded } from "./broker/spawn.ts";
import {
  parseRelayEnvelope,
  relayMessage,
  relaySenderName,
  resolveOrigin,
  type CrossMachineEnvelope,
} from "./cross-machine-envelope.ts";
import { sendCrossMachine, type CrossMachineDelivery } from "./cross-machine-transport.ts";
import { parseCrossMachineTarget } from "./cross-machine-discovery.ts";
import {
  companionAdminUrl,
  createCompanionDeps,
  parseFederatedTarget,
  sendFederated,
  type FederatedPeerRow,
  type FederatedSendResult,
  type FederatedSession,
  type FederatedTarget,
} from "./federated-transport.ts";
import type { Attachment, CrossMachineProvenance, Message, RoomPostInput, SessionInfo, SessionRegistration } from "./types.ts";

export const CLI_USAGE = `usage: gentle-intercom <list|send|ask> [--to <name|session-id>] [--text <message>]
                        [--timeout-ms <n>] [--no-wake] [--name <session-name>] [--json]
       gentle-intercom inbox [--wait-ms <n>] [--name <operator>] [--json]
       gentle-intercom tail [--seconds <n>] [--name <operator>] [--json]
       gentle-intercom reply --to <name|session-id> --id <message-id> --text <message> [--name <operator>] [--json]
                        operator commands (inbox, tail, reply, room) default to "human"
                        (GENTLE_INTERCOM_OPERATOR_NAME overrides)
       gentle-intercom room <op> ... [--name <operator>] [--json]
                        ops: list | join <room> | leave <room> | post <room> --text <m>
                             propose <room> --topic <t> --text <m> | decide <room> --text <m> [--topic <t>] [--reply-to <id>] [--basis <ids>] [--supersedes <id>]
                             read <room> [--since <seq>] [--limit <n>] | acl <room>
                             grant <room> --participant <p> --level <l> | revoke <room> --participant <p>
                             links <room> [--outgoing] | link <room> --source-room <from> --level <l> [--kinds a,b] [--topics x,y] | unlink <room> --source-room <from>
                             outbox [<room>] | flush [<room>]
                             gateway-apply --remote-participant <id>@fed:<fp8> [--name <gateway>]
                                [--envelope-file <path>]  (default: stdin)
                                stdout JSON: {ok, result, replicates} or {ok:false, code, error}
                        --name is valid on every room op (default "human")
                        post/propose/decide accept [--via-device <d>] [--via-label <l>] (entry attribution)
                        and --attachments-file <json array of Attachment> (local rooms only)
                        room links --outgoing lists the local rooms this room forwards into
       gentle-intercom ensure-broker [--json] [--timeout-ms <n>]
                        start the local broker if needed, without opening a session
       --ensure-broker on list, send, ask, inbox, tail, reply and room starts the broker
                        before connecting
                        (GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS extends the broker idle lifetime)`;

/**
 * How long the CLI waits for a reply, before giving up.
 *
 * Deliberately shorter than the broker's `DEFAULT_ASK_TIMEOUT_MS` (10 minutes, in
 * config.ts): a person at a terminal should not sit for ten minutes, and the broker
 * keeps the ask open that long for the recipient to answer whenever it can.
 *
 * The two are not the same number on purpose, so they are not the same name: they used
 * to be, and a reader could not tell which one a `DEFAULT_ASK_TIMEOUT_MS` meant. The
 * gap between them is covered by cancelling the ask when this one expires, so the pair
 * is not left refused as "already waiting".
 */
export const DEFAULT_CLI_ASK_TIMEOUT_MS = 120_000;

/** The operator's default name; it is also the operator's stable session id. */
export const DEFAULT_OPERATOR_NAME = "human";
/** Overrides the operator name when `--name` is not given. */
export const OPERATOR_NAME_ENV = "GENTLE_INTERCOM_OPERATOR_NAME";
/** Letters, digits, dot, underscore and hyphen: one token, usable as `--to`. */
const OPERATOR_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface CliOptions {
  command: "list" | "send" | "ask" | "relay" | "inbox" | "tail" | "reply" | "room" | "ensure-broker";
  roomOp: string | null;
  room: string | null;
  topic: string | null;
  replyToEntry: string | null;
  supersedesEntry: string | null;
  basis: string[] | null;
  since: number | null;
  roomLimit: number | null;
  participant: string | null;
  level: string | null;
  sourceRoom: string | null;
  viaDevice: string | null;
  viaLabel: string | null;
  linkKinds: string[] | null;
  linkTopics: string[] | null;
  to: string | null;
  text: string | null;
  envelopeStdin: boolean;
  timeoutMs: number;
  name: string;
  json: boolean;
  noWake: boolean;
  /** Start the broker (if absent) before connecting, for commands that talk to it. */
  ensureBroker: boolean;
  /** Room op federated gateway address `<gatewaySessionId>@fed:<fp8>`. */
  host: string | null;
  /** Federated origin session id for `--host` room ops and flush. */
  as: string | null;
  /** True when --wait-ms was passed explicitly. */
  waitMsExplicit: boolean;
  /** `room links`: list the outgoing links of the room instead of the incoming ones. */
  outgoing: boolean;
  /** `room post|propose|decide`: JSON file with an Attachment[] to store on the entry. */
  attachmentsFile: string | null;
  /** `room gateway-apply`: the remote member's session id from the signed prefix. */
  fromSession: string | null;
  /** `room gateway-apply`: the remote member's fingerprint prefix from the signed prefix. */
  fingerprint: string | null;
  /** `room gateway-apply`: `<sessionId>@fed:<fp8>` shorthand for --from-session + --fingerprint. */
  remoteParticipant: string | null;
  /** `room gateway-apply`: read the envelope JSON from this file instead of stdin. */
  envelopeFile: string | null;
  /** `inbox`: how long to stay connected waiting for the broker's mailbox flush. */
  waitMs: number;
  /** `tail`: stop after this many seconds; null runs until a stop signal. */
  seconds: number | null;
  /** `reply`: the message id being answered (carried as `replyTo`). */
  id: string | null;
}

export class CliUsageError extends Error {}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    command: null as unknown as CliOptions["command"],
    to: null,
    text: null,
    envelopeStdin: false,
    timeoutMs: DEFAULT_CLI_ASK_TIMEOUT_MS,
    name: "pi-intercom-cli",
    json: false,
    noWake: false,
    ensureBroker: false,
    host: null,
    as: null,
    waitMsExplicit: false,
    outgoing: false,
    attachmentsFile: null,
    fromSession: null,
    fingerprint: null,
    remoteParticipant: null,
    envelopeFile: null,
    waitMs: 500,
    seconds: null,
    id: null,
    roomOp: null,
    room: null,
    topic: null,
    replyToEntry: null,
    supersedesEntry: null,
    basis: null,
    since: null,
    roomLimit: null,
    participant: null,
    level: null,
    sourceRoom: null,
    viaDevice: null,
    viaLabel: null,
    linkKinds: null,
    linkTopics: null,
  };

  const [command, ...rest] = argv;
  if (command !== "list" && command !== "send" && command !== "ask" && command !== "relay"
    && command !== "inbox" && command !== "tail" && command !== "reply" && command !== "room"
    && command !== "ensure-broker") {
    throw new CliUsageError(`unknown command: ${String(command)}\n${CLI_USAGE}`);
  }
  opts.command = command;

  if (command === "ensure-broker") {
    let i = 0;
    while (i < rest.length) {
      const arg = rest[i]!;
      if (arg === "--json") {
        opts.json = true;
        i += 1;
        continue;
      }
      if (arg === "--timeout-ms") {
        const value = rest[i + 1];
        if (value === undefined) throw new CliUsageError(`missing value for --timeout-ms\n${CLI_USAGE}`);
        const parsed = Number(value);
        if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed) || parsed <= 0) {
          throw new CliUsageError(`invalid --timeout-ms value: ${value}`);
        }
        opts.timeoutMs = parsed;
        i += 2;
        continue;
      }
      throw new CliUsageError(`ensure-broker accepts only --json and --timeout-ms <n>\n${CLI_USAGE}`);
    }
    return opts;
  }

  if (command === "relay"
    && (rest.filter((arg) => arg === "--envelope-stdin").length !== 1
      || rest.filter((arg) => arg === "--json").length > 1
      || rest.some((arg) => arg !== "--envelope-stdin" && arg !== "--json"))) {
    throw new CliUsageError(`relay requires only --envelope-stdin (and optional --json)\n${CLI_USAGE}`);
  }

  let restArgs: readonly string[] = rest;
  if (command === "room") {
    const roomOp = rest[0];
    if (typeof roomOp !== "string" || !["list", "join", "leave", "post", "propose", "decide", "read", "grant", "revoke", "acl", "link", "unlink", "links", "outbox", "flush", GATEWAY_APPLY_OP].includes(roomOp)) {
      throw new CliUsageError(`room needs an op: list|join|leave|post|propose|decide|read|grant|revoke|acl|link|unlink|links|outbox|flush|${GATEWAY_APPLY_OP}\n${CLI_USAGE}`);
    }
    opts.roomOp = roomOp;
    let index = 1;
    if (roomOp !== "list" && roomOp !== "outbox" && roomOp !== "flush" && roomOp !== GATEWAY_APPLY_OP) {
      const roomName = rest[index];
      if (typeof roomName !== "string" || roomName.startsWith("--")) {
        throw new CliUsageError(`room ${roomOp} needs a room name\n${CLI_USAGE}`);
      }
      opts.room = roomName;
      index = 2;
    }
    restArgs = rest.slice(index);
  }

  let nameExplicit = false;
  for (let i = 0; i < restArgs.length; i++) {
    const arg = restArgs[i];
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "--envelope-stdin") {
      opts.envelopeStdin = true;
      continue;
    }
    if (arg === "--no-wake") {
      opts.noWake = true;
      continue;
    }
    if (arg === "--ensure-broker") {
      opts.ensureBroker = true;
      continue;
    }
    if (arg === "--outgoing") {
      opts.outgoing = true;
      continue;
    }
    const value = restArgs[i + 1];
    if (value === undefined) {
      throw new CliUsageError(`missing value for ${arg}\n${CLI_USAGE}`);
    }
    if (arg === "--to") {
      opts.to = value;
    } else if (arg === "--text") {
      opts.text = value;
    } else if (arg === "--name") {
      opts.name = value;
      nameExplicit = true;
    } else if (arg === "--wait-ms") {
      const parsed = Number(value);
      if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed)) {
        throw new CliUsageError(`invalid --wait-ms value: ${value}`);
      }
      opts.waitMs = parsed;
      opts.waitMsExplicit = true;
    } else if (arg === "--host") {
      opts.host = value;
    } else if (arg === "--as") {
      opts.as = value;
    } else if (arg === "--attachments-file") {
      opts.attachmentsFile = value;
    } else if (arg === "--from-session") {
      opts.fromSession = value;
    } else if (arg === "--fingerprint") {
      opts.fingerprint = value;
    } else if (arg === "--remote-participant") {
      opts.remoteParticipant = value;
    } else if (arg === "--envelope-file") {
      opts.envelopeFile = value;
    } else if (arg === "--seconds") {
      const parsed = Number(value);
      if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed)) {
        throw new CliUsageError(`invalid --seconds value: ${value}`);
      }
      opts.seconds = parsed;
    } else if (arg === "--id") {
      opts.id = value;
    } else if (arg === "--timeout-ms") {
      const parsed = Number(value);
      if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new CliUsageError(`invalid --timeout-ms value: ${value}`);
      }
      opts.timeoutMs = parsed;
    } else if (arg === "--topic") {
      opts.topic = value;
    } else if (arg === "--reply-to") {
      opts.replyToEntry = value;
    } else if (arg === "--supersedes") {
      opts.supersedesEntry = value;
    } else if (arg === "--basis") {
      opts.basis = value.split(",").map((item) => item.trim()).filter(Boolean);
    } else if (arg === "--since") {
      const parsed = Number(value);
      if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed)) throw new CliUsageError(`invalid --since value: ${value}`);
      opts.since = parsed;
    } else if (arg === "--limit") {
      const parsed = Number(value);
      if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed) || parsed <= 0) throw new CliUsageError(`invalid --limit value: ${value}`);
      opts.roomLimit = parsed;
    } else if (arg === "--participant") {
      opts.participant = value;
    } else if (arg === "--level") {
      opts.level = value;
    } else if (arg === "--source-room") {
      opts.sourceRoom = value;
    } else if (arg === "--via-device") {
      opts.viaDevice = value;
    } else if (arg === "--via-label") {
      opts.viaLabel = value;
    } else if (arg === "--kinds") {
      opts.linkKinds = value.split(",").map((item) => item.trim()).filter(Boolean);
    } else if (arg === "--topics") {
      opts.linkTopics = value.split(",").map((item) => item.trim()).filter(Boolean);
    } else {
      throw new CliUsageError(`unknown option: ${arg}\n${CLI_USAGE}`);
    }
    i++;
  }

  if (opts.command === "relay") {
    if (!opts.envelopeStdin || opts.to || opts.text || opts.name !== "pi-intercom-cli") {
      throw new CliUsageError(`relay requires only --envelope-stdin (and optional --json)\n${CLI_USAGE}`);
    }
  } else {
    if (opts.envelopeStdin) throw new CliUsageError(`--envelope-stdin is only valid for relay\n${CLI_USAGE}`);
    if (opts.noWake && opts.command !== "send" && opts.command !== "room") throw new CliUsageError(`--no-wake is only valid for send or room post\n${CLI_USAGE}`);
    const operatorCommand = opts.command === "inbox" || opts.command === "tail" || opts.command === "reply" || opts.command === "room";
    if (operatorCommand) {
      // The name is also the stable session id, so one operator per name can exist in the
      // broker: --name wins, then GENTLE_INTERCOM_OPERATOR_NAME, then "human".
      if (!nameExplicit) {
        const fromEnv = (process.env[OPERATOR_NAME_ENV] ?? "").trim();
        // gateway-apply runs as the daemon's gateway operator session, not as the human.
        opts.name = fromEnv || (opts.command === "room" && opts.roomOp === GATEWAY_APPLY_OP ? DEFAULT_GATEWAY_OPERATOR : DEFAULT_OPERATOR_NAME);
      }
      if (!OPERATOR_NAME_RE.test(opts.name)) {
        throw new CliUsageError(
          `invalid operator name "${opts.name}": the name is also the session id (1-64 of letters, digits, . _ -)\n${CLI_USAGE}`,
        );
      }
    }
    if (opts.command === "reply") {
      if (!opts.to) throw new CliUsageError(`--to is required for reply\n${CLI_USAGE}`);
      if (!opts.id) throw new CliUsageError(`--id is required for reply\n${CLI_USAGE}`);
      if (!opts.text) throw new CliUsageError(`--text is required for reply\n${CLI_USAGE}`);
    } else if (opts.command === "room") {
      const roomOp = opts.roomOp;
      if (roomOp === "post" || roomOp === "propose" || roomOp === "decide") {
        if (!opts.text) throw new CliUsageError(`room ${roomOp} needs --text\n${CLI_USAGE}`);
      } else if (opts.text) {
        throw new CliUsageError(`--text is only valid for room post/propose/decide\n${CLI_USAGE}`);
      }
      const viaEntryOp = roomOp === "post" || roomOp === "propose" || roomOp === "decide";
      if ((opts.viaDevice !== null || opts.viaLabel !== null) && !viaEntryOp) {
        throw new CliUsageError(`--via-device/--via-label are only valid for room post/propose/decide\n${CLI_USAGE}`);
      }
      if (roomOp === "grant" && (!opts.participant || !opts.level)) throw new CliUsageError(`room grant needs --participant and --level\n${CLI_USAGE}`);
      if (roomOp === "revoke" && !opts.participant) throw new CliUsageError(`room revoke needs --participant\n${CLI_USAGE}`);
      if ((roomOp === "link" || roomOp === "unlink") && !opts.sourceRoom) throw new CliUsageError(`room ${roomOp} needs --source-room\n${CLI_USAGE}`);
      if (roomOp === "link" && !opts.level) throw new CliUsageError(`room link needs --level\n${CLI_USAGE}`);
      const federatedOps = ["list", "join", "leave", "read", "post", "propose", "decide", "acl", "grant", "revoke", "links", "link", "unlink"];
      if (roomOp === GATEWAY_APPLY_OP) {
        if (opts.remoteParticipant !== null) {
          if (opts.fromSession !== null || opts.fingerprint !== null) {
            throw new CliUsageError(`room gateway-apply takes either --remote-participant or --from-session/--fingerprint, not both\n${CLI_USAGE}`);
          }
          const parsedRemote = parseRemoteParticipant(opts.remoteParticipant);
          if (!parsedRemote) {
            throw new CliUsageError(`invalid --remote-participant: ${opts.remoteParticipant}; expected <sessionId>@fed:<8-64 hex>\n${CLI_USAGE}`);
          }
          opts.fromSession = parsedRemote.fromSession;
          opts.fingerprint = parsedRemote.fingerprint;
        } else {
          if (!opts.fromSession || !isSafeFederatedSessionId(opts.fromSession)) {
            throw new CliUsageError(`room gateway-apply needs --remote-participant <id>@fed:<fp8> (or --from-session <1-64 of letters, digits, - or _>)\n${CLI_USAGE}`);
          }
          if (!opts.fingerprint || !isValidGatewayFingerprint(opts.fingerprint)) {
            throw new CliUsageError(`room gateway-apply needs --fingerprint <8-64 hex>\n${CLI_USAGE}`);
          }
        }
      } else if (opts.fromSession !== null || opts.fingerprint !== null || opts.remoteParticipant !== null) {
        throw new CliUsageError(`--from-session, --fingerprint and --remote-participant are only valid for room gateway-apply\n${CLI_USAGE}`);
      }
      if (opts.envelopeFile !== null && roomOp !== GATEWAY_APPLY_OP) {
        throw new CliUsageError(`--envelope-file is only valid for room gateway-apply\n${CLI_USAGE}`);
      }
      if (opts.outgoing && roomOp !== "links") {
        throw new CliUsageError(`--outgoing is only valid for room links\n${CLI_USAGE}`);
      }
      if (opts.outgoing && opts.host !== null) {
        throw new CliUsageError(`outgoing links are local only\n${CLI_USAGE}`);
      }
      if (opts.attachmentsFile !== null) {
        if (roomOp !== "post" && roomOp !== "propose" && roomOp !== "decide") {
          throw new CliUsageError(`--attachments-file is only valid for room post/propose/decide\n${CLI_USAGE}`);
        }
        if (opts.host !== null) {
          throw new CliUsageError(`attachments are not supported in federated rooms yet\n${CLI_USAGE}`);
        }
      }
      if (opts.host !== null) {
        if (!federatedOps.includes(roomOp ?? "")) {
          throw new CliUsageError(`--host is not valid for room ${roomOp}; valid: ${federatedOps.join(", ")}\n${CLI_USAGE}`);
        }
        let parsedHost: ReturnType<typeof parseFederatedTarget> = null;
        try {
          parsedHost = parseFederatedTarget(opts.host);
        } catch (error) {
          throw new CliUsageError(error instanceof Error ? error.message : String(error));
        }
        if (!parsedHost || !isSafeFederatedSessionId(parsedHost.sessionId)) {
          throw new CliUsageError(`invalid --host value: ${opts.host}; expected <gatewaySessionId>@fed:<fingerprint>\n${CLI_USAGE}`);
        }
      }
      if (opts.as !== null) {
        if (opts.host === null && roomOp !== "flush") {
          throw new CliUsageError(`--as is only valid with --host or room flush\n${CLI_USAGE}`);
        }
        if (!isSafeFederatedSessionId(opts.as)) {
          throw new CliUsageError(`invalid --as value: ${opts.as}; 1-64 of letters, digits, - or _\n${CLI_USAGE}`);
        }
      }
      if (opts.waitMsExplicit) {
        if (opts.host === null && roomOp !== "flush") {
          throw new CliUsageError(`--wait-ms is only valid with --host or room flush\n${CLI_USAGE}`);
        }
        if (opts.waitMs < 1 || opts.waitMs > FEDERATED_WAIT_MS_MAX) {
          throw new CliUsageError(`--wait-ms for room must be between 1 and ${FEDERATED_WAIT_MS_MAX}\n${CLI_USAGE}`);
        }
      }
    } else if (!operatorCommand && opts.command !== "list") {
      if (!opts.to) throw new CliUsageError(`--to is required for ${opts.command}\n${CLI_USAGE}`);
      if (!opts.text) throw new CliUsageError(`--text is required for ${opts.command}\n${CLI_USAGE}`);
    }
  }

  if (opts.command !== "room" && (opts.host !== null || opts.as !== null)) {
    throw new CliUsageError(`--host and --as are only valid for room operations\n${CLI_USAGE}`);
  }
  if (opts.command !== "room" && (opts.outgoing || opts.attachmentsFile !== null)) {
    throw new CliUsageError(`--outgoing and --attachments-file are only valid for room operations\n${CLI_USAGE}`);
  }

  return opts;
}

/** The part of IntercomClient the CLI uses; injectable for tests. */
export interface CliClient {
  sessionId?: string | null;
  connect(session: SessionRegistration, sessionId?: string): Promise<void>;
  listSessions(options?: { timeoutMs?: number }): Promise<SessionInfo[]>;
  send(to: string, options: { text: string; replyTo?: string; expectsReply?: boolean; noWake?: boolean; crossMachine?: CrossMachineProvenance }): Promise<{ id: string; delivered: boolean; reason?: string }>;
  on(event: "message", listener: (from: SessionInfo, message: Message) => void): unknown;
  /**
   * Withdraw an open ask at the broker.
   *
   * Optional because a test client need not model it, but the real client has it
   * and the timeout must use it: without this call the broker keeps the ask edge until
   * its own much longer timeout, and the pair is refused as "already waiting" about a
   * question this process abandoned.
   */
  cancelAsk?(messageId: string): void;
  roomJoin?(room: string): Promise<RoomReply>;
  roomLeave?(room: string): Promise<RoomReply>;
  roomPost?(room: string, entry: RoomPostInput): Promise<RoomReply>;
  roomRead?(room: string, options?: { since?: number; limit?: number }): Promise<RoomReply>;
  roomList?(): Promise<RoomReply>;
  roomAcl?(room: string, action: "list" | "grant" | "revoke", options?: { participant?: string; level?: string }): Promise<RoomReply>;
  roomLinks?(room: string, action: "list" | "set" | "remove" | "outgoing", options?: { from?: string; level?: string; filter?: { kinds?: string[]; topics?: string[] } }): Promise<RoomReply>;
  disconnect(): Promise<void>;
}

export interface CliDeps {
  client: CliClient;
  out?: { write(chunk: string): unknown };
  err?: { write(chunk: string): unknown };
  readStdin?: () => Promise<string>;
  crossMachineSend?: (target: string, text: string, origin: ReturnType<typeof resolveOrigin>) => Promise<CrossMachineDelivery>;
  /**
   * One federated prompt. Injected so a test can see the call and its refusal without a
   * peer, exactly as `crossMachineSend` is: the CLI owns the wording, the transport owns
   * the protocol, and a test that needs a live peer tests nothing reliably.
   */
  federatedSend?: (target: FederatedTarget, text: string, options?: { replyTo?: string; fromSession?: string }) => Promise<FederatedSendResult>;
  /** Reads the companion daemon inbox for a federated origin session (long-poll). */
  federatedInbox?: (session: string, waitMs: number) => Promise<FederatedInboxMessage[]>;
  /**
   * The peer rows of the local daemon. Injected for the same reason as the two above: a
   * test needs to see the three states without a peer, and a roster that can only be
   * tested against a live peer is a roster tested sometimes.
   */
  listFederatedPeers?: () => Promise<readonly FederatedPeerRow[]>;
  /** Starts the broker if needed; injectable so tests observe the call without spawning. */
  ensureBroker?: (timeoutMs: number) => Promise<void>;
  machineName?: string;
  /**
   * How `tail` waits to be stopped. Injectable so a test can stop it without sending a
   * real signal to the test process; the default listens to SIGINT and SIGTERM.
   */
  signals?: { onStop(handler: () => void): () => void };
}

/** One message as the operator sees it: who sent it, its id, its text, and the question it answers. */
interface OperatorRecord {
  from: string;
  id: string;
  text: string;
  replyTo?: string;
}

function operatorRecord(from: SessionInfo, message: Message): OperatorRecord {
  return {
    from: from.name || from.id,
    id: message.id,
    text: message.content.text,
    ...(message.replyTo !== undefined ? { replyTo: message.replyTo } : {}),
  };
}

function defaultStopSignals(): { onStop(handler: () => void): () => void } {
  return {
    onStop(handler) {
      process.on("SIGINT", handler);
      process.on("SIGTERM", handler);
      return () => {
        process.off("SIGINT", handler);
        process.off("SIGTERM", handler);
      };
    },
  };
}

export function buildCliRegistration(name: string, now = Date.now(), runtimeFallbackAlias = false): SessionRegistration {
  return {
    cwd: process.cwd(),
    model: "pi-intercom-cli",
    pid: process.pid,
    startedAt: now,
    lastActivity: now,
    name,
    ...(runtimeFallbackAlias ? { runtimeFallbackAlias: true } : {}),
    status: "idle",
  };
}

function sessionRow(session: SessionInfo): { name: string; id: string; model: string; status: string; cwd: string } {
  return {
    name: session.name ?? "(unnamed)",
    id: session.id,
    model: session.model,
    status: session.status ?? "?",
    cwd: session.cwd,
  };
}

/**
 * The peer roster, with its three states kept apart.
 *
 * `unavailable` is not `listed` with no peers: a daemon that cannot answer has told us
 * nothing about which peers exist, and an empty list reads as "this machine knows nobody".
 * A peer that did not answer is not a peer without sessions, for the same reason.
 */
type FederatedRoster =
  | { state: "unavailable"; reason: string }
  | { state: "listed"; peers: readonly FederatedPeerRow[] };

type PeerRosterState =
  | { state: "answered"; sessions: readonly FederatedSession[] }
  | { state: "not-measured"; reason: string };

async function readFederatedRoster(
  list: () => Promise<readonly FederatedPeerRow[]>,
): Promise<FederatedRoster> {
  try {
    return { state: "listed", peers: await list() };
  } catch (error) {
    return { state: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }
}

function peerRosterState(peer: FederatedPeerRow): PeerRosterState {
  // `sessions: null` is the peer saying it learned nothing -- not measured, not empty.
  // `[]` is the peer saying it has none, which is a measurement and prints as one.
  if (peer.sessions == null) {
    return { state: "not-measured", reason: peer.reason ?? peer.fetch ?? "the peer did not answer" };
  }
  return { state: "answered", sessions: peer.sessions };
}

function shortFingerprint(fingerprint: string): string {
  return fingerprint.slice(0, 8);
}

function formatFederatedRoster(roster: FederatedRoster): string[] {
  if (roster.state === "unavailable") {
    return [`federated\tunavailable\t${roster.reason}`];
  }
  if (roster.peers.length === 0) {
    return ["federated\tnot listed\tno peer is configured on this machine"];
  }
  const lines: string[] = [];
  for (const peer of roster.peers) {
    const machine = shortFingerprint(peer.fingerprint);
    const name = `${peer.label ?? "peer"}@fed:${machine}`;
    // Absence of a level is the minimum, never the maximum: an unlisted level reads.
    const level = peer.level ?? "read";
    const state = peerRosterState(peer);
    if (state.state === "not-measured") {
      lines.push(`${name}\t${level}\tnot measured\t${state.reason}`);
      continue;
    }
    const count = state.sessions.length;
    lines.push(`${name}\t${level}\t${count} session${count === 1 ? "" : "s"}`);
    for (const session of state.sessions) {
      // Never a bare alias: across machines a name alone resolves to the wrong one.
      const label = session.alias ?? session.id.slice(0, 8);
      lines.push(`  ${label}@fed:${machine}\t${session.level}`);
    }
  }
  return lines;
}

export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const out = deps.out ?? process.stdout;
  const err = deps.err ?? process.stderr;
  const jsonOutput = argv.includes("--json") || (argv[0] === "room" && argv[1] === GATEWAY_APPLY_OP);
  const reportFailure = (message: string, code = 1, reason?: string, failureCode?: string): number => {
    if (jsonOutput) {
      out.write(`${JSON.stringify({ ok: false, ...(failureCode ? { code: failureCode } : {}), error: message, ...(reason ? { reason } : {}) })}\n`);
    } else {
      err.write(`${message}\n`);
    }
    return code;
  };
  let opts: CliOptions;
  let relayEnvelope: CrossMachineEnvelope | undefined;
  try {
    opts = parseCliArgs(argv);
    if (opts.command === "relay") {
      relayEnvelope = parseRelayEnvelope(await (deps.readStdin ?? readProcessStdin)());
      if (relayEnvelope.target.includes("@")) throw new CliUsageError("relay target must be a local name or session id");
    }
    // A federated target is resolved before the SSH one: both contain "@", and the SSH
    // parser would read a signing fingerprint as a host name. Same order, and the same
    // parser, as index.ts:2106-2111 -- a copy here would drift from the extension and a
    // CLI that disagreed with the tool about what a target means is worse than no CLI.
    const federated = opts.to ? parseFederatedTarget(opts.to) : null;
    if (opts.to && opts.to.includes("@fed:") && !federated) {
      // The one place a half-written target is caught by name: without this, `@fed:abc`
      // falls through to the SSH parser and is reported as a bad host, which sends the
      // reader to the wrong file.
      throw new CliUsageError(
        `Federated target "${opts.to}" needs a session and a peer fingerprint: <sessionId>@fed:<fingerprint>`,
      );
    }
    if (opts.command === "ask" && federated) {
      // Refused as a usage error, not attempted: the peer accepts text and returns an
      // acknowledgement, so an `ask` would wait for an answer that has no way back.
      throw new CliUsageError(
        "ask does not reach a federated session yet: the peer acknowledges the text and " +
          "returns no answer, so this would wait for a reply that cannot arrive",
      );
    }
    if (opts.command === "ask" && opts.to!.includes("@")) throw new CliUsageError("ask only supports local names or session ids");
    if (opts.command === "send" && opts.to!.includes("@")) {
      if (!federated) parseCrossMachineTarget(opts.to!);
      if (opts.noWake) throw new CliUsageError("--no-wake is not supported for cross-machine send");
    }
  } catch (error) {
    return reportFailure(
      error instanceof Error ? error.message : String(error),
      1,
      undefined,
      error instanceof CliUsageError ? "E_USAGE" : "E_INVALID",
    );
  }

  const ensureBrokerFn = deps.ensureBroker ?? ((timeoutMs: number) => {
    const config = loadConfig();
    return spawnBrokerIfNeeded(config.brokerCommand, config.brokerArgs, timeoutMs);
  });
  const reportEnsureBrokerFailure = (prefix: string, error: unknown): number => {
    const message = error instanceof Error ? error.message : String(error);
    return reportFailure(
      `${prefix}${message}`,
      1,
      undefined,
      /within timeout/i.test(message) ? "E_TIMEOUT" : "E_CONNECTION",
    );
  };
  if (opts.command === "ensure-broker") {
    try {
      await ensureBrokerFn(opts.timeoutMs);
    } catch (error) {
      return reportEnsureBrokerFailure("", error);
    }
    if (opts.json) out.write(`${JSON.stringify({ ok: true })}\n`);
    else out.write("broker ready\n");
    return 0;
  }
  if (opts.ensureBroker) {
    try {
      await ensureBrokerFn(opts.timeoutMs);
    } catch (error) {
      return reportEnsureBrokerFailure("cannot ensure the local intercom broker: ", error);
    }
  }

  // The operator commands are the human at the shell: the session name is also its
  // stable id (default `human`; `--name` or GENTLE_INTERCOM_OPERATOR_NAME names the
  // operator), so a `send --to <name>` from any session reaches the operator across
  // invocations through the broker's mailbox, without a new protocol message.
  const operatorCommand = opts.command === "inbox" || opts.command === "tail" || opts.command === "reply" || opts.command === "room";
  const registrationName = relayEnvelope ? relaySenderName(relayEnvelope.origin) : opts.name;
  try {
    await deps.client.connect(
      buildCliRegistration(registrationName, Date.now(), Boolean(relayEnvelope)),
      operatorCommand ? opts.name : undefined,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Name the directory it looked in, and the variable that changes it. Measured
    // 2026-12-11: a CLI run from a shell without PI_CODING_AGENT_DIR looked in
    // ~/.pi/agent, found no broker, and the message asked whether a session was running
    // -- which it was, on a different home. The answer was in the path, not in the
    // question.
    const searched = getIntercomDirPath();
    return reportFailure(
      `cannot reach the local intercom broker: ${message}\n` +
        `looked in: ${searched}\n` +
        `if a pi session is running with a different agent directory, set ` +
        `PI_CODING_AGENT_DIR to it (for gentle-shell it is ~/.gentle-shell/agent).`,
      1,
      undefined,
      "E_CONNECTION",
    );
  }

  try {
    if (opts.command === "room") {
      const roomOp = opts.roomOp as string;
      const roomName = opts.room as string | null;
      const unsupported: RoomReply = { kind: "error", code: "E_ROOM_UNSUPPORTED", reason: "this client does not support rooms" };
      if (roomOp === GATEWAY_APPLY_OP) {
        return await runGatewayApply(
          {
            fromSession: opts.fromSession as string,
            fingerprint: opts.fingerprint as string,
            envelopeFile: opts.envelopeFile,
          },
          {
            client: deps.client,
            readStdin: deps.readStdin ?? readProcessStdin,
          },
          { out },
        );
      }
      if (opts.host !== null) {
        if (!deps.federatedSend || !deps.federatedInbox) {
          return reportFailure(
            "federated room operations need the companion daemon federation transport (not available in this client)",
            1,
            undefined,
            "E_CONNECTION",
          );
        }
        const waitMs = opts.waitMsExplicit ? opts.waitMs : FEDERATED_WAIT_MS_DEFAULT;
        const origin = resolveFederatedOrigin(opts.as);
        const operatorName = (process.env[OPERATOR_NAME_ENV] ?? "").trim() || "human";
        return await runFederatedRoomCommand(
          {
            op: roomOp,
            room: roomName,
            host: opts.host,
            origin,
            waitMs,
            json: opts.json,
            text: opts.text,
            topic: opts.topic,
            replyToEntry: opts.replyToEntry,
            supersedesEntry: opts.supersedesEntry,
            basis: opts.basis,
            since: opts.since,
            roomLimit: opts.roomLimit,
            participant: opts.participant,
            level: opts.level,
            sourceRoom: opts.sourceRoom,
            viaDevice: opts.viaDevice,
            viaLabel: opts.viaLabel,
            linkKinds: opts.linkKinds,
            linkTopics: opts.linkTopics,
            noWake: opts.noWake,
          },
          {
            federatedSend: deps.federatedSend,
            federatedInbox: deps.federatedInbox,
            intercomDir: getIntercomDirPath(),
            notifyOperator: async (text: string) => {
              await deps.client.send(operatorName, { text, noWake: true }).catch(() => undefined);
            },
          },
          { out, err },
        );
      }
      if (roomOp === "outbox" || roomOp === "flush") {
        const intercomDir = getIntercomDirPath();
        const records = listOutbox(intercomDir, roomName || undefined);
        if (roomOp === "outbox") {
          if (opts.json) {
            out.write(`${JSON.stringify({ ok: true, outbox: records })}\n`);
          } else {
            for (const record of records) out.write(`#${record.room} -> ${record.host} ${record.envelope.requestId ?? ""} ${record.envelope.op ?? ""}\n`);
          }
          return 0;
        }
        const waitMs = opts.waitMsExplicit ? opts.waitMs : FEDERATED_WAIT_MS_DEFAULT;
        const fallbackOrigin = resolveFederatedOrigin(opts.as);
        let sent = 0;
        let kept = 0;
        let refused = 0;
        for (const record of records) {
          let target: ReturnType<typeof parseFederatedTarget> = null;
          try {
            target = parseFederatedTarget(record.host);
          } catch {
            target = null;
          }
          if (!target || !deps.federatedSend) {
            kept += 1;
            continue;
          }
          const origin = record.origin ?? fallbackOrigin;
          try {
            const delivered = await deps.federatedSend(target, buildRoomEnvelope(record.envelope), { fromSession: origin });
            if (!delivered.delivered) {
              kept += 1;
              continue;
            }
            if (!deps.federatedInbox || !record.envelope.requestId) {
              // No inbox transport (legacy injectable): delivery alone confirmed the flush.
              removeOutbox(intercomDir, record.envelope.requestId ?? "");
              sent += 1;
              continue;
            }
            const outcome = await waitForFederatedResult({
              deps: { federatedInbox: deps.federatedInbox, intercomDir },
              origin,
              host: target,
              hostAddr: record.host,
              requestId: record.envelope.requestId,
              waitMs,
            });
            if (outcome.status === "result") {
              removeOutbox(intercomDir, record.envelope.requestId);
              if (outcome.envelope.ok === true) sent += 1;
              else refused += 1;
            } else {
              kept += 1;
            }
          } catch {
            kept += 1;
          }
        }
        if (opts.json) {
          out.write(`${JSON.stringify({ ok: true, sent, kept, refused })}\n`);
        } else {
          out.write(`flushed: sent=${sent} kept=${kept} refused=${refused}\n`);
        }
        return kept > 0 ? 1 : 0;
      }
      let reply: RoomReply;
      if (roomOp === "list") {
        reply = deps.client.roomList ? await deps.client.roomList() : unsupported;
      } else if (!roomName) {
        reply = { kind: "error", code: "E_ROOM_INVALID", reason: "room name is required" };
      } else if (roomOp === "join") {
        reply = deps.client.roomJoin ? await deps.client.roomJoin(roomName) : unsupported;
      } else if (roomOp === "leave") {
        reply = deps.client.roomLeave ? await deps.client.roomLeave(roomName) : unsupported;
      } else if (roomOp === "read") {
        reply = deps.client.roomRead ? await deps.client.roomRead(roomName, {
          ...(opts.since !== null ? { since: opts.since } : {}),
          ...(opts.roomLimit !== null ? { limit: opts.roomLimit } : {}),
        }) : unsupported;
      } else if (roomOp === "links" || roomOp === "link" || roomOp === "unlink") {
        const filter = {
          ...(opts.linkKinds ? { kinds: opts.linkKinds } : {}),
          ...(opts.linkTopics ? { topics: opts.linkTopics } : {}),
        };
        reply = deps.client.roomLinks ? await deps.client.roomLinks(roomName, roomOp === "links" ? (opts.outgoing ? "outgoing" : "list") : roomOp === "link" ? "set" : "remove", {
          ...(opts.sourceRoom ? { from: opts.sourceRoom } : {}),
          ...(opts.level ? { level: opts.level.trim().toLowerCase() } : {}),
          ...(Object.keys(filter).length > 0 ? { filter } : {}),
        }) : unsupported;
      } else if (roomOp === "acl" || roomOp === "grant" || roomOp === "revoke") {
        reply = deps.client.roomAcl ? await deps.client.roomAcl(roomName, roomOp === "acl" ? "list" : roomOp, {
          ...(opts.participant ? { participant: opts.participant } : {}),
          ...(opts.level ? { level: opts.level.trim().toLowerCase() } : {}),
        }) : unsupported;
      } else {
        const kind = roomOp === "post" ? "message" : roomOp === "propose" ? "proposal" : roomOp === "decide" ? "decision" : roomOp;
        let attachments: Attachment[] | undefined;
        if (opts.attachmentsFile !== null) {
          let raw: string;
          try {
            raw = readFileSync(opts.attachmentsFile, "utf-8");
          } catch (error) {
            return reportFailure(
              `cannot read attachments file ${opts.attachmentsFile}: ${error instanceof Error ? error.message : String(error)}`,
              1,
              undefined,
              "E_ROOM_INVALID",
            );
          }
          let parsedAttachments: unknown;
          try {
            parsedAttachments = JSON.parse(raw);
          } catch (error) {
            return reportFailure(
              `attachments file ${opts.attachmentsFile} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
              1,
              undefined,
              "E_ROOM_INVALID",
            );
          }
          const validated = validateRoomAttachments(parsedAttachments);
          if (!validated.ok) {
            return reportFailure(`invalid attachments: ${validated.reason}`, 1, undefined, "E_ROOM_INVALID");
          }
          attachments = validated.attachments;
        }
        const entry: RoomPostInput = {
          entryId: randomUUID(),
          kind: kind as RoomPostInput["kind"],
          text: opts.text as string,
          ...(kind !== "message" && opts.topic ? { topic: opts.topic } : {}),
          ...(opts.replyToEntry ? { replyTo: opts.replyToEntry } : {}),
          ...(kind === "decision" && opts.basis ? { basis: opts.basis } : {}),
          ...(kind === "decision" && opts.supersedesEntry ? { supersedes: opts.supersedesEntry } : {}),
          ...(opts.viaDevice || opts.viaLabel ? { via: { ...(opts.viaDevice ? { device: opts.viaDevice } : {}), ...(opts.viaLabel ? { label: opts.viaLabel } : {}) } } : {}),
          ...(opts.noWake ? { noWake: true } : {}),
          ...(attachments !== undefined ? { attachments } : {}),
        };
        reply = deps.client.roomPost ? await deps.client.roomPost(roomName, entry) : unsupported;
      }
      let aclResolved: RoomAclResolved[] | null = null;
      let aclWarning: string | undefined;
      if (reply.kind === "acl") {
        const roster = typeof deps.client.listSessions === "function"
          ? await deps.client.listSessions().catch(() => null)
          : null;
        aclResolved = resolveRoomAcl(reply.acl, roster);
        if (roomOp === "grant" && typeof opts.participant === "string") {
          aclWarning = roomAclGrantWarning(opts.participant, roster);
        }
      }
      if (reply.kind === "error") return reportFailure(`room ${roomOp} failed: ${reply.reason} (${reply.code})`, 1, undefined, reply.code);
      if (reply.kind === "ack" && !reply.ok) return reportFailure(`room ${roomOp} refused: ${reply.reason ?? "no reason"}${reply.code ? ` (${reply.code})` : ""}`, 1, undefined, reply.code ?? "E_ROOM_REFUSED");
      if (reply.kind === "entries") {
        if (opts.json) {
          out.write(`${JSON.stringify({ ok: true, room: roomName, entries: reply.entries, nextSeq: reply.nextSeq }, null, 2)}\n`);
        } else {
          for (const entry of reply.entries) {
            const extras = [entry.origin ? `via #${entry.origin.room}` : "", entry.via ? `via ${entry.via.label ?? ""}${entry.via.label && entry.via.device ? "/" : ""}${entry.via.device ?? ""}` : "", entry.topic ? `topic: ${entry.topic}` : "", entry.replyTo ? `replyTo: ${entry.replyTo}` : "", entry.basis?.length ? `basis: ${entry.basis.join(",")}` : "", entry.supersedes ? `supersedes: ${entry.supersedes}` : ""].filter(Boolean).join("; ");
            out.write(`#${entry.seq} [${entry.kind}] ${entry.from.name || entry.from.id}${extras ? ` (${extras})` : ""}: ${entry.text}\n`);
          }
        }
        return 0;
      }
      if (reply.kind === "list") {
        if (opts.json) {
          out.write(`${JSON.stringify({ ok: true, rooms: reply.rooms }, null, 2)}\n`);
        } else {
          for (const item of reply.rooms) out.write(`#${item.room} members=${item.members} lastSeq=${item.lastSeq}\n`);
        }
        return 0;
      }
      if (reply.kind === "acl") {
        const resolvedAcl = aclResolved ?? resolveRoomAcl(reply.acl, null);
        if (opts.json) {
          out.write(`${JSON.stringify({ ok: true, room: roomName, acl: resolvedAcl, ...(aclWarning ? { warning: aclWarning } : {}) }, null, 2)}\n`);
        } else {
          for (const item of resolvedAcl) out.write(`${item.participant} ${item.level} ${roomAclAnnotation(item)}\n`);
          if (aclWarning) err.write(`warning: ${aclWarning}\n`);
        }
        return 0;
      }
      if (reply.kind === "links") {
        if (opts.json) {
          out.write(`${JSON.stringify({ ok: true, room: roomName, links: reply.links }, null, 2)}\n`);
        } else {
          for (const link of reply.links) out.write(`#${link.from} -> ${link.level}${link.filter ? ` ${JSON.stringify(link.filter)}` : ""}\n`);
        }
        return 0;
      }
      if (reply.kind === "outgoing-links") {
        if (opts.json) {
          out.write(`${JSON.stringify({ ok: true, room: roomName, links: reply.links }, null, 2)}\n`);
        } else {
          for (const link of reply.links) out.write(`#${roomName} -> #${link.room} ${link.level}${link.filter ? ` ${JSON.stringify(link.filter)}` : ""}\n`);
        }
        return 0;
      }
      if (reply.kind === "ack") {
        if (opts.json) {
          out.write(`${JSON.stringify({ ok: true, room: roomName, ...(reply.seq !== undefined ? { seq: reply.seq } : {}), ...(reply.entry ? { entry: reply.entry, entryId: reply.entry.id } : {}) }, null, 2)}\n`);
        } else {
          out.write(`ok #${roomName}${reply.seq !== undefined ? ` seq=${reply.seq}` : ""}${reply.entry ? ` id=${reply.entry.id}` : ""}\n`);
        }
        return 0;
      }
      return reportFailure(`unexpected reply for room ${roomOp}`);
    }
    if (operatorCommand) {
      if (opts.command === "inbox" || opts.command === "tail") {
        const print = (record: OperatorRecord): void => {
          if (opts.json) out.write(`${JSON.stringify(record)}\n`);
          else out.write(`${record.from} ${record.id} ${record.text}\n`);
        };
        const collected: OperatorRecord[] = [];
        deps.client.on("message", (from, message) => {
          const record = operatorRecord(from, message);
          collected.push(record);
          if (opts.command === "tail") print(record);
        });
        if (opts.command === "inbox") {
          await new Promise<void>((resolve) => setTimeout(resolve, opts.waitMs));
          if (opts.json) out.write(`${JSON.stringify({ ok: true, messages: collected }, null, 2)}\n`);
          else for (const record of collected) print(record);
          return 0;
        }
        await new Promise<void>((resolve) => {
          let done = false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          let unsubscribe: (() => void) | undefined;
          const stop = (): void => {
            if (done) return;
            done = true;
            if (timer !== undefined) clearTimeout(timer);
            unsubscribe?.();
            resolve();
          };
          if (opts.seconds !== null) timer = setTimeout(stop, opts.seconds * 1000);
          unsubscribe = (deps.signals ?? defaultStopSignals()).onStop(stop);
        });
        return 0;
      }
      if (opts.command === "reply") {
        const result = await deps.client.send(opts.to as string, { text: opts.text as string, replyTo: opts.id as string });
        if (!result.delivered) {
          return reportFailure(`reply delivery failed: ${result.reason ?? "unknown reason"}`, 1);
        }
        if (opts.json) out.write(`${JSON.stringify({ ok: true, replyTo: opts.id }, null, 2)}\n`);
        else out.write(`replied to ${opts.to} (${opts.id})\n`);
        return 0;
      }
    }
    if (opts.command === "list") {
      const sessions = await deps.client.listSessions();
      const federated = deps.listFederatedPeers ? await readFederatedRoster(deps.listFederatedPeers) : null;
      if (opts.json) {
        out.write(`${JSON.stringify({ ok: true, sessions: sessions.map(sessionRow), ...(federated ? { federated } : {}) }, null, 2)}\n`);
      } else {
        for (const session of sessions) {
          const row = sessionRow(session);
          out.write(`${row.name}\t${row.id.slice(0, 8)}\t${row.model}\t${row.status}\t${row.cwd}\n`);
        }
        if (federated) {
          for (const line of formatFederatedRoster(federated)) out.write(`${line}\n`);
        }
      }
      return 0;
    }

    if (opts.command === "relay") {
      const envelope = relayEnvelope!;
      const result = await deps.client.send(envelope.target, {
        text: relayMessage(envelope),
        crossMachine: {
          type: "ssh-relay",
          version: 1,
          origin: envelope.origin,
          trust: envelope.trust,
        },
      });
      if (!result.delivered) return reportFailure(`relay delivery failed: ${result.reason ?? "unknown reason"}`);
      if (opts.json) out.write(`${JSON.stringify({ ok: true, delivered: true, id: result.id, origin: relaySenderName(envelope.origin), trust: envelope.trust })}\n`);
      else out.write(`relayed from ${relaySenderName(envelope.origin)} to ${envelope.target} (${result.id})\n`);
      return 0;
    }

    if (opts.command === "send") {
      const federated = parseFederatedTarget(opts.to!);
      if (federated) {
        if (!deps.federatedSend) return reportFailure("federated delivery is unavailable");
        const result = await deps.federatedSend(federated, opts.text as string);
        if (!result.delivered) {
          // The kind and its reason are the whole value: a federated prompt cannot be
          // retried into success, so the caller has to be told which kind of refusal this
          // is and whether waiting would change it.
          return reportFailure(`federated delivery refused (${result.refusal.kind}): ${result.refusal.because}`);
        }
        if (opts.json) {
          out.write(`${JSON.stringify({ ok: true, delivered: true, federated: true, peer: result.peer, level: result.level })}\n`);
        } else {
          out.write(`delivered to ${opts.to} at level "${result.level}"\n`);
        }
        return 0;
      }
      if (opts.to!.includes("@")) {
        if (!deps.crossMachineSend) return reportFailure("cross-machine delivery is unavailable");
        try {
          const sessions = await deps.client.listSessions();
          const remote = await deps.crossMachineSend(opts.to as string, opts.text as string, resolveOrigin(sessions, opts.name, deps.machineName ?? "localhost", deps.client.sessionId));
          if (opts.json) out.write(`${JSON.stringify({ ok: true, delivered: true, crossMachine: true, machine: remote.machine.label, target: remote.agent.name })}\n`);
          else out.write(`delivered to ${relaySenderName({ name: remote.agent.name, machine: remote.machine.label })} over SSH\n`);
          return 0;
        } catch (error) {
          return reportFailure(`explicit cross-machine delivery failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const result = await deps.client.send(opts.to as string, { text: opts.text as string, ...(opts.noWake ? { noWake: true } : {}) });
      if (!result.delivered) {
        return reportFailure(`delivery failed: ${result.reason ?? "unknown reason"}`);
      }
      if (opts.json) {
        out.write(`${JSON.stringify({ ok: true, delivered: true, id: result.id }, null, 2)}\n`);
      } else {
        out.write(`delivered to ${opts.to} (${result.id})\n`);
      }
      return 0;
    }

    // A reply can arrive before send() returns its message id.
    type AskOutcome =
      | { kind: "timeout" }
      | { kind: "delivery-failure"; reason: string }
      | { kind: "reply"; from: SessionInfo; text: string };
    let settled = false;
    const reply = await new Promise<AskOutcome>((resolve) => {
      let sentId: string | undefined;
      const earlyReplies = new Map<string, { from: SessionInfo; text: string }>();
      const settle = (outcome: AskOutcome) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      };
      const timer = setTimeout(() => {
        // Same reason as the extension's waiter: giving up is not withdrawing, and
        // the broker cannot tell them apart. Tell it, or the next ask of this pair is
        // refused as "target session is already waiting for a reply".
        if (sentId !== undefined) deps.client.cancelAsk?.(sentId);
        settle({ kind: "timeout" });
      }, opts.timeoutMs);

      deps.client.on("message", (from, message) => {
        if (message.replyTo === undefined || settled) return;
        if (sentId === message.replyTo) {
          settle({ kind: "reply", from, text: message.content.text });
        } else if (sentId === undefined) {
          earlyReplies.set(message.replyTo, { from, text: message.content.text });
        }
      });

      deps.client.send(opts.to as string, { text: opts.text as string, expectsReply: true }).then(
        (result) => {
          if (!result.delivered) {
            settle({ kind: "delivery-failure", reason: result.reason ?? "unknown reason" });
          } else {
            sentId = result.id;
            const early = earlyReplies.get(sentId);
            if (early) settle({ kind: "reply", ...early });
          }
        },
        (error: unknown) => {
          settle({ kind: "delivery-failure", reason: error instanceof Error ? error.message : String(error) });
        },
      );
    });

    if (reply.kind === "timeout") {
      return reportFailure(`ask timed out after ${opts.timeoutMs} ms waiting for a reply from ${opts.to}`, 2, "timeout");
    }
    if (reply.kind === "delivery-failure") {
      return reportFailure(`delivery failed: ${reply.reason}`);
    }
    if (opts.json) {
      out.write(`${JSON.stringify({ ok: true, from: reply.from.name ?? reply.from.id, text: reply.text }, null, 2)}\n`);
    } else {
      out.write(`${reply.text}\n`);
    }
    return 0;
  } catch (error) {
    return reportFailure(`intercom request failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await deps.client.disconnect().catch(() => {});
  }
}

async function readProcessStdin(): Promise<string> {
  let value = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) value += chunk;
  return value;
}

export async function runMain(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const config = loadConfig();
  return runCli(argv, {
    client: new IntercomClient({ roomEntries: false }),
    machineName: config.crossMachine.machineName,
    crossMachineSend: (target, text, origin) => sendCrossMachine(target, text, origin, {
      remoteCommand: config.crossMachine.remoteCommand,
    }),
    // The local daemon signs, because the Ed25519 key must not leave it: intercom asks
    // itself and the daemon asks the peer. Same deps as the extension builds, so the CLI
    // and the tool cannot disagree about how a federated send is addressed.
    federatedSend: (target, text, options) => sendFederated(target, text, createCompanionDeps(companionAdminUrl()), options ?? {}),
    federatedInbox: async (session, waitMs) => {
      const response = await fetch(`${companionAdminUrl()}/api/federation/inbox`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session, waitMs }),
      });
      if (!response.ok) {
        throw new Error(`companion federated inbox answered ${response.status}`);
      }
      const body = (await response.json()) as { messages?: FederatedInboxMessage[] };
      return body.messages ?? [];
    },
    listFederatedPeers: () => createCompanionDeps(companionAdminUrl()).listPeers(),
  });
}

const invokedAsScript = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedAsScript) {
  process.exit(await runMain());
}
