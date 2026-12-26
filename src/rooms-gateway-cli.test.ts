/**
 * F5 gateway helper: `room gateway-apply` executes one federated room request envelope
 * against the local broker on behalf of the daemon-verified remote member.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const agentDir = mkdtempSync(join(tmpdir(), "pi-intercom-gwapply-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.HOME = agentDir;
process.env.USERPROFILE = agentDir;
delete process.env.GENTLE_INTERCOM_SCOPE_ID;
delete process.env.GENTLE_INTERCOM_OPERATOR_NAME;

const repoDir = process.cwd();
const { IntercomClient } = await import("./broker/client.ts");
const { getTsxLoaderPath } = await import("./broker/spawn.ts");
const { runCli } = await import("./cli.ts");
const { buildRoomEnvelope, parseRoomEnvelope } = await import("./rooms-federation.ts");
const tsxImportArgs = ["--import", pathToFileURL(getTsxLoaderPath()).href];

class MemorySink {
  chunks: string[] = [];
  write(chunk: string): void {
    this.chunks.push(chunk);
  }
  text(): string {
    return this.chunks.join("");
  }
}

async function startBroker(): Promise<ChildProcess> {
  const broker = spawn(process.execPath, [...tsxImportArgs, join(repoDir, "src", "broker", "broker.ts")], {
    cwd: repoDir,
    env: { ...process.env, HOME: agentDir, USERPROFILE: agentDir, PI_CODING_AGENT_DIR: agentDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("broker did not start in time")), 10000);
    let out = "";
    let errOut = "";
    broker.stderr?.on("data", (chunk: Buffer) => { errOut += chunk.toString(); });
    broker.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes("Intercom broker started")) {
        clearTimeout(timer);
        resolve();
      }
    });
    broker.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`broker exited early with code ${code}: ${errOut}`));
    });
  });
  return broker;
}

async function stopBroker(broker: ChildProcess): Promise<void> {
  if (broker.exitCode === null && broker.signalCode === null) {
    broker.kill("SIGTERM");
    await once(broker, "exit").catch(() => undefined);
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
}

async function cli(argv: string[], stdin?: string): Promise<{ code: number; out: MemorySink; err: MemorySink }> {
  const out = new MemorySink();
  const err = new MemorySink();
  const code = await runCli(argv, {
    client: new IntercomClient({ roomEntries: false }),
    out,
    err,
    readStdin: async () => stdin ?? "",
  });
  return { code, out, err };
}

async function apply(envelope: string | Record<string, unknown>, participant = "member@fed:abcd1234"): Promise<{ code: number; payload: any }> {
  const text = typeof envelope === "string" ? envelope : JSON.stringify({ gentleIntercomRoom: 1, ...envelope });
  const result = await cli(["room", "gateway-apply", "--name", "companion", "--remote-participant", participant, "--json"], text);
  return { code: result.code, payload: JSON.parse(result.out.text()) };
}

test("gateway-apply executes room ops on behalf of the verified remote member", async () => {
  const broker = await startBroker();
  try {
    assert.equal((await cli(["room", "join", "fedgw", "--name", "companion", "--json"])).code, 0);
    assert.equal((await cli(["room", "grant", "fedgw", "--participant", "member@fed:abcd1234", "--level", "admin", "--name", "companion", "--json"])).code, 0);
    assert.equal((await cli(["room", "grant", "fedgw", "--participant", "other@fed:beef1234", "--level", "comment", "--name", "companion", "--json"])).code, 0);

    const posted = await apply({
      kind: "request",
      room: "fedgw",
      requestId: "req-post",
      op: "post",
      entry: { entryId: "e1", kind: "message", text: "hola desde remoto", via: { device: "hp" } },
    });
    assert.equal(posted.code, 0, JSON.stringify(posted.payload));
    assert.equal(posted.payload.ok, true);
    assert.equal(posted.payload.result.gentleIntercomRoom, 1, "result carries the version marker");
    assert.equal(posted.payload.result.kind, "result");
    assert.equal(posted.payload.result.requestId, "req-post");
    assert.equal(posted.payload.result.ok, true);
    assert.equal(posted.payload.result.seq, 1);
    assert.equal(posted.payload.result.entryResult.from.id, "member@fed:abcd1234");
    assert.deepEqual(posted.payload.result.entryResult.via, { device: "hp" });
    // The other federated participant gets a ready replicate envelope; the author does not.
    assert.equal(posted.payload.replicates.length, 1);
    assert.equal(posted.payload.replicates[0].participant, "other@fed:beef1234");
    assert.deepEqual(posted.payload.replicates[0].envelope, {
      gentleIntercomRoom: 1,
      kind: "replicate",
      room: "fedgw",
      entryResult: posted.payload.result.entryResult,
    });
    assert.ok(parseRoomEnvelope(JSON.stringify(posted.payload.result)), "result parses as a room envelope");
    assert.ok(parseRoomEnvelope(JSON.stringify(posted.payload.replicates[0].envelope)), "replicate parses as a room envelope");

    const read = await apply({ kind: "request", room: "fedgw", requestId: "req-read", op: "read" });
    assert.equal(read.payload.result.gentleIntercomRoom, 1);
    assert.equal(read.payload.result.ok, true);
    assert.equal(read.payload.result.entries.length, 1);
    assert.equal(read.payload.result.entries[0].text, "hola desde remoto");

    const acl = await apply({ kind: "request", room: "fedgw", requestId: "req-acl", op: "acl" });
    assert.equal(acl.payload.result.ok, true);
    const member = acl.payload.result.acl.find((item: any) => item.participant === "member@fed:abcd1234");
    assert.deepEqual(member.resolved, { status: "federated" });

    const granted = await apply({
      kind: "request",
      room: "fedgw",
      requestId: "req-grant",
      op: "grant",
      participant: "typo-name",
      level: "read",
    });
    assert.equal(granted.payload.result.ok, true);
    assert.match(String(granted.payload.result.warning), /does not match any currently connected session/);

    const linked = await apply({ kind: "request", room: "fedgw", requestId: "req-link", op: "links" });
    assert.deepEqual(linked.payload.result.links, []);

    // Attachments are refused in federated envelopes.
    const withAttachments = await apply({
      kind: "request",
      room: "fedgw",
      requestId: "req-att",
      op: "post",
      entry: { entryId: "e2", kind: "message", text: "x", attachments: [{ type: "file", name: "a", content: "x" }] },
    });
    assert.equal(withAttachments.code, 0);
    assert.equal(withAttachments.payload.result.ok, false);
    assert.equal(withAttachments.payload.result.code, "E_ROOM_INVALID");

    // A remote member without the required level is refused in the result, not the helper.
    assert.equal((await cli(["room", "grant", "fedgw", "--participant", "reader@fed:0000aaaa", "--level", "read", "--name", "companion", "--json"])).code, 0);
    const refused = await apply({
      kind: "request",
      room: "fedgw",
      requestId: "req-denied",
      op: "post",
      entry: { entryId: "e3", kind: "message", text: "no" },
    }, "reader@fed:0000aaaa");
    assert.equal(refused.code, 0);
    assert.equal(refused.payload.result.ok, false);
    assert.equal(refused.payload.result.code, "E_ROOM_FORBIDDEN");

    // A room where the gateway operator is not admin: the broker refuses the join/read.
    assert.equal((await cli(["room", "join", "otherroom", "--name", "someone-else", "--json"])).code, 0);
    const notAdmin = await apply({ kind: "request", room: "otherroom", requestId: "req-na", op: "read" });
    assert.equal(notAdmin.code, 0);
    assert.equal(notAdmin.payload.result.ok, false);
    assert.equal(notAdmin.payload.result.code, "E_ROOM_FORBIDDEN");
  } finally {
    await stopBroker(broker);
  }
});

test("gateway-apply classifies input and validates flags", async () => {
  const broker = await startBroker();
  try {
    assert.equal((await cli(["room", "join", "fedgw", "--name", "companion", "--json"])).code, 0);
    assert.equal((await cli(["room", "grant", "fedgw", "--participant", "member@fed:abcd1234", "--level", "admin", "--name", "companion", "--json"])).code, 0);

    const notEnvelope = await apply("hola, esto es un mensaje normal");
    assert.equal(notEnvelope.code, 1);
    assert.deepEqual(notEnvelope.payload, { ok: false, code: "E_NOT_ROOM_ENVELOPE", error: "not a room envelope" });

    const malformed = await apply("{\"gentleIntercomRoom\":1,\"kind\":\"request\",\"room\":\"fedgw\",\"op\":\"nope\"}");
    assert.equal(malformed.code, 1);
    assert.equal(malformed.payload.code, "E_ROOM_INVALID");

    const notRequest = await apply(buildRoomEnvelope({ kind: "result", room: "fedgw", requestId: "x", ok: true }));
    assert.equal(notRequest.code, 1);
    assert.equal(notRequest.payload.code, "E_ROOM_INVALID");

    // --envelope-file works like stdin.
    const file = join(agentDir, "envelope.json");
    writeFileSync(file, JSON.stringify({ gentleIntercomRoom: 1, kind: "request", room: "fedgw", requestId: "req-file", op: "list" }));
    const fromFile = await cli([
      "room", "gateway-apply", "--name", "companion", "--remote-participant", "member@fed:abcd1234", "--envelope-file", file,
    ]);
    assert.equal(fromFile.code, 0);
    const payload = JSON.parse(fromFile.out.text());
    assert.equal(payload.ok, true);
    assert.equal(payload.result.ok, true);
    assert.deepEqual(payload.result.rooms, [{ room: "fedgw", level: "admin" }]);

    // --from-session + --fingerprint are equivalent to --remote-participant.
    const split = await cli([
      "room", "gateway-apply", "--name", "companion", "--from-session", "member", "--fingerprint", "ABCD1234",
    ], JSON.stringify({ gentleIntercomRoom: 1, kind: "request", room: "fedgw", requestId: "req-split", op: "join" }));
    assert.equal(split.code, 0);
    assert.equal(JSON.parse(split.out.text()).result.ok, true);

    // Usage errors are JSON too (no --json needed).
    const missing = await cli(["room", "gateway-apply", "--name", "companion"], "");
    assert.equal(missing.code, 1);
    assert.equal(JSON.parse(missing.out.text()).code, "E_USAGE");
    const badParticipant = await cli(["room", "gateway-apply", "--remote-participant", "nope"], "");
    assert.equal(badParticipant.code, 1);
    assert.equal(JSON.parse(badParticipant.out.text()).code, "E_USAGE");
    const both = await cli([
      "room", "gateway-apply", "--remote-participant", "member@fed:abcd1234", "--from-session", "member",
    ], "");
    assert.equal(both.code, 1);
    assert.equal(JSON.parse(both.out.text()).code, "E_USAGE");
    assert.equal((await cli(["room", "gateway-apply", "--name", "companion", "--remote-participant", "member@fed:abcd1234"], "")).code, 1);
  } finally {
    await stopBroker(broker);
  }
});
