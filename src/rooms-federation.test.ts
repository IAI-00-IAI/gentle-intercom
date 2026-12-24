import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendOutbox,
  buildRoomEnvelope,
  federatedParticipantIdentity,
  listOutbox,
  loadRemoteRooms,
  parseRoomEnvelope,
  recordRemoteEntry,
  removeOutbox,
  roomLevelAtLeast,
  roomLevelFromAcl,
} from "./rooms-federation.ts";
import type { RoomAclEntry, RoomEntry } from "./types.ts";

test("room envelopes round-trip and reject everything that is not one", () => {
  const request = buildRoomEnvelope({
    kind: "request",
    room: "design",
    requestId: "r1",
    op: "decide",
    entry: { entryId: "e1", kind: "decision", text: "adopt A", basis: ["m1"] },
  });
  const parsed = parseRoomEnvelope(request);
  assert.ok(parsed);
  assert.equal(parsed.kind, "request");
  assert.equal(parsed.room, "design");
  assert.equal(parsed.op, "decide");
  assert.deepEqual(parsed.entry?.basis, ["m1"]);

  const result = parseRoomEnvelope(buildRoomEnvelope({ kind: "result", room: "design", requestId: "r1", ok: true, seq: 3 }));
  assert.equal(result?.ok, true);
  assert.equal(result?.seq, 3);

  assert.equal(parseRoomEnvelope("hola, esto es un mensaje normal"), null);
  assert.equal(parseRoomEnvelope("{\"other\":1}"), null);
  assert.equal(parseRoomEnvelope(JSON.stringify({ gentleIntercomRoom: 2, kind: "result", room: "design" })), null);
  assert.equal(parseRoomEnvelope(JSON.stringify({ gentleIntercomRoom: 1, kind: "bogus", room: "design" })), null);
  assert.equal(parseRoomEnvelope(JSON.stringify({ gentleIntercomRoom: 1, kind: "result", room: "" })), null);
});

test("federated identity and ACL levels: hierarchy and fail-closed", () => {
  assert.equal(federatedParticipantIdentity("worker", "6F6285B6"), "worker@fed:6f6285b6");
  assert.equal(federatedParticipantIdentity(undefined, "6f6285b6"), null);

  const acl: RoomAclEntry[] = [
    { participant: "alice", level: "admin" },
    { participant: "worker@fed:6f6285b6", level: "propose" },
    { participant: "human", level: "read" },
  ];
  assert.equal(roomLevelFromAcl(acl, "WORKER@FED:6F6285B6"), "propose");
  assert.equal(roomLevelFromAcl(acl, "nobody"), null);

  assert.equal(roomLevelAtLeast("admin", "decide"), true);
  assert.equal(roomLevelAtLeast("propose", "comment"), true);
  assert.equal(roomLevelAtLeast("comment", "propose"), false);
  assert.equal(roomLevelAtLeast("read", "comment"), false);
  assert.equal(roomLevelAtLeast(null, "read"), false);
});

test("the remote room mirror keeps entries in order and dedupes by id", () => {
  const dir = mkdtempSync(join(tmpdir(), "rooms-remote-"));
  try {
    const entry = (seq: number, id: string): RoomEntry => ({
      seq, id, room: "design", kind: "message", from: { id: "worker@fed:6f6285b6" }, ts: seq, text: `m${seq}`,
    });
    assert.equal(recordRemoteEntry(dir, "design", "host@fed:aaaa1111", entry(2, "e2")), true);
    assert.equal(recordRemoteEntry(dir, "design", "host@fed:aaaa1111", entry(1, "e1")), true);
    assert.equal(recordRemoteEntry(dir, "design", "host@fed:aaaa1111", entry(2, "e2")), false, "duplicate id is ignored");
    const rooms = loadRemoteRooms(dir);
    assert.deepEqual(rooms.design?.entries.map((item) => item.id), ["e1", "e2"]);
    assert.equal(rooms.design?.host, "host@fed:aaaa1111");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the local outbox queues, lists and removes envelopes by request id", () => {
  const dir = mkdtempSync(join(tmpdir(), "rooms-outbox-"));
  try {
    const mk = (id: string, room: string) => ({
      room,
      host: "host@fed:aaaa1111",
      envelope: { kind: "request" as const, room, op: "post" as const, requestId: id, entry: { entryId: id, kind: "message" as const, text: "x" } },
    });
    appendOutbox(dir, mk("r1", "design"));
    appendOutbox(dir, mk("r2", "other"));
    assert.deepEqual(listOutbox(dir).map((record) => record.envelope.requestId), ["r1", "r2"]);
    assert.deepEqual(listOutbox(dir, "design").map((record) => record.envelope.requestId), ["r1"]);
    removeOutbox(dir, "r1");
    assert.deepEqual(listOutbox(dir).map((record) => record.envelope.requestId), ["r2"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("room envelopes carry the federated gateway ops and additive fields", () => {
  const listRequest = parseRoomEnvelope(buildRoomEnvelope({ kind: "request", room: "", requestId: "r1", op: "list" }));
  assert.ok(listRequest);
  assert.equal(listRequest.op, "list");
  assert.equal(listRequest.room, "");

  const grant = parseRoomEnvelope(buildRoomEnvelope({
    kind: "request",
    room: "design",
    requestId: "r2",
    op: "grant",
    participant: "worker@fed:abcd1234",
    level: "comment",
  }));
  assert.equal(grant?.participant, "worker@fed:abcd1234");
  assert.equal(grant?.level, "comment");

  const link = parseRoomEnvelope(buildRoomEnvelope({
    kind: "request",
    room: "design",
    requestId: "r3",
    op: "link",
    sourceRoom: "ops",
    level: "read",
    filter: { kinds: ["decision"], topics: ["release"] },
  }));
  assert.equal(link?.sourceRoom, "ops");
  assert.deepEqual(link?.filter, { kinds: ["decision"], topics: ["release"] });

  const result = parseRoomEnvelope(buildRoomEnvelope({
    kind: "result",
    room: "design",
    requestId: "r2",
    ok: true,
    acl: [
      {
        participant: "alice",
        level: "admin",
        resolved: { status: "connected", sessionId: "id-1", name: "alice" },
      },
    ],
    warning: "participant \"typo\" does not match any currently connected session",
    rooms: [{ room: "design", level: "read" }],
    links: [{ from: "ops", level: "read" }],
  }));
  assert.equal(result?.acl?.[0]?.resolved.status, "connected");
  assert.match(String(result?.warning), /typo/);
  assert.deepEqual(result?.rooms, [{ room: "design", level: "read" }]);
  assert.equal(result?.links?.[0]?.from, "ops");

  assert.equal(parseRoomEnvelope(JSON.stringify({ gentleIntercomRoom: 1, kind: "request", room: "design", op: "grant", level: "bogus" }))?.level, "bogus");
  assert.equal(parseRoomEnvelope(JSON.stringify({ gentleIntercomRoom: 1, kind: "request", room: "design", op: "nope" })), null);
  assert.equal(parseRoomEnvelope(JSON.stringify({ gentleIntercomRoom: 1, kind: "request", room: "", op: "read" })), null);
});
