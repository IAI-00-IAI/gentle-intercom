import test from "node:test";
import assert from "node:assert/strict";
import { handleFederatedRoomRequest, type FederatedRoomGatewayClient } from "./rooms-federation-gateway.ts";
import type { RoomReply } from "./broker/client.ts";
import type { RoomAclEntry, RoomEntry, RoomLink, RoomPostInput, SessionInfo } from "./types.ts";
import type { RoomEnvelope } from "./rooms-federation.ts";

const ALICE: SessionInfo = {
  id: "01a20385-923a-757b-b490-a3fd686371df",
  name: "alice",
  cwd: "/tmp",
  model: "m",
  pid: 1,
  startedAt: 1,
  lastActivity: 1,
};

interface FakeState {
  acl: Record<string, RoomAclEntry[]>;
  links: RoomLink[];
  posts: Array<{ room: string; entry: RoomPostInput & { onBehalfOf?: string } }>;
  linkCalls: Array<{ room: string; action: string; options: unknown }>;
  aclCalls: Array<{ room: string; action: string; options: unknown }>;
  sessions: SessionInfo[];
}

function fakeClient(state: FakeState): FederatedRoomGatewayClient {
  return {
    sessionId: "gw-session",
    async listSessions() {
      return state.sessions;
    },
    async roomJoin(room) {
      if (!state.acl[room]) return { kind: "ack", ok: false, code: "E_ROOM_FORBIDDEN", reason: "not granted" } as RoomReply;
      return { kind: "ack", ok: true } as RoomReply;
    },
    async roomRead(room) {
      const acl = state.acl[room];
      if (!acl) return { kind: "error", code: "E_ROOM_FORBIDDEN", reason: "not granted" } as RoomReply;
      const entries: RoomEntry[] = [
        {
          id: "e1",
          seq: 1,
          kind: "message",
          text: "hello",
          from: { id: "gw-session", name: "gw", cwd: "/tmp", model: "m", pid: 1, startedAt: 1, lastActivity: 1 },
          timestamp: 1,
        },
      ];
      return { kind: "entries", entries, nextSeq: 1 } as RoomReply;
    },
    async roomPost(room, entry) {
      state.posts.push({ room, entry: entry as RoomPostInput & { onBehalfOf?: string } });
      return { kind: "ack", ok: true, seq: 2, entry: { id: entry.entryId, seq: 2, kind: entry.kind, text: entry.text, from: { id: entry.onBehalfOf ?? "x", cwd: "", model: "", pid: 0, startedAt: 0, lastActivity: 0 } as never, timestamp: 1 } } as RoomReply;
    },
    async roomList() {
      return { kind: "list", rooms: Object.keys(state.acl).map((room) => ({ room, members: 1, lastSeq: 1 })) } as RoomReply;
    },
    async roomAcl(room, action, options) {
      state.aclCalls.push({ room, action, options });
      if (action !== "list") {
        const participant = String(options?.participant ?? "");
        const level = String(options?.level ?? "read") as RoomAclEntry["level"];
        const list = state.acl[room] ?? [];
        const next = action === "grant"
          ? [...list.filter((item) => item.participant.toLowerCase() !== participant.toLowerCase()), { participant, level }]
          : list.filter((item) => item.participant.toLowerCase() !== participant.toLowerCase());
        state.acl[room] = next;
        return { kind: "acl", acl: next } as RoomReply;
      }
      if (!state.acl[room]) return { kind: "error", code: "E_ROOM_FORBIDDEN", reason: "not admin" } as RoomReply;
      return { kind: "acl", acl: state.acl[room] } as RoomReply;
    },
    async roomLinks(room, action, options) {
      state.linkCalls.push({ room, action, options });
      if (action === "set") {
        const opt = options as { from?: string; level?: RoomLink["level"] };
        state.links = [...state.links.filter((link) => link.from !== opt.from), { from: opt.from ?? "x", level: opt.level ?? "read" }];
      } else if (action === "remove") {
        const opt = options as { from?: string };
        state.links = state.links.filter((link) => link.from !== opt.from);
      }
      return { kind: "links", links: state.links } as RoomReply;
    },
  };
}

async function run(env: RoomEnvelope, state: FakeState, origin: { replySessionId?: string; fingerprintPrefix: string } = { replySessionId: "companion", fingerprintPrefix: "6f6285b6" }) {
  const replies: RoomEnvelope[] = [];
  await handleFederatedRoomRequest(fakeClient(state), env, { origin }, async (payload) => {
    replies.push(payload);
  });
  return replies;
}

test("gateway list returns only rooms where the remote identity has read access and the gateway is admin", async () => {
  const state: FakeState = {
    acl: {
      design: [{ participant: "companion@fed:6f6285b6", level: "comment" }],
      secret: [{ participant: "alice", level: "admin" }],
    },
    links: [],
    posts: [],
    linkCalls: [],
    aclCalls: [],
    sessions: [ALICE],
  };
  const [reply] = await run({ kind: "request", room: "", requestId: "r1", op: "list" }, state);
  assert.equal(reply?.ok, true);
  assert.deepEqual(reply?.rooms, [{ room: "design", level: "comment" }]);
});

test("gateway read/post enforce the remote ACL level and posts speak on behalf of the signed identity", async () => {
  const state: FakeState = {
    acl: { design: [{ participant: "companion@fed:6f6285b6", level: "comment" }] },
    links: [],
    posts: [],
    linkCalls: [],
    aclCalls: [],
    sessions: [ALICE],
  };
  const [post] = await run({
    kind: "request",
    room: "design",
    requestId: "r2",
    op: "post",
    entry: { entryId: "e1", kind: "message", text: "hi", via: { device: "hp" } },
  }, state);
  assert.equal(post?.ok, true);
  assert.equal(state.posts[0]?.entry.onBehalfOf, "companion@fed:6f6285b6");
  assert.deepEqual(state.posts[0]?.entry.via, { device: "hp" });

  const [proposal] = await run({
    kind: "request",
    room: "design",
    requestId: "r3",
    op: "propose",
    entry: { entryId: "e2", kind: "proposal", text: "x" },
  }, state);
  assert.equal(proposal?.ok, false);
  assert.equal(proposal?.code, "E_ROOM_FORBIDDEN");

  const [read] = await run({ kind: "request", room: "design", requestId: "r4", op: "read" }, state);
  assert.equal(read?.ok, true);
  assert.equal(read?.entries?.[0]?.text, "hello");
});

test("gateway ACL ops need a federated admin; results carry resolved entries and grant warnings", async () => {
  const state: FakeState = {
    acl: { design: [{ participant: "companion@fed:6f6285b6", level: "admin" }, { participant: ALICE.id, level: "admin" }] },
    links: [],
    posts: [],
    linkCalls: [],
    aclCalls: [],
    sessions: [ALICE],
  };
  const nonAdmin = { ...state, acl: { design: [{ participant: "companion@fed:6f6285b6", level: "comment" }] } };
  const [denied] = await run({ kind: "request", room: "design", requestId: "r1", op: "grant", participant: "bob", level: "read" }, nonAdmin);
  assert.equal(denied?.ok, false);
  assert.equal(denied?.code, "E_ROOM_FORBIDDEN");

  const [acl] = await run({ kind: "request", room: "design", requestId: "r2", op: "acl" }, state);
  assert.equal(acl?.ok, true);
  const alice = acl?.acl?.find((item) => item.participant === ALICE.id);
  assert.deepEqual(alice?.resolved, { status: "connected", sessionId: ALICE.id, name: "alice" });

  const [granted] = await run({ kind: "request", room: "design", requestId: "r3", op: "grant", participant: "typo", level: "read" }, state);
  assert.equal(granted?.ok, true);
  assert.match(String(granted?.warning), /does not match any currently connected session/);
  assert.equal(granted?.acl?.some((item) => item.participant === "typo" && item.resolved.status === "unknown"), true);

  const [revoked] = await run({ kind: "request", room: "design", requestId: "r4", op: "revoke", participant: "typo" }, state);
  assert.equal(revoked?.ok, true);
  assert.equal(revoked?.warning, undefined);
});

test("gateway link ops need a federated admin and forward the link filter", async () => {
  const state: FakeState = {
    acl: { design: [{ participant: "companion@fed:6f6285b6", level: "admin" }] },
    links: [],
    posts: [],
    linkCalls: [],
    aclCalls: [],
    sessions: [],
  };
  const [linked] = await run({
    kind: "request",
    room: "design",
    requestId: "r1",
    op: "link",
    sourceRoom: "ops",
    level: "read",
    filter: { kinds: ["decision"] },
  }, state);
  assert.equal(linked?.ok, true);
  assert.deepEqual(state.linkCalls[0], { room: "design", action: "set", options: { from: "ops", level: "read", filter: { kinds: ["decision"] } } });
  assert.deepEqual(linked?.links, [{ from: "ops", level: "read" }]);

  const [unlinked] = await run({ kind: "request", room: "design", requestId: "r2", op: "unlink", sourceRoom: "ops" }, state);
  assert.equal(unlinked?.ok, true);
  assert.deepEqual(unlinked?.links, []);

  const [denied] = await run({ kind: "request", room: "design", requestId: "r3", op: "links" }, {
    ...state,
    acl: { design: [{ participant: "companion@fed:6f6285b6", level: "read" }] },
  });
  assert.equal(denied?.ok, false);
  assert.equal(denied?.code, "E_ROOM_FORBIDDEN");
});

test("gateway replies nothing when the daemon prefix carries no origin session", async () => {
  const state: FakeState = { acl: {}, links: [], posts: [], linkCalls: [], aclCalls: [], sessions: [] };
  const replies = await run({ kind: "request", room: "", requestId: "r1", op: "list" }, state, { fingerprintPrefix: "6f6285b6" });
  assert.equal(replies.length, 0);
});

test("gateway refuses federated entries that carry attachments", async () => {
  const state: FakeState = {
    acl: { design: [{ participant: "companion@fed:6f6285b6", level: "comment" }] },
    links: [],
    posts: [],
    linkCalls: [],
    aclCalls: [],
    sessions: [],
  };
  const [refused] = await run({
    kind: "request",
    room: "design",
    requestId: "r1",
    op: "post",
    entry: { entryId: "e1", kind: "message", text: "hi", attachments: [{ type: "file", name: "a", content: "x" }] },
  }, state);
  assert.equal(refused?.ok, false);
  assert.equal(refused?.code, "E_ROOM_INVALID");
  assert.match(String(refused?.reason), /attachments are not supported in federated rooms yet/);
  assert.equal(state.posts.length, 0);
});
