import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLI_USAGE,
  DEFAULT_CLI_ASK_TIMEOUT_MS,
  parseCliArgs,
  buildCliRegistration,
  runCli,
  type CliClient,
} from "./cli.ts";
import { parseCrossMachineTarget } from "./cross-machine-discovery.ts";
import type { CrossMachineProvenance, Message, SessionInfo, SessionRegistration } from "./types.ts";

class MemorySink {
  chunks: string[] = [];
  write(chunk: string): void {
    this.chunks.push(chunk);
  }
  text(): string {
    return this.chunks.join("");
  }
}

interface FakeClientOptions {
  sessions?: SessionInfo[];
  sendResult?: { id: string; delivered: boolean; reason?: string };
  replyOnSend?: { from: SessionInfo; text: string };
  unrelatedReplyOnSend?: boolean;
  sendError?: Error;
  connectError?: Error;
  listError?: Error;
  /**
   * Messages the broker hands over as soon as a `message` listener exists -- a mailbox
   * flush is exactly that: delivered on register, not when someone asks for it.
   */
  messagesOnListen?: Array<{ from: SessionInfo; message: Message }>;
}

class FakeClient implements CliClient {
  registrations: SessionRegistration[] = [];
  /** The stable session id each registration asked for, in order. */
  sessionIds: Array<string | undefined> = [];
  sends: Array<{ to: string; text: string; replyTo?: string; expectsReply?: boolean; noWake?: boolean; crossMachine?: CrossMachineProvenance }> = [];
  disconnected = false;
  private readonly options: FakeClientOptions;
  private listeners: Array<(from: SessionInfo, message: Message) => void> = [];
  private queued: Array<{ from: SessionInfo; message: Message }>;

  constructor(options: FakeClientOptions = {}) {
    this.options = options;
    this.queued = [...(options.messagesOnListen ?? [])];
  }

  async connect(session: SessionRegistration, sessionId?: string): Promise<void> {
    this.registrations.push(session);
    this.sessionIds.push(sessionId);
    if (this.options.connectError) throw this.options.connectError;
  }

  async listSessions(): Promise<SessionInfo[]> {
    if (this.options.listError) throw this.options.listError;
    return this.options.sessions ?? [];
  }

  async send(to: string, options: { text: string; replyTo?: string; expectsReply?: boolean; noWake?: boolean; crossMachine?: CrossMachineProvenance }): Promise<{ id: string; delivered: boolean; reason?: string }> {
    this.sends.push({ to, text: options.text, ...(options.replyTo !== undefined ? { replyTo: options.replyTo } : {}), expectsReply: options.expectsReply, ...(options.noWake ? { noWake: true } : {}), ...(options.crossMachine ? { crossMachine: options.crossMachine } : {}) });
    if (this.options.sendError) {
      throw this.options.sendError;
    }
    if (this.options.unrelatedReplyOnSend) {
      for (const listener of this.listeners) {
        listener(sessionFixture(), { id: "unrelated", timestamp: Date.now(), replyTo: "other-id", content: { text: "wrong reply" } });
      }
    }
    if (this.options.replyOnSend) {
      const reply: Message = {
        id: "reply-1",
        timestamp: Date.now(),
        replyTo: "sent-1",
        content: { text: this.options.replyOnSend.text },
      };
      for (const listener of this.listeners) {
        listener(this.options.replyOnSend.from, reply);
      }
    }
    return this.options.sendResult ?? { id: "sent-1", delivered: true };
  }

  on(_event: "message", listener: (from: SessionInfo, message: Message) => void): unknown {
    this.listeners.push(listener);
    const pending = this.queued;
    this.queued = [];
    for (const entry of pending) listener(entry.from, entry.message);
    return this;
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
  }
}

function messageFixture(overrides: Partial<Message> = {}): Message {
  return { id: "msg-1", timestamp: 1, content: { text: "hola" }, ...overrides };
}

function sessionFixture(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "0123456789abcdef",
    cwd: "/repo",
    model: "test-model",
    pid: 123,
    startedAt: 1,
    lastActivity: 2,
    name: "worker",
    ...overrides,
  };
}

test("parseCliArgs accepts list with defaults", () => {
  const opts = parseCliArgs(["list"]);
  assert.equal(opts.command, "list");
  assert.equal(opts.json, false);
  assert.equal(opts.timeoutMs, DEFAULT_CLI_ASK_TIMEOUT_MS);
  assert.equal(opts.name, "pi-intercom-cli");
});

test("parseCliArgs parses send options", () => {
  const opts = parseCliArgs(["send", "--to", "worker", "--text", "hello", "--name", "bridge", "--json"]);
  assert.deepEqual(
    { command: opts.command, to: opts.to, text: opts.text, name: opts.name, json: opts.json },
    { command: "send", to: "worker", text: "hello", name: "bridge", json: true },
  );
});

test("parseCliArgs parses ask timeout", () => {
  const opts = parseCliArgs(["ask", "--to", "worker", "--text", "?", "--timeout-ms", "5000"]);
  assert.equal(opts.timeoutMs, 5000);
});

test("parseCliArgs rejects unknown commands and options", () => {
  assert.throws(() => parseCliArgs([]), /unknown command/);
  assert.throws(() => parseCliArgs(["teleport"]), /unknown command/);
  assert.throws(() => parseCliArgs(["send", "--carrier-pigeon", "x"]), /unknown option/);
  assert.throws(() => parseCliArgs(["send", "--to"]), /missing value/);
});

test("parseCliArgs rejects invalid timeout values", () => {
  for (const value of ["0", "soon", "50garbage", "1.5", "-1", "9007199254740992"]) {
    assert.throws(() => parseCliArgs(["ask", "--to", "w", "--text", "?", "--timeout-ms", value]), /invalid --timeout-ms/);
  }
});

test("parseCliArgs requires --to and --text for send/ask", () => {
  assert.throws(() => parseCliArgs(["send", "--text", "hi"]), /--to is required/);
  assert.throws(() => parseCliArgs(["send", "--to", "w"]), /--text is required/);
  assert.throws(() => parseCliArgs(["ask", "--to", "w"]), /--text is required/);
  assert.throws(() => parseCliArgs(["send", "--to", "w", "--text-stdin", "ignored"]), /unknown option/);
});

test("parseCliArgs keeps relay hidden and restricted to an stdin envelope", () => {
  assert.doesNotMatch(CLI_USAGE, /relay/);
  assert.equal(parseCliArgs(["relay", "--envelope-stdin", "--json"]).envelopeStdin, true);
  for (const argv of [
    ["relay"],
    ["relay", "--envelope-stdin", "--text", "hello"],
    ["relay", "--envelope-stdin", "--text", ""],
    ["relay", "--envelope-stdin", "--name", "pi-intercom-cli"],
    ["relay", "--envelope-stdin", "--envelope-stdin"],
  ]) {
    assert.throws(() => parseCliArgs(argv), /relay requires only --envelope-stdin/);
  }
});

test("buildCliRegistration fills required session fields", () => {
  const registration = buildCliRegistration("bridge", 42);
  assert.equal(registration.name, "bridge");
  assert.equal(registration.model, "pi-intercom-cli");
  assert.equal(registration.startedAt, 42);
  assert.equal(registration.lastActivity, 42);
  assert.equal(typeof registration.cwd, "string");
  assert.equal(typeof registration.pid, "number");
});

test("runCli list prints roster rows", async () => {
  const client = new FakeClient({ sessions: [sessionFixture()] });
  const out = new MemorySink();
  const err = new MemorySink();
  const code = await runCli(["list"], { client, out, err });
  assert.equal(code, 0);
  assert.match(out.text(), /^worker\t01234567\ttest-model\t\?\t\/repo\n$/);
  assert.equal(err.text(), "");
  assert.equal(client.disconnected, true);
});

test("runCli list --json emits machine-readable roster", async () => {
  const client = new FakeClient({ sessions: [sessionFixture({ name: undefined })] });
  const out = new MemorySink();
  const code = await runCli(["list", "--json"], { client, out, err: new MemorySink() });
  assert.equal(code, 0);
  const result = JSON.parse(out.text()) as { ok: boolean; sessions: Array<{ name: string; id: string }> };
  assert.equal(result.ok, true);
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].name, "(unnamed)");
  assert.equal(result.sessions[0].id, "0123456789abcdef");
});

test("runCli send reports delivery", async () => {
  const client = new FakeClient();
  const out = new MemorySink();
  const err = new MemorySink();
  const code = await runCli(["send", "--to", "worker", "--text", "build failed"], { client, out, err });
  assert.equal(code, 0);
  assert.match(out.text(), /^delivered to worker \(sent-1\)\n$/);
  assert.deepEqual(client.sends, [{ to: "worker", text: "build failed", expectsReply: undefined }]);
});

test("runCli send --no-wake marks only a local send as no-wake", async () => {
  const client = new FakeClient();
  assert.equal(await runCli(["send", "--to", "worker", "--text", "paused the job", "--no-wake"], { client, out: new MemorySink(), err: new MemorySink() }), 0);
  assert.deepEqual(client.sends, [{ to: "worker", text: "paused the job", expectsReply: undefined, noWake: true }]);

  for (const argv of [["ask", "--to", "worker", "--text", "status?", "--no-wake"], ["send", "--to", "worker@laptop", "--text", "hi", "--no-wake"]]) {
    const err = new MemorySink();
    assert.equal(await runCli(argv, { client, out: new MemorySink(), err }), 1);
    assert.match(err.text(), /--no-wake is (only valid for send|not supported for cross-machine send)/);
  }
  assert.equal(client.sends.length, 1);
});

test("runCli send exits 1 on delivery failure", async () => {
  const client = new FakeClient({ sendResult: { id: "sent-1", delivered: false, reason: "Session not found" } });
  const out = new MemorySink();
  const err = new MemorySink();
  const code = await runCli(["send", "--to", "ghost", "--text", "hi"], { client, out, err });
  assert.equal(code, 1);
  assert.match(err.text(), /delivery failed: Session not found/);
});

test("runCli does not fall back to cross-machine send after local failure", async () => {
  const client = new FakeClient({ sendResult: { id: "sent-1", delivered: false, reason: "Session not found" } });
  const out = new MemorySink();
  const err = new MemorySink();
  let attempted = false;
  const code = await runCli(["send", "--to", "reviewer", "--text", "hello", "--name", "worker", "--json"], {
    client,
    out,
    err,
    crossMachineSend: async () => {
      attempted = true;
      throw new Error("should not run");
    },
  });
  assert.equal(code, 1);
  assert.equal(attempted, false);
  assert.match(JSON.parse(out.text()).error, /delivery failed: Session not found/);
});

test("runCli treats name@machine as an explicit remote address before local delivery", async () => {
  const client = new FakeClient();
  const code = await runCli(["send", "--to", "reviewer@workstation", "--text", "hello"], {
    client,
    out: new MemorySink(),
    err: new MemorySink(),
    crossMachineSend: async () => ({ machine: { label: "workstation", target: "workstation.example", enabled: true }, agent: { name: "reviewer" }, stdout: "" }),
  });
  assert.equal(code, 0);
  assert.equal(client.sends.length, 0);
});

test("runCli and discovery share the explicit remote address corpus", async () => {
  for (const target of ["reviewer@workstation", "00000000-0000-4000-8000-000000000001@workstation"]) {
    assert.doesNotThrow(() => parseCrossMachineTarget(target));
    const code = await runCli(["send", "--to", target, "--text", "hello"], {
      client: new FakeClient(),
      out: new MemorySink(),
      err: new MemorySink(),
      crossMachineSend: async () => ({ machine: { label: "workstation", target: "host", enabled: true }, agent: { name: "reviewer" }, stdout: "" }),
    });
    assert.equal(code, 0);
  }

  for (const target of ["@workstation", "reviewer@", "reviewer@@workstation", " reviewer@workstation", "reviewer@workstation ", "review er@workstation", "reviewer@work\tstation"]) {
    assert.throws(() => parseCrossMachineTarget(target), /expected name@machine or full-session-uuid@machine/);
    const client = new FakeClient();
    const code = await runCli(["send", "--to", target, "--text", "hello"], { client, out: new MemorySink(), err: new MemorySink() });
    assert.equal(code, 1);
    assert.equal(client.registrations.length, 0);
    assert.equal(client.sends.length, 0);
  }

  const client = new FakeClient();
  assert.equal(await runCli(["ask", "--to", "reviewer@workstation", "--text", "hello"], {
    client, out: new MemorySink(), err: new MemorySink(),
  }), 1);
  assert.equal(client.registrations.length, 0);
});

test("runCli relay registers an ephemeral asserted sender and forwards the envelope", async () => {
  const client = new FakeClient();
  const out = new MemorySink();
  const code = await runCli(["relay", "--envelope-stdin", "--json"], {
    client,
    out,
    err: new MemorySink(),
    readStdin: async () => JSON.stringify({ version: 1, target: "reviewer", text: "hello", trust: "ssh-asserted", origin: { name: "worker", sessionId: "00000000-0000-4000-8000-000000000001", machine: "laptop" } }),
  });
  assert.equal(code, 0);
  assert.equal(client.registrations[0]?.name, "worker@laptop");
  assert.equal(client.registrations[0]?.runtimeFallbackAlias, true);
  assert.equal(client.sends[0]?.to, "reviewer");
  assert.equal(client.sends[0]?.text, "[Unverified cross-machine origin]\nhello");
  assert.deepEqual(client.sends[0]?.crossMachine, {
    type: "ssh-relay",
    version: 1,
    origin: { name: "worker", sessionId: "00000000-0000-4000-8000-000000000001", machine: "laptop" },
    trust: "ssh-asserted",
  });
});

test("runCli relay cannot recurse to a remote address", async () => {
  const client = new FakeClient();
  const code = await runCli(["relay", "--envelope-stdin", "--json"], {
    client,
    out: new MemorySink(),
    err: new MemorySink(),
    readStdin: async () => JSON.stringify({ version: 1, target: "reviewer@workstation", text: "hello", trust: "ssh-asserted", origin: { name: "worker", sessionId: "session", machine: "laptop" } }),
  });
  assert.equal(code, 1);
  assert.equal(client.registrations.length, 0);
  assert.equal(client.sends.length, 0);
});

test("runCli ask prints the reply", async () => {
  const client = new FakeClient({ unrelatedReplyOnSend: true, replyOnSend: { from: sessionFixture(), text: "all good" } });
  const out = new MemorySink();
  const err = new MemorySink();
  const code = await runCli(["ask", "--to", "worker", "--text", "status?"], { client, out, err });
  assert.equal(code, 0);
  assert.equal(out.text(), "all good\n");
  assert.equal(client.sends[0]?.expectsReply, true);
});

test("runCli ask ignores unrelated replyTo and times out", async () => {
  const out = new MemorySink();
  const code = await runCli(["ask", "--to", "worker", "--text", "?", "--timeout-ms", "5", "--json"], {
    client: new FakeClient({ unrelatedReplyOnSend: true }), out, err: new MemorySink(),
  });
  assert.equal(code, 2);
  assert.equal(JSON.parse(out.text()).reason, "timeout");
});

test("runCli --json reports usage, connection, list, send, delivery and timeout failures", async () => {
  const cases: Array<{ argv: string[]; client: FakeClient; code: number; error: RegExp; reason?: string }> = [
    { argv: ["send", "--json"], client: new FakeClient(), code: 1, error: /--to is required/ },
    { argv: ["list", "--json"], client: new FakeClient({ connectError: new Error("offline") }), code: 1, error: /offline/ },
    { argv: ["list", "--json"], client: new FakeClient({ listError: new Error("broker rejected") }), code: 1, error: /broker rejected/ },
    { argv: ["send", "--to", "w", "--text", "hi", "--json"], client: new FakeClient({ sendError: new Error("broker rejected") }), code: 1, error: /broker rejected/ },
    { argv: ["send", "--to", "w", "--text", "hi", "--json"], client: new FakeClient({ sendResult: { id: "sent-1", delivered: false, reason: "not found" } }), code: 1, error: /not found/ },
    { argv: ["ask", "--to", "w", "--text", "?", "--timeout-ms", "5", "--json"], client: new FakeClient(), code: 2, error: /timed out/, reason: "timeout" },
  ];
  for (const { argv, client, code, error, reason } of cases) {
    const out = new MemorySink();
    const err = new MemorySink();
    assert.equal(await runCli(argv, { client, out, err }), code);
    assert.equal(err.text(), "");
    const lines = out.text().trim().split("\n");
    assert.equal(lines.length, 1);
    const body = JSON.parse(lines[0]) as { ok: boolean; error: string; reason?: string };
    assert.equal(body.ok, false);
    assert.match(body.error, error);
    assert.equal(body.reason, reason);
  }
});

test("runCli ask --json prints structured reply", async () => {
  const client = new FakeClient({ replyOnSend: { from: sessionFixture(), text: "yes" } });
  const out = new MemorySink();
  const code = await runCli(["ask", "--to", "worker", "--text", "?", "--json"], { client, out, err: new MemorySink() });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out.text()), { ok: true, from: "worker", text: "yes" });
});

test("runCli ask exits 2 on timeout", async () => {
  const client = new FakeClient();
  const err = new MemorySink();
  const code = await runCli(["ask", "--to", "worker", "--text", "?", "--timeout-ms", "50"], { client, out: new MemorySink(), err });
  assert.equal(code, 2);
  assert.match(err.text(), /timed out after 50 ms/);
});

test("runCli ask exits 1 when delivery fails", async () => {
  const client = new FakeClient({ sendResult: { id: "sent-1", delivered: false, reason: "Session not found" } });
  const err = new MemorySink();
  const code = await runCli(["ask", "--to", "ghost", "--text", "?"], { client, out: new MemorySink(), err });
  assert.equal(code, 1);
  assert.match(err.text(), /delivery failed: Session not found/);
});

test("runCli ask exits 1 when the connection breaks during send", async () => {
  const client = new FakeClient({ sendError: new Error("Client disconnected") });
  const err = new MemorySink();
  const code = await runCli(["ask", "--to", "worker", "--text", "?", "--timeout-ms", "2000"], { client, out: new MemorySink(), err });
  assert.equal(code, 1);
  assert.match(err.text(), /delivery failed: Client disconnected/);
});

test("runCli exits 1 with usage text for bad arguments", async () => {
  const client = new FakeClient();
  const err = new MemorySink();
  const code = await runCli(["send"], { client, out: new MemorySink(), err });
  assert.equal(code, 1);
  assert.match(err.text(), new RegExp(CLI_USAGE.slice(0, 20)));
  assert.equal(client.registrations.length, 0);
});

test("packed artifact contains an executable gentle-intercom bin and its runtime modules", () => {
  const temp = mkdtempSync(join(process.cwd(), ".pi-intercom-pack-"));
  const cache = join(temp, "npm-cache");
  const extracted = join(temp, "extracted");
  mkdirSync(cache);
  mkdirSync(extracted);
  try {
    const npmArgs = ["--ignore-scripts", "--cache", cache, "--json"];
    const dryRun = JSON.parse(execFileSync("npm", ["pack", "--dry-run", ...npmArgs], { encoding: "utf8" })) as Array<{ files: Array<{ path: string }> }> | Record<string, { files: Array<{ path: string }> }>;
    const dryRunPackage = Array.isArray(dryRun) ? dryRun[0]! : Object.values(dryRun)[0]!;
    const dryRunFiles = new Set(dryRunPackage.files.map((file) => file.path));
    for (const path of [
      "src/cli.mjs",
      "src/cli.ts",
      "src/cross-machine-discovery.ts",
      "src/cross-machine-envelope.ts",
      "src/cross-machine-transport.ts",
      "src/broker/client.ts",
      "package.json",
    ]) {
      assert.equal(dryRunFiles.has(path), true, `dry-run omitted ${path}`);
    }

    const packed = JSON.parse(execFileSync("npm", ["pack", "--pack-destination", temp, ...npmArgs], { encoding: "utf8" })) as Array<{ filename: string }> | Record<string, { filename: string }>;
    const packedPackage = Array.isArray(packed) ? packed[0]! : Object.values(packed)[0]!;
    const tarball = join(temp, packedPackage.filename);
    const tarFiles = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).trim().split("\n");
    assert.equal(tarFiles.includes("package/src/cli.mjs"), true);
    execFileSync("tar", ["-xzf", tarball, "-C", extracted]);

    const packageRoot = join(extracted, "package");
    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { bin?: Record<string, string> };
    assert.equal(manifest.bin?.["gentle-intercom"], "src/cli.mjs");
    const executable = join(packageRoot, manifest.bin?.["gentle-intercom"] ?? "");
    assert.notEqual(statSync(executable).mode & 0o111, 0);
    const smoke = spawnSync(executable, [], { cwd: packageRoot, encoding: "utf8" });
    assert.equal(smoke.status, 1);
    assert.match(smoke.stderr, /usage: gentle-intercom/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Federated targets (plan F1)
//
// The CLI must parse what the extension parses. A copy would drift, and a CLI that
// disagrees with the tool about what a target means is worse than no CLI at all.
// ---------------------------------------------------------------------------

const FED_FINGERPRINT = "d3b92f19b5e4d654eeb489efee644f74bbc52d3c105ea27b332f997ca5108cb2";
const FED_SESSION = "01a25da3-49bd-70af-9fde-e28faa39e5cf";

test("a federated target reaches the federated transport, never SSH", async () => {
  const client = new FakeClient({ sessions: [] });
  const out = new MemorySink();
  const seen: Array<{ sessionId: string; peerPrefix: string; text: string }> = [];
  let sshCalls = 0;
  const code = await runCli(
    ["send", "--to", `${FED_SESSION}@fed:${FED_FINGERPRINT}`, "--text", "hola"],
    {
      client,
      out,
      err: new MemorySink(),
      federatedSend: async (target, text) => {
        seen.push({ sessionId: target.sessionId, peerPrefix: target.peerPrefix, text });
        return { delivered: true, peer: FED_FINGERPRINT, level: "write" };
      },
      crossMachineSend: async () => {
        sshCalls += 1;
        throw new Error("a federated target is not an SSH target");
      },
    },
  );
  assert.equal(code, 0);
  assert.equal(sshCalls, 0);
  assert.deepEqual(seen, [{ sessionId: FED_SESSION, peerPrefix: FED_FINGERPRINT, text: "hola" }]);
  assert.match(out.text(), /at level "write"/);
});

test("a federated refusal names its kind and sends nothing", async () => {
  const client = new FakeClient({ sessions: [] });
  const err = new MemorySink();
  let sshCalls = 0;
  const code = await runCli(
    ["send", "--to", `${FED_SESSION}@fed:${FED_FINGERPRINT}`, "--text", "hola"],
    {
      client,
      out: new MemorySink(),
      err,
      // The level is read on the peer and write on the session: the intersection has to
      // deny, because a refusal the caller cannot see is the same as silence.
      federatedSend: async () => ({
        delivered: false,
        refusal: { kind: "read-only", because: `${FED_SESSION} is read-only for this peer` },
      }),
      crossMachineSend: async () => {
        sshCalls += 1;
        throw new Error("must not run");
      },
    },
  );
  assert.equal(code, 1);
  assert.equal(sshCalls, 0);
  assert.equal(client.sends.length, 0, "a refused federated send must not fall back to local delivery");
  assert.match(err.text(), /read-only/);
  assert.match(err.text(), /is read-only for this peer/);
});

test("a federated target without a fingerprint is named, not left to the SSH parser", async () => {
  const client = new FakeClient({ sessions: [] });
  const err = new MemorySink();
  let sshCalls = 0;
  const code = await runCli(["send", "--to", `${FED_SESSION}@fed:`, "--text", "hola"], {
    client,
    out: new MemorySink(),
    err,
    crossMachineSend: async () => {
      sshCalls += 1;
      throw new Error("must not run");
    },
  });
  assert.equal(code, 1);
  assert.equal(sshCalls, 0, "an incomplete federated target must not be read as a host name");
  assert.match(err.text(), /needs a session and a peer fingerprint/);
});

test("ask refuses a federated target before connecting, because no answer can arrive", async () => {
  const client = new FakeClient({ sessions: [] });
  const err = new MemorySink();
  const code = await runCli(["ask", "--to", `${FED_SESSION}@fed:${FED_FINGERPRINT}`, "--text", "?"], {
    client,
    out: new MemorySink(),
    err,
    federatedSend: async () => {
      throw new Error("ask must not send");
    },
  });
  assert.equal(code, 1);
  assert.equal(client.registrations.length, 0, "a refused ask must not register with the broker");
  assert.match(err.text(), /returns no answer/);
});

test("regression: a local send does not touch the federated transport", async () => {
  const client = new FakeClient({ sessions: [sessionFixture({ name: "worker" })] });
  let federatedCalls = 0;
  const code = await runCli(["send", "--to", "worker", "--text", "build failed"], {
    client,
    out: new MemorySink(),
    err: new MemorySink(),
    federatedSend: async () => {
      federatedCalls += 1;
      throw new Error("must not run");
    },
  });
  assert.equal(code, 0);
  assert.equal(federatedCalls, 0);
  assert.equal(client.sends.length, 1);
});

test("regression: name@machine still goes to SSH, not to the federation", async () => {
  const client = new FakeClient();
  let federatedCalls = 0;
  const code = await runCli(["send", "--to", "reviewer@workstation", "--text", "hello"], {
    client,
    out: new MemorySink(),
    err: new MemorySink(),
    federatedSend: async () => {
      federatedCalls += 1;
      throw new Error("must not run");
    },
    crossMachineSend: async () => ({ machine: { label: "workstation", target: "workstation.example", enabled: true }, agent: { name: "reviewer" }, stdout: "" }),
  });
  assert.equal(code, 0);
  assert.equal(federatedCalls, 0);
  assert.equal(client.sends.length, 0);
});

// ---------------------------------------------------------------------------
// Federated roster (plan F2)
//
// Three states, kept apart on purpose: a peer that did not answer is not a peer without
// sessions, and a daemon that cannot answer is not a machine that knows nobody.
// ---------------------------------------------------------------------------

test("the roster lists a peer's sessions under its own name, never flattened", async () => {
  const client = new FakeClient({ sessions: [sessionFixture({ name: "worker" })] });
  const out = new MemorySink();
  const code = await runCli(["list"], {
    client,
    out,
    err: new MemorySink(),
    listFederatedPeers: async () => [
      {
        fingerprint: FED_FINGERPRINT,
        label: "ricardoHP",
        level: "write",
        fetch: "answered",
        sessions: [
          { id: FED_SESSION, alias: "NEW", level: "write" },
          { id: "01a2ffff-0000-4000-8000-000000000002", level: "read" },
        ],
      },
    ],
  });
  assert.equal(code, 0);
  const text = out.text();
  assert.match(text, /^worker\t01234567/m, "the local roster is unchanged");
  assert.match(text, /ricardoHP@fed:d3b92f19\twrite\t2 sessions/);
  // The machine is in the name: a bare alias resolves to the wrong one across machines.
  assert.match(text, /\n  NEW@fed:d3b92f19\twrite\n/);
  assert.match(text, /\n  01a2ffff@fed:d3b92f19\tread\n/);
});

test("a peer that did not answer says not measured, with its reason", async () => {
  const client = new FakeClient({ sessions: [] });
  const out = new MemorySink();
  const code = await runCli(["list"], {
    client,
    out,
    err: new MemorySink(),
    listFederatedPeers: async () => [
      { fingerprint: FED_FINGERPRINT, label: "ricardoHP", level: "write", fetch: "unreachable", reason: "connect ECONNREFUSED", sessions: null },
    ],
  });
  assert.equal(code, 0);
  assert.match(out.text(), /ricardoHP@fed:d3b92f19\twrite\tnot measured\tconnect ECONNREFUSED/);
  // An empty list here would read as "the peer has no sessions", which it never said.
  assert.doesNotMatch(out.text(), /0 sessions/);
});

test("a peer that answered with no sessions says zero, not not-measured", async () => {
  const client = new FakeClient({ sessions: [] });
  const out = new MemorySink();
  const code = await runCli(["list"], {
    client,
    out,
    err: new MemorySink(),
    listFederatedPeers: async () => [
      { fingerprint: FED_FINGERPRINT, label: "ricardoHP", level: "write", fetch: "answered", sessions: [] },
    ],
  });
  assert.equal(code, 0);
  assert.match(out.text(), /ricardoHP@fed:d3b92f19\twrite\t0 sessions/);
  assert.doesNotMatch(out.text(), /not measured/);
});

test("a daemon that cannot answer is unavailable, not a machine with no peers", async () => {
  const client = new FakeClient({ sessions: [] });
  const out = new MemorySink();
  const code = await runCli(["list"], {
    client,
    out,
    err: new MemorySink(),
    listFederatedPeers: async () => {
      throw new Error("the local daemon answered 503 for the peer list");
    },
  });
  assert.equal(code, 0, "a roster the daemon cannot serve does not fail the local roster");
  assert.match(out.text(), /federated\tunavailable\tthe local daemon answered 503/);
  assert.doesNotMatch(out.text(), /not listed/);
});

test("no peer configured is the not-listed state, and it is said", async () => {
  const client = new FakeClient({ sessions: [] });
  const out = new MemorySink();
  const code = await runCli(["list"], {
    client,
    out,
    err: new MemorySink(),
    listFederatedPeers: async () => [],
  });
  assert.equal(code, 0);
  assert.match(out.text(), /federated\tnot listed\tno peer is configured on this machine/);
});

test("regression: without a peer source the local roster prints what it always did", async () => {
  const client = new FakeClient({ sessions: [sessionFixture({ name: "worker" })] });
  const out = new MemorySink();
  const code = await runCli(["list"], { client, out, err: new MemorySink() });
  assert.equal(code, 0);
  assert.match(out.text(), /^worker\t01234567\ttest-model\t\?\t\/repo\n$/);
  assert.doesNotMatch(out.text(), /federated/);
});

// ---------------------------------------------------------------------------
// Operator CLI (plan operator-cli, T1)
//
// The human is a participant, not a special case: `inbox`, `tail` and `reply` register
// as a session whose name is also its stable id — `human` by default, or whatever
// `--name` / GENTLE_INTERCOM_OPERATOR_NAME says — so `send --to <name>` reaches that
// operator across invocations, with no new protocol message. They never wake a
// session: the operator is receive-side.
// ---------------------------------------------------------------------------

test("parseCliArgs defaults the operator commands to a bounded window, no reply id and the human name", () => {
  const previous = process.env.GENTLE_INTERCOM_OPERATOR_NAME;
  delete process.env.GENTLE_INTERCOM_OPERATOR_NAME;
  try {
    const inbox = parseCliArgs(["inbox"]);
    assert.equal(inbox.command, "inbox");
    assert.equal(inbox.waitMs, 500);
    assert.equal(inbox.json, false);
    assert.equal(inbox.id, null);
    assert.equal(inbox.name, "human", "the operator defaults to the session 'human'");

    const tail = parseCliArgs(["tail"]);
    assert.equal(tail.command, "tail");
    assert.equal(tail.seconds, null, "an unbounded tail is the default: it runs until a signal");
    assert.equal(tail.name, "human");
  } finally {
    if (previous !== undefined) process.env.GENTLE_INTERCOM_OPERATOR_NAME = previous;
  }
});

test("the operator name can be chosen with --name or GENTLE_INTERCOM_OPERATOR_NAME", () => {
  assert.equal(parseCliArgs(["inbox", "--name", "alice"]).name, "alice");
  assert.equal(parseCliArgs(["tail", "--name", "ops-1"]).name, "ops-1");
  assert.equal(parseCliArgs(["reply", "--to", "w", "--id", "m", "--text", "hi", "--name", "ops_2"]).name, "ops_2");

  const previous = process.env.GENTLE_INTERCOM_OPERATOR_NAME;
  process.env.GENTLE_INTERCOM_OPERATOR_NAME = "family-pc";
  try {
    assert.equal(parseCliArgs(["inbox"]).name, "family-pc", "the environment names the operator when --name is absent");
    assert.equal(parseCliArgs(["inbox", "--name", "alice"]).name, "alice", "--name beats the environment");
  } finally {
    if (previous === undefined) delete process.env.GENTLE_INTERCOM_OPERATOR_NAME;
    else process.env.GENTLE_INTERCOM_OPERATOR_NAME = previous;
  }
});

test("parseCliArgs parses the operator options", () => {
  const inbox = parseCliArgs(["inbox", "--wait-ms", "250", "--json"]);
  assert.deepEqual({ waitMs: inbox.waitMs, json: inbox.json }, { waitMs: 250, json: true });

  assert.equal(parseCliArgs(["tail", "--seconds", "30"]).seconds, 30);
  assert.equal(parseCliArgs(["tail", "--seconds", "0"]).seconds, 0);

  const reply = parseCliArgs(["reply", "--to", "worker", "--id", "msg-1", "--text", "on it"]);
  assert.deepEqual(
    { command: reply.command, to: reply.to, id: reply.id, text: reply.text },
    { command: "reply", to: "worker", id: "msg-1", text: "on it" },
  );
});

test("parseCliArgs rejects invalid operator values and incomplete replies", () => {
  for (const value of ["-1", "soon", "1.5", "50garbage", "9007199254740992"]) {
    assert.throws(() => parseCliArgs(["inbox", "--wait-ms", value]), /invalid --wait-ms/);
    assert.throws(() => parseCliArgs(["tail", "--seconds", value]), /invalid --seconds/);
  }
  assert.throws(() => parseCliArgs(["reply", "--to", "w", "--text", "hi"]), /--id is required/);
  assert.throws(() => parseCliArgs(["reply", "--id", "msg-1", "--text", "hi"]), /--to is required/);
  assert.throws(() => parseCliArgs(["reply", "--to", "w", "--id", "msg-1"]), /--text is required/);
  // The name is also the stable session id: whitespace, "@" and over-long names are refused.
  for (const name of ["", "bad name", "a@b", "x".repeat(65)]) {
    for (const argv of [
      ["inbox", "--name", name],
      ["tail", "--name", name],
      ["reply", "--to", "w", "--id", "m", "--text", "hi", "--name", name],
    ]) {
      assert.throws(() => parseCliArgs(argv), /invalid operator name/);
    }
  }
  for (const name of ["alice", "ricardo-PC", "ops_1", "a.b"]) {
    assert.equal(parseCliArgs(["inbox", "--name", name]).name, name);
  }
});

test("the usage string lists the operator commands", () => {
  assert.match(CLI_USAGE, /inbox/);
  assert.match(CLI_USAGE, /tail/);
  assert.match(CLI_USAGE, /reply/);
  assert.match(CLI_USAGE, /--id/);
  assert.match(CLI_USAGE, /--name <operator>/);
});

test("runCli inbox registers as the human session and prints what the broker delivered", async () => {
  const client = new FakeClient({
    messagesOnListen: [
      { from: sessionFixture({ name: "worker", id: "worker-id" }), message: messageFixture({ id: "msg-1", content: { text: "build failed" } }) },
      { from: sessionFixture({ name: undefined, id: "abcdef01" }), message: messageFixture({ id: "msg-2", content: { text: "and again" } }) },
    ],
  });
  const out = new MemorySink();
  const err = new MemorySink();
  const code = await runCli(["inbox", "--wait-ms", "0"], { client, out, err });
  assert.equal(code, 0);
  assert.equal(err.text(), "");
  assert.equal(out.text(), "worker msg-1 build failed\nabcdef01 msg-2 and again\n");
  assert.equal(client.registrations[0]?.name, "human");
  assert.equal(client.sessionIds[0], "human", "the stable id is what makes send --to human reach the operator");
  assert.equal(client.sends.length, 0);
  assert.equal(client.disconnected, true);
});

test("runCli inbox --name registers under that name and its stable session id", async () => {
  const client = new FakeClient();
  const out = new MemorySink();
  assert.equal(await runCli(["inbox", "--wait-ms", "0", "--name", "alice"], { client, out, err: new MemorySink() }), 0);
  assert.equal(client.registrations[0]?.name, "alice");
  assert.equal(client.sessionIds[0], "alice", "send --to alice reaches this operator");
});

test("runCli reply --name replies as the named operator", async () => {
  const client = new FakeClient();
  const out = new MemorySink();
  assert.equal(await runCli(["reply", "--to", "worker", "--id", "msg-1", "--text", "ok", "--name", "alice"], { client, out, err: new MemorySink() }), 0);
  assert.equal(client.registrations[0]?.name, "alice");
  assert.equal(client.sessionIds[0], "alice");
});

test("runCli inbox with no messages is success, and --json says so", async () => {
  const client = new FakeClient();
  const out = new MemorySink();
  assert.equal(await runCli(["inbox", "--wait-ms", "0", "--json"], { client, out, err: new MemorySink() }), 0);
  assert.deepEqual(JSON.parse(out.text()), { ok: true, messages: [] });
});

test("runCli inbox --json keeps the reply correlation it will be answered with", async () => {
  const client = new FakeClient({
    messagesOnListen: [
      { from: sessionFixture({ name: "worker" }), message: messageFixture({ id: "msg-1", replyTo: "ask-9", content: { text: "all good" } }) },
      { from: sessionFixture({ name: "worker" }), message: messageFixture({ id: "msg-2", content: { text: "plain" } }) },
    ],
  });
  const out = new MemorySink();
  assert.equal(await runCli(["inbox", "--wait-ms", "0", "--json"], { client, out, err: new MemorySink() }), 0);
  assert.deepEqual(JSON.parse(out.text()), {
    ok: true,
    messages: [
      { from: "worker", id: "msg-1", text: "all good", replyTo: "ask-9" },
      { from: "worker", id: "msg-2", text: "plain" },
    ],
  });
});

test("runCli tail prints each message as it arrives and stops at its --seconds bound", async () => {
  const client = new FakeClient({
    messagesOnListen: [
      { from: sessionFixture({ name: "worker" }), message: messageFixture({ id: "msg-1", content: { text: "one" } }) },
      { from: sessionFixture({ name: "worker" }), message: messageFixture({ id: "msg-2", content: { text: "two" } }) },
    ],
  });
  const out = new MemorySink();
  const code = await runCli(["tail", "--seconds", "0"], { client, out, err: new MemorySink() });
  assert.equal(code, 0);
  assert.equal(out.text(), "worker msg-1 one\nworker msg-2 two\n");
  assert.equal(client.registrations[0]?.name, "human");
  assert.equal(client.sessionIds[0], "human");
  assert.equal(client.disconnected, true);
});

test("runCli tail --json prints one JSON object per line", async () => {
  const client = new FakeClient({
    messagesOnListen: [
      { from: sessionFixture({ name: "worker" }), message: messageFixture({ id: "msg-1", replyTo: "ask-9", content: { text: "one" } }) },
      { from: sessionFixture({ name: "worker" }), message: messageFixture({ id: "msg-2", content: { text: "two" } }) },
    ],
  });
  const out = new MemorySink();
  assert.equal(await runCli(["tail", "--seconds", "0", "--json"], { client, out, err: new MemorySink() }), 0);
  const lines = out.text().trim().split("\n");
  assert.equal(lines.length, 2, "a tail is a stream, not one document");
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    { from: "worker", id: "msg-1", text: "one", replyTo: "ask-9" },
    { from: "worker", id: "msg-2", text: "two" },
  ]);
});

test("runCli tail exits 0 on Ctrl-C and stops listening", async () => {
  const client = new FakeClient({
    messagesOnListen: [{ from: sessionFixture({ name: "worker" }), message: messageFixture({ content: { text: "one" } }) }],
  });
  const out = new MemorySink();
  const handlers: Array<() => void> = [];
  let unsubscribed = false;
  const running = runCli(["tail"], {
    client,
    out,
    err: new MemorySink(),
    signals: {
      onStop: (handler) => {
        handlers.push(handler);
        return () => {
          unsubscribed = true;
        };
      },
    },
  });
  // An unbounded tail is only stopped from outside: no --seconds, no exit of its own.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(handlers.length, 1, "an unbounded tail must listen for its stop signal");
  assert.equal(await Promise.race([running, new Promise<number>((resolve) => setTimeout(() => resolve(-1), 50))]), -1, "without a signal the tail keeps running");
  handlers[0]!();
  assert.equal(await running, 0);
  assert.equal(unsubscribed, true, "the signal listener must not outlive the command");
  assert.equal(out.text(), "worker msg-1 one\n");
  assert.equal(client.disconnected, true);
});

test("runCli reply correlates the answer and says who it answered", async () => {
  const client = new FakeClient();
  const out = new MemorySink();
  const code = await runCli(["reply", "--to", "worker", "--id", "msg-1", "--text", "on it"], { client, out, err: new MemorySink() });
  assert.equal(code, 0);
  assert.equal(out.text(), "replied to worker (msg-1)\n");
  assert.deepEqual(client.sends, [{ to: "worker", text: "on it", replyTo: "msg-1", expectsReply: undefined }]);
  assert.equal(client.registrations[0]?.name, "human");
  assert.equal(client.sessionIds[0], "human");
});

test("runCli reply --json reports the correlation and never expects a reply", async () => {
  const client = new FakeClient();
  const out = new MemorySink();
  assert.equal(await runCli(["reply", "--to", "worker", "--id", "msg-1", "--text", "on it", "--json"], { client, out, err: new MemorySink() }), 0);
  assert.deepEqual(JSON.parse(out.text()), { ok: true, replyTo: "msg-1" });
  assert.equal(client.sends[0]?.expectsReply, undefined, "a reply is an answer, not a question");
});

test("runCli reply exits 1 with the reason when delivery fails", async () => {
  const client = new FakeClient({ sendResult: { id: "sent-1", delivered: false, reason: "Session not found" } });
  const err = new MemorySink();
  assert.equal(await runCli(["reply", "--to", "ghost", "--id", "msg-1", "--text", "hi"], { client, out: new MemorySink(), err }), 1);
  assert.match(err.text(), /reply delivery failed: Session not found/);

  const jsonErr = new MemorySink();
  const jsonOut = new MemorySink();
  assert.equal(await runCli(["reply", "--to", "ghost", "--id", "msg-1", "--text", "hi", "--json"], { client, out: jsonOut, err: jsonErr }), 1);
  assert.equal(jsonErr.text(), "");
  assert.equal(JSON.parse(jsonOut.text()).ok, false);
  assert.match(JSON.parse(jsonOut.text()).error, /Session not found/);
});

test("runCli reply without its flags is a usage error and never registers", async () => {
  const client = new FakeClient();
  for (const argv of [
    ["reply", "--id", "msg-1", "--text", "hi"],
    ["reply", "--to", "worker", "--text", "hi"],
    ["reply", "--to", "worker", "--id", "msg-1"],
  ]) {
    const err = new MemorySink();
    assert.equal(await runCli(argv, { client, out: new MemorySink(), err }), 1);
    assert.match(err.text(), /is required for reply/);
  }
  assert.equal(client.registrations.length, 0);
  assert.equal(client.sends.length, 0);
});

test("regression: send still registers as the default name, with no fixed session id", async () => {
  const client = new FakeClient();
  assert.equal(await runCli(["send", "--to", "worker", "--text", "hi"], { client, out: new MemorySink(), err: new MemorySink() }), 0);
  assert.equal(client.registrations[0]?.name, "pi-intercom-cli");
  assert.equal(client.sessionIds[0], undefined, "only the operator commands pin a session id");
});

test("regression: send --name human is still the operator flavour of send", async () => {
  const client = new FakeClient();
  assert.equal(await runCli(["send", "--to", "worker", "--text", "hi", "--name", "human"], { client, out: new MemorySink(), err: new MemorySink() }), 0);
  assert.equal(client.registrations[0]?.name, "human");
  assert.equal(client.sessionIds[0], undefined, "send keeps its ephemeral id, as it does today");
});

test("regression: list does not pin a session id either", async () => {
  const client = new FakeClient({ sessions: [sessionFixture()] });
  assert.equal(await runCli(["list"], { client, out: new MemorySink(), err: new MemorySink() }), 0);
  assert.equal(client.sessionIds[0], undefined);
});

test("--name is accepted on every room op and defaults to human", () => {
  const join = parseCliArgs(["room", "join", "design", "--name", "companion", "--json"]);
  assert.equal(join.command, "room");
  assert.equal(join.roomOp, "join");
  assert.equal(join.room, "design");
  assert.equal(join.name, "companion");
  assert.equal(join.json, true);
  const post = parseCliArgs(["room", "post", "design", "--text", "hola", "--name", "companion"]);
  assert.equal(post.name, "companion");
  const read = parseCliArgs(["room", "read", "design", "--name", "companion"]);
  assert.equal(read.name, "companion");
  const acl = parseCliArgs(["room", "grant", "design", "--participant", "bob", "--level", "comment", "--name", "companion"]);
  assert.equal(acl.name, "companion");
  assert.match(CLI_USAGE, /room <op> \.\.\. \[--name <operator>\]/);
});

test("room post accepts --via-device/--via-label and rejects them on other room ops", () => {
  const post = parseCliArgs(["room", "post", "design", "--text", "hola", "--via-device", "movil-ricardo", "--via-label", "Ricardo"]);
  assert.equal(post.viaDevice, "movil-ricardo");
  assert.equal(post.viaLabel, "Ricardo");
  assert.throws(
    () => parseCliArgs(["room", "read", "design", "--via-device", "movil-ricardo"]),
    /--via-device\/--via-label are only valid for room post\/propose\/decide/,
  );
  assert.throws(() => parseCliArgs(["room", "join", "design", "--via-label", "x"]), /only valid for room post/);
});

test("room acl --json adds resolved per entry and grant adds an additive warning, keeping participant/level", async () => {
  const alice = "01a20385-923a-757b-b490-a3fd686371df";
  const gone = "6b2b0f7c-2d40-4e14-9a77-1e4e0e3a9b11";
  const out = new MemorySink();
  const err = new MemorySink();
  const acl = [
    { participant: alice, level: "admin" },
    { participant: gone, level: "read" },
    { participant: "worker@fed:6f6285b6", level: "comment" },
  ];
  const client = {
    sessionId: "companion",
    async connect() {},
    async disconnect() {},
    async listSessions() {
      return [{ id: alice, name: "alice", cwd: "/tmp", model: "m", pid: 1, startedAt: 1, lastActivity: 1 }];
    },
    async roomAcl(_room: string, action: string, options: { participant?: string; level?: string } = {}) {
      if (action === "grant" && options.participant === "typo-name") {
        return { kind: "acl", acl: [...acl, { participant: "typo-name", level: options.level }] };
      }
      return { kind: "acl", acl };
    },
  } as any;
  const code = await runCli(["room", "acl", "design", "--name", "companion", "--json"], { client, out, err });
  assert.equal(code, 0);
  const payload = JSON.parse(out.text());
  assert.equal(payload.ok, true);
  assert.equal(payload.room, "design");
  assert.deepEqual(payload.acl[0], {
    participant: alice,
    level: "admin",
    resolved: { status: "connected", sessionId: alice, name: "alice" },
  });
  assert.deepEqual(payload.acl[1].resolved, { status: "offline" });
  assert.deepEqual(payload.acl[2].resolved, { status: "federated" });
  assert.equal(payload.warning, undefined);

  const grantOut = new MemorySink();
  const grantCode = await runCli(["room", "grant", "design", "--participant", "typo-name", "--level", "read", "--name", "companion", "--json"], { client, out: grantOut, err: new MemorySink() });
  assert.equal(grantCode, 0, "the warning is not an error and the grant still succeeds");
  const grantPayload = JSON.parse(grantOut.text());
  assert.equal(grantPayload.ok, true);
  assert.match(grantPayload.warning, /does not match any currently connected session/);
  assert.equal(grantPayload.acl.some((item: any) => item.participant === "typo-name" && item.resolved.status === "unknown"), true);
});

test("ensure-broker and --ensure-broker ensure the broker without opening a session and report JSON errors", async () => {
  let connects = 0;
  const baseClient = {
    sessionId: "x",
    async connect() { connects += 1; },
    async listSessions() { return []; },
    async disconnect() {},
  } as any;

  const out = new MemorySink();
  let calls = 0;
  const okCode = await runCli(["ensure-broker", "--json"], {
    client: baseClient,
    out,
    err: new MemorySink(),
    ensureBroker: async () => { calls += 1; },
  });
  assert.equal(okCode, 0);
  assert.equal(calls, 1);
  assert.equal(connects, 0, "ensure-broker does not register a session");
  assert.deepEqual(JSON.parse(out.text()), { ok: true });

  const timeoutOut = new MemorySink();
  const timeoutCode = await runCli(["ensure-broker", "--json"], {
    client: baseClient,
    out: timeoutOut,
    err: new MemorySink(),
    ensureBroker: async () => { throw new Error("Broker failed to start within timeout"); },
  });
  assert.equal(timeoutCode, 1);
  const timeoutPayload = JSON.parse(timeoutOut.text());
  assert.equal(timeoutPayload.ok, false);
  assert.equal(timeoutPayload.code, "E_TIMEOUT");
  assert.match(timeoutPayload.error, /within timeout/);

  const spawnOut = new MemorySink();
  const spawnCode = await runCli(["ensure-broker", "--json"], {
    client: baseClient,
    out: spawnOut,
    err: new MemorySink(),
    ensureBroker: async () => { throw new Error("Failed to spawn intercom broker: ENOENT"); },
  });
  assert.equal(spawnCode, 1);
  const spawnPayload = JSON.parse(spawnOut.text());
  assert.equal(spawnPayload.ok, false);
  assert.equal(spawnPayload.code, "E_CONNECTION");
  assert.equal(connects, 0);

  const order: string[] = [];
  let ensureCalls = 0;
  const roomClient = {
    sessionId: "x",
    async connect() { order.push("connect"); },
    async listSessions() { return []; },
    async disconnect() {},
    async roomAcl() { return { kind: "acl", acl: [] }; },
  } as any;
  const roomCode = await runCli(["room", "acl", "design", "--json", "--ensure-broker"], {
    client: roomClient,
    out: new MemorySink(),
    err: new MemorySink(),
    ensureBroker: async () => { ensureCalls += 1; order.push("ensure"); },
  });
  assert.equal(roomCode, 0);
  assert.equal(ensureCalls, 1);
  assert.deepEqual(order, ["ensure", "connect"]);

  const parsed = parseCliArgs(["ensure-broker", "--json", "--timeout-ms", "9000"]);
  assert.equal(parsed.command, "ensure-broker");
  assert.equal(parsed.json, true);
  assert.equal(parsed.timeoutMs, 9000);
  assert.throws(() => parseCliArgs(["ensure-broker", "--ensure-broker"]), /ensure-broker accepts only/);
  assert.equal(parseCliArgs(["room", "acl", "design", "--ensure-broker"]).ensureBroker, true);
});

test("room links --outgoing prints outgoing links and rejects --outgoing with --host or other ops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-cli-links-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    const client = {
      sessionId: "x",
      async connect() {},
      async disconnect() {},
      async listSessions() { return []; },
      async roomLinks(_room: string, action: string) {
        assert.equal(action, "outgoing");
        return { kind: "outgoing-links", links: [{ room: "dest", level: "decide" }, { room: "other", level: "comment", filter: { kinds: ["message"] } }] };
      },
    } as any;
    const out = new MemorySink();
    const code = await runCli(["room", "links", "src", "--outgoing", "--json"], { client, out, err: new MemorySink() });
    assert.equal(code, 0, out.text());
    assert.deepEqual(JSON.parse(out.text()), {
      ok: true,
      room: "src",
      links: [{ room: "dest", level: "decide" }, { room: "other", level: "comment", filter: { kinds: ["message"] } }],
    });

    const textOut = new MemorySink();
    const textCode = await runCli(["room", "links", "src", "--outgoing"], { client, out: textOut, err: new MemorySink() });
    assert.equal(textCode, 0);
    assert.match(textOut.text(), /#src -> #dest decide/);
    assert.match(textOut.text(), /#src -> #other comment \{"kinds":\["message"\]\}/);

    const hostOut = new MemorySink();
    const hostCode = await runCli(["room", "links", "src", "--outgoing", "--host", "gw@fed:abcd1234", "--json"], { client, out: hostOut, err: new MemorySink() });
    assert.equal(hostCode, 1);
    assert.equal(JSON.parse(hostOut.text()).code, "E_USAGE");
    assert.match(JSON.parse(hostOut.text()).error, /outgoing links are local only/);

    assert.throws(() => parseCliArgs(["room", "acl", "src", "--outgoing"]), /--outgoing is only valid for room links/);
    assert.throws(() => parseCliArgs(["list", "--outgoing"]), /only valid for room operations/);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("room post --attachments-file reads and validates the JSON array before sending", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-cli-attach-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    const good = join(dir, "good.json");
    writeFileSync(good, JSON.stringify([{ type: "file", name: "notes.md", content: "hola" }]));
    const invalid = join(dir, "invalid.json");
    writeFileSync(invalid, JSON.stringify([{ type: "image", name: "x", content: "" }]));
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{not json");

    let posted: { room: string; entry: any } | null = null;
    const client = {
      sessionId: "x",
      async connect() {},
      async disconnect() {},
      async listSessions() { return []; },
      async roomPost(room: string, entry: any) {
        posted = { room, entry };
        return { kind: "ack", ok: true, seq: 1, entry: { id: entry.entryId, seq: 1, kind: entry.kind, text: entry.text, room, from: { id: "x" }, ts: 1, attachments: entry.attachments } };
      },
    } as any;
    const out = new MemorySink();
    const code = await runCli(["room", "post", "design", "--text", "mira", "--attachments-file", good, "--json"], { client, out, err: new MemorySink() });
    assert.equal(code, 0, out.text());
    assert.deepEqual(posted?.entry.attachments, [{ type: "file", name: "notes.md", content: "hola" }]);
    assert.deepEqual(JSON.parse(out.text()).entry.attachments, [{ type: "file", name: "notes.md", content: "hola" }]);

    for (const path of [invalid, broken, join(dir, "missing.json")]) {
      posted = null;
      const errOut = new MemorySink();
      const errCode = await runCli(["room", "post", "design", "--text", "x", "--attachments-file", path, "--json"], { client, out: errOut, err: new MemorySink() });
      assert.equal(errCode, 1);
      assert.equal(JSON.parse(errOut.text()).code, "E_ROOM_INVALID");
      assert.equal(posted, null, "nothing is sent when attachments are invalid");
    }

    const hostOut = new MemorySink();
    const hostCode = await runCli(["room", "post", "design", "--text", "x", "--attachments-file", good, "--host", "gw@fed:abcd1234", "--json"], { client, out: hostOut, err: new MemorySink() });
    assert.equal(hostCode, 1);
    assert.equal(JSON.parse(hostOut.text()).code, "E_USAGE");
    assert.match(JSON.parse(hostOut.text()).error, /attachments are not supported in federated rooms yet/);

    assert.throws(() => parseCliArgs(["room", "acl", "design", "--attachments-file", good]), /--attachments-file is only valid for room post\/propose\/decide/);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
