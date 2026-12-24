import test from "node:test";
import assert from "node:assert/strict";
import { appendOutbox } from "./rooms-federation.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCliArgs, runCli } from "./cli.ts";
import { buildRoomEnvelope, listOutbox, loadRemoteRooms, parseRoomEnvelope, type RoomEnvelope } from "./rooms-federation.ts";
import type { FederatedSendResult, FederatedTarget } from "./federated-transport.ts";
import type { FederatedInboxMessage } from "./rooms-federated-cli.ts";

class MemorySink {
  chunks: string[] = [];
  write(chunk: string): void {
    this.chunks.push(chunk);
  }
  text(): string {
    return this.chunks.join("");
  }
}

const HOST = "gw-session@fed:abcd1234";
const ORIGIN = "companion";

function fakeClient() {
  const sent: Array<{ to: string; options: { text: string; noWake?: boolean } }> = [];
  const client = {
    sessionId: "operator",
    async connect() {},
    async disconnect() {},
    async listSessions() {
      return [];
    },
    async send(to: string, options: { text: string; noWake?: boolean }) {
      sent.push({ to, options });
      return { id: "m1", delivered: true };
    },
  } as any;
  return { client, sent };
}

function resultMessage(envelope: Partial<RoomEnvelope>, overrides: Partial<FederatedInboxMessage> = {}): FederatedInboxMessage {
  return {
    text: buildRoomEnvelope({ kind: "result", room: "design", ...envelope }),
    peer: "abcd1234ffff",
    fromSession: "gw-session",
    ...overrides,
  };
}

function withAgentDir<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  return fn().finally(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
}

const entry = {
  id: "e1",
  seq: 7,
  kind: "message" as const,
  text: "from host",
  from: { id: "companion@fed:abcd1234", cwd: "", model: "", pid: 0, startedAt: 1, lastActivity: 1 },
  timestamp: 1,
};

test("room list --host sends a federated list envelope and prints the gateway's rooms", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-fedcli-"));
  try {
    await withAgentDir(dir, async () => {
      const { client } = fakeClient();
      let target: FederatedTarget | null = null;
      let sentText = "";
      let sentOptions: { fromSession?: string } | undefined;
      let inboxSession = "";
      const out = new MemorySink();
      const code = await runCli(["room", "list", "--host", HOST, "--as", ORIGIN, "--json"], {
        client,
        out,
        err: new MemorySink(),
        federatedSend: async (to, text, options) => {
          target = to;
          sentText = text;
          sentOptions = options;
          return { delivered: true, peer: "abcd1234ffff", level: "write" };
        },
        federatedInbox: async (session) => {
          inboxSession = session;
          const request = parseRoomEnvelope(sentText);
          return [resultMessage({ room: "", requestId: request?.requestId, ok: true, rooms: [{ room: "design", level: "comment" }] })];
        },
      });
      assert.equal(code, 0, out.text());
      assert.deepEqual(target, { sessionId: "gw-session", peerPrefix: "abcd1234" });
      assert.equal(sentOptions?.fromSession, ORIGIN);
      assert.equal(inboxSession, ORIGIN);
      const request = parseRoomEnvelope(sentText);
      assert.equal(request?.op, "list");
      assert.equal(request?.room, "");
      assert.deepEqual(JSON.parse(out.text()), {
        ok: true,
        host: HOST,
        federated: true,
        rooms: [{ room: "design", host: HOST, level: "comment", federated: true }],
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("room read --host caches the mirror and falls back to it when the gateway is offline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-fedcli-"));
  try {
    await withAgentDir(dir, async () => {
      const { client } = fakeClient();
      const args = ["room", "read", "design", "--host", HOST, "--as", ORIGIN, "--json"];
      let requestId = "";
      const out = new MemorySink();
      const code = await runCli(args, {
        client,
        out,
        err: new MemorySink(),
        federatedSend: async (_to, text): Promise<FederatedSendResult> => {
          requestId = parseRoomEnvelope(text)?.requestId ?? "";
          return { delivered: true, peer: "abcd1234ffff", level: "write" };
        },
        federatedInbox: async () => [resultMessage({ room: "design", requestId, ok: true, entries: [entry], nextSeq: 7 })],
      });
      assert.equal(code, 0, out.text());
      const payload = JSON.parse(out.text());
      assert.equal(payload.ok, true);
      assert.equal(payload.host, HOST);
      assert.equal(payload.federated, true);
      assert.deepEqual(payload.entries, [entry]);

      const mirror = loadRemoteRooms(join(dir, "gentle-intercom"));
      assert.equal(mirror.design?.entries[0]?.id, "e1");

      const cachedOut = new MemorySink();
      const cachedCode = await runCli(args, {
        client,
        out: cachedOut,
        err: new MemorySink(),
        federatedSend: async () => ({ delivered: false, refusal: { kind: "unreachable", because: "peer down" } }),
        federatedInbox: async () => [],
      });
      assert.equal(cachedCode, 0);
      const cached = JSON.parse(cachedOut.text());
      assert.equal(cached.ok, true);
      assert.equal(cached.cached, true);
      assert.equal(cached.entries.length, 1);
      assert.equal(cached.nextSeq, 7);

      const missingOut = new MemorySink();
      const missingCode = await runCli(["room", "read", "other", "--host", HOST, "--as", ORIGIN, "--json"], {
        client,
        out: missingOut,
        err: new MemorySink(),
        federatedSend: async () => ({ delivered: false, refusal: { kind: "unreachable", because: "peer down" } }),
        federatedInbox: async () => [],
      });
      assert.equal(missingCode, 1);
      assert.equal(JSON.parse(missingOut.text()).code, "room_host_offline");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("federated results from another sender are ignored and end in E_ROOM_TIMEOUT", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-fedcli-"));
  try {
    await withAgentDir(dir, async () => {
      const { client } = fakeClient();
      let requestId = "";
      const out = new MemorySink();
      const code = await runCli(["room", "list", "--host", HOST, "--as", ORIGIN, "--wait-ms", "30", "--json"], {
        client,
        out,
        err: new MemorySink(),
        federatedSend: async (_to, text) => {
          requestId = parseRoomEnvelope(text)?.requestId ?? "";
          return { delivered: true, peer: "abcd1234ffff", level: "write" };
        },
        federatedInbox: async () => [
          resultMessage({ room: "", requestId, ok: true, rooms: [] }, { peer: "beef9999ffff" }),
          resultMessage({ room: "", requestId, ok: true, rooms: [] }, { fromSession: "other-gw" }),
        ],
      });
      assert.equal(code, 1);
      const payload = JSON.parse(out.text());
      assert.equal(payload.code, "E_ROOM_TIMEOUT");
      assert.equal(payload.delivered, true);
      assert.equal(payload.confirmed, false);
      assert.equal(payload.requestId, requestId);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("post --host queues on an offline host and succeeds with the gateway entry when delivered", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-fedcli-"));
  try {
    await withAgentDir(dir, async () => {
      const { client, sent } = fakeClient();
      const out = new MemorySink();
      const code = await runCli(["room", "post", "design", "--host", HOST, "--as", ORIGIN, "--text", "hello", "--via-device", "hp", "--json"], {
        client,
        out,
        err: new MemorySink(),
        federatedSend: async () => ({ delivered: false, refusal: { kind: "unreachable", because: "peer down" } }),
        federatedInbox: async () => [],
      });
      assert.equal(code, 1);
      const payload = JSON.parse(out.text());
      assert.equal(payload.code, "room_host_offline");
      assert.equal(payload.queued, true);
      assert.equal(payload.room, "design");
      assert.equal(payload.host, HOST);
      assert.ok(payload.requestId);
      assert.equal(sent[0]?.options.noWake, true);
      const queued = listOutbox(join(dir, "gentle-intercom"));
      assert.equal(queued.length, 1);
      assert.equal(queued[0]?.origin, ORIGIN);
      assert.deepEqual(queued[0]?.envelope.entry?.via, { device: "hp" });

      let sentEnvelope: RoomEnvelope | null = null;
      const okOut = new MemorySink();
      const okCode = await runCli(["room", "post", "design", "--host", HOST, "--as", ORIGIN, "--text", "hello", "--json"], {
        client,
        out: okOut,
        err: new MemorySink(),
        federatedSend: async (_to, text) => {
          sentEnvelope = parseRoomEnvelope(text);
          return { delivered: true, peer: "abcd1234ffff", level: "write" };
        },
        federatedInbox: async () => [resultMessage({
          room: "design",
          requestId: sentEnvelope?.requestId,
          ok: true,
          seq: 2,
          entryResult: { ...entry, id: sentEnvelope?.entry?.entryId ?? "e2", seq: 2, text: "hello" },
        })],
      });
      assert.equal(okCode, 0, okOut.text());
      const okPayload = JSON.parse(okOut.text());
      assert.equal(okPayload.ok, true);
      assert.equal(okPayload.federated, true);
      assert.equal(okPayload.seq, 2);
      assert.equal(okPayload.entryId, okPayload.entry.id);
      assert.equal(okPayload.entry.from.id, "companion@fed:abcd1234");
      assert.equal(loadRemoteRooms(join(dir, "gentle-intercom")).design?.entries.length, 1);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("federated acl/grant/revoke and links carry resolved entries, warnings and gateway refusals", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-fedcli-"));
  try {
    await withAgentDir(dir, async () => {
      const { client } = fakeClient();
      const acl = [
        { participant: "companion@fed:abcd1234", level: "admin", resolved: { status: "federated" as const } },
        { participant: "typo", level: "read", resolved: { status: "unknown" as const } },
      ];
      let requestId = "";
      const grantOut = new MemorySink();
      const grantCode = await runCli(["room", "grant", "design", "--participant", "typo", "--level", "read", "--host", HOST, "--as", ORIGIN, "--json"], {
        client,
        out: grantOut,
        err: new MemorySink(),
        federatedSend: async (_to, text) => {
          requestId = parseRoomEnvelope(text)?.requestId ?? "";
          return { delivered: true, peer: "abcd1234ffff", level: "write" };
        },
        federatedInbox: async () => [resultMessage({
          room: "design",
          requestId,
          ok: true,
          acl,
          warning: "participant \"typo\" does not match any currently connected session",
        })],
      });
      assert.equal(grantCode, 0, grantOut.text());
      const granted = JSON.parse(grantOut.text());
      assert.equal(granted.host, HOST);
      assert.equal(granted.federated, true);
      assert.equal(granted.acl.length, 2);
      assert.match(granted.warning, /typo/);

      const linksOut = new MemorySink();
      let linksRequestId = "";
      const linksCode = await runCli(["room", "links", "design", "--host", HOST, "--as", ORIGIN, "--json"], {
        client,
        out: linksOut,
        err: new MemorySink(),
        federatedSend: async (_to, text) => {
          linksRequestId = parseRoomEnvelope(text)?.requestId ?? "";
          return { delivered: true, peer: "abcd1234ffff", level: "write" };
        },
        federatedInbox: async () => [resultMessage({
          room: "design",
          requestId: linksRequestId,
          ok: true,
          links: [{ from: "ops", level: "read" }],
        })],
      });
      assert.equal(linksCode, 0, linksOut.text());
      assert.deepEqual(JSON.parse(linksOut.text()).links, [{ from: "ops", level: "read" }]);

      const deniedOut = new MemorySink();
      let deniedRequestId = "";
      const deniedCode = await runCli(["room", "acl", "design", "--host", HOST, "--as", ORIGIN, "--json"], {
        client,
        out: deniedOut,
        err: new MemorySink(),
        federatedSend: async (_to, text) => {
          deniedRequestId = parseRoomEnvelope(text)?.requestId ?? "";
          return { delivered: true, peer: "abcd1234ffff", level: "write" };
        },
        federatedInbox: async () => [resultMessage({ room: "design", requestId: deniedRequestId, ok: false, code: "E_ROOM_FORBIDDEN", reason: "needs admin" })],
      });
      assert.equal(deniedCode, 1);
      assert.equal(JSON.parse(deniedOut.text()).code, "E_ROOM_FORBIDDEN");

      const inboxOut = new MemorySink();
      const inboxCode = await runCli(["room", "links", "design", "--host", HOST, "--as", ORIGIN, "--json"], {
        client,
        out: inboxOut,
        err: new MemorySink(),
        federatedSend: async () => ({ delivered: true, peer: "abcd1234ffff", level: "write" }),
        federatedInbox: async () => {
          throw new Error("companion inbox answered 409");
        },
      });
      assert.equal(inboxCode, 1);
      assert.equal(JSON.parse(inboxOut.text()).code, "E_CONNECTION");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--host/--as/--wait-ms are validated and leave --host is a local no-op", async () => {
  assert.throws(() => (parseCliArgs(["room", "acl", "design", "--host", "bad"])), /expected <gatewaySessionId>@fed:<fingerprint>|invalid --host/);
  assert.throws(() => parseCliArgs(["room", "read", "design", "--host", HOST, "--as", "bad id"]), /invalid --as/);
  assert.throws(() => parseCliArgs(["room", "outbox", "--host", HOST]), /--host is not valid/);
  assert.throws(() => parseCliArgs(["list", "--host", HOST]), /only valid for room/);
  assert.throws(() => parseCliArgs(["room", "read", "design", "--host", HOST, "--wait-ms", "60001"]), /between 1 and 60000/);
  const leave = parseCliArgs(["room", "leave", "design", "--host", HOST]);
  assert.equal(leave.roomOp, "leave");
  assert.equal(leave.host, HOST);

  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-fedcli-"));
  try {
    await withAgentDir(dir, async () => {
      const { client } = fakeClient();
      const out = new MemorySink();
      const code = await runCli(["room", "leave", "design", "--host", HOST, "--as", ORIGIN, "--json"], {
        client,
        out,
        err: new MemorySink(),
        federatedSend: async () => {
          throw new Error("leave must not send");
        },
        federatedInbox: async () => [],
      });
      assert.equal(code, 0);
      assert.deepEqual(JSON.parse(out.text()), { ok: true, room: "design", host: HOST, federated: true });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("room flush confirms queued entries through the gateway and keeps only unconfirmed ones", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-fedcli-"));
  try {
    await withAgentDir(dir, async () => {
      const intercomDir = join(dir, "gentle-intercom");
      const mk = (requestId: string, room: string) => ({
        kind: "request" as const,
        room,
        requestId,
        op: "post" as const,
        entry: { entryId: `e-${requestId}`, kind: "message" as const, text: room },
      });
      appendOutbox(intercomDir, { room: "ok-room", host: HOST, envelope: mk("r-ok", "ok-room"), origin: ORIGIN });
      appendOutbox(intercomDir, { room: "no-room", host: HOST, envelope: mk("r-no", "no-room"), origin: ORIGIN });
      appendOutbox(intercomDir, { room: "slow-room", host: HOST, envelope: mk("r-slow", "slow-room"), origin: ORIGIN });
      const { client } = fakeClient();
      const out = new MemorySink();
      const code = await runCli(["room", "flush", "--wait-ms", "30", "--json"], {
        client,
        out,
        err: new MemorySink(),
        federatedSend: async () => ({ delivered: true, peer: "abcd1234ffff", level: "write" }),
        federatedInbox: async () => [
          resultMessage({ room: "ok-room", requestId: "r-ok", ok: true }),
          resultMessage({ room: "no-room", requestId: "r-no", ok: false, code: "E_ROOM_FORBIDDEN", reason: "no" }),
        ],
      });
      assert.equal(code, 1, "kept>0 exits 1 but JSON is valid");
      assert.deepEqual(JSON.parse(out.text()), { ok: true, sent: 1, kept: 1, refused: 1 });
      const remaining = listOutbox(intercomDir);
      assert.deepEqual(remaining.map((record) => record.envelope.requestId), ["r-slow"]);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
