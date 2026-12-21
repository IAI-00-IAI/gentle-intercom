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

import { pathToFileURL } from "node:url";
import { getIntercomDirPath } from "./broker/paths.ts";
import { IntercomClient } from "./broker/client.ts";
import { loadConfig } from "./config.ts";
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
import type { CrossMachineProvenance, Message, SessionInfo, SessionRegistration } from "./types.ts";

export const CLI_USAGE = `usage: gentle-intercom <list|send|ask> [--to <name|session-id>] [--text <message>]
                        [--timeout-ms <n>] [--no-wake] [--name <session-name>] [--json]
       gentle-intercom inbox [--wait-ms <n>] [--json]
       gentle-intercom tail [--seconds <n>] [--json]
       gentle-intercom reply --to <name|session-id> --id <message-id> --text <message> [--json]`;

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

export interface CliOptions {
  command: "list" | "send" | "ask" | "relay" | "inbox" | "tail" | "reply";
  to: string | null;
  text: string | null;
  envelopeStdin: boolean;
  timeoutMs: number;
  name: string;
  json: boolean;
  noWake: boolean;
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
    waitMs: 500,
    seconds: null,
    id: null,
  };

  const [command, ...rest] = argv;
  if (command !== "list" && command !== "send" && command !== "ask" && command !== "relay"
    && command !== "inbox" && command !== "tail" && command !== "reply") {
    throw new CliUsageError(`unknown command: ${String(command)}\n${CLI_USAGE}`);
  }
  opts.command = command;

  if (command === "relay"
    && (rest.filter((arg) => arg === "--envelope-stdin").length !== 1
      || rest.filter((arg) => arg === "--json").length > 1
      || rest.some((arg) => arg !== "--envelope-stdin" && arg !== "--json"))) {
    throw new CliUsageError(`relay requires only --envelope-stdin (and optional --json)\n${CLI_USAGE}`);
  }

  let nameExplicit = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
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
    const value = rest[i + 1];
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
    if (opts.noWake && opts.command !== "send") throw new CliUsageError(`--no-wake is only valid for send\n${CLI_USAGE}`);
    const operatorCommand = opts.command === "inbox" || opts.command === "tail" || opts.command === "reply";
    if (operatorCommand && nameExplicit) {
      throw new CliUsageError(`--name is not valid for ${opts.command}: operator commands are always the session "human"\n${CLI_USAGE}`);
    }
    if (opts.command === "reply") {
      if (!opts.to) throw new CliUsageError(`--to is required for reply\n${CLI_USAGE}`);
      if (!opts.id) throw new CliUsageError(`--id is required for reply\n${CLI_USAGE}`);
      if (!opts.text) throw new CliUsageError(`--text is required for reply\n${CLI_USAGE}`);
    } else if (!operatorCommand && opts.command !== "list") {
      if (!opts.to) throw new CliUsageError(`--to is required for ${opts.command}\n${CLI_USAGE}`);
      if (!opts.text) throw new CliUsageError(`--text is required for ${opts.command}\n${CLI_USAGE}`);
    }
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
  federatedSend?: (target: FederatedTarget, text: string) => Promise<FederatedSendResult>;
  /**
   * The peer rows of the local daemon. Injected for the same reason as the two above: a
   * test needs to see the three states without a peer, and a roster that can only be
   * tested against a live peer is a roster tested sometimes.
   */
  listFederatedPeers?: () => Promise<readonly FederatedPeerRow[]>;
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
  const reportFailure = (message: string, code = 1, reason?: string): number => {
    if (argv.includes("--json")) {
      out.write(`${JSON.stringify({ ok: false, error: message, ...(reason ? { reason } : {}) })}\n`);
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
    return reportFailure(error instanceof Error ? error.message : String(error));
  }

  // The operator commands are the human at the shell: a fixed session name and id
  // (`human`), so a `send --to human` from any session reaches the operator across
  // invocations through the broker's mailbox, without a new protocol message.
  const operatorCommand = opts.command === "inbox" || opts.command === "tail" || opts.command === "reply";
  const registrationName = relayEnvelope
    ? relaySenderName(relayEnvelope.origin)
    : operatorCommand ? "human" : opts.name;
  try {
    await deps.client.connect(
      buildCliRegistration(registrationName, Date.now(), Boolean(relayEnvelope)),
      operatorCommand ? "human" : undefined,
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
    );
  }

  try {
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
    client: new IntercomClient(),
    machineName: config.crossMachine.machineName,
    crossMachineSend: (target, text, origin) => sendCrossMachine(target, text, origin, {
      remoteCommand: config.crossMachine.remoteCommand,
    }),
    // The local daemon signs, because the Ed25519 key must not leave it: intercom asks
    // itself and the daemon asks the peer. Same deps as the extension builds, so the CLI
    // and the tool cannot disagree about how a federated send is addressed.
    federatedSend: (target, text) => sendFederated(target, text, createCompanionDeps(companionAdminUrl())),
    listFederatedPeers: () => createCompanionDeps(companionAdminUrl()).listPeers(),
  });
}

const invokedAsScript = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedAsScript) {
  process.exit(await runMain());
}
