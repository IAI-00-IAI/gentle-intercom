import test from "node:test";
import assert from "node:assert/strict";
import { resolveRoomAcl, roomAclAnnotation, roomAclGrantWarning } from "./rooms-acl.ts";
import type { RoomAclEntry, SessionInfo } from "./types.ts";

function session(id: string, name?: string): SessionInfo {
  return {
    id,
    ...(name ? { name } : {}),
    cwd: "/tmp/project",
    model: "test-model",
    pid: 1,
    startedAt: 1,
    lastActivity: 1,
  };
}

const ALICE = "01a20385-923a-757b-b490-a3fd686371df";
const GONE = "6b2b0f7c-2d40-4e14-9a77-1e4e0e3a9b11";
const SESSIONS: SessionInfo[] = [session(ALICE, "alice"), session("uuid-bob", "Bob")];

test("resolveRoomAcl classifies connected by id or name (case-insensitive), offline uuid, federated, link and unknown", () => {
  const acl: RoomAclEntry[] = [
    { participant: ALICE, level: "admin" },
    { participant: "bob", level: "comment" },
    { participant: "BOB", level: "read" },
    { participant: GONE, level: "read" },
    { participant: "worker@fed:6f6285b6", level: "propose" },
    { participant: "#ops", level: "comment" },
    { participant: "typo-name", level: "read" },
  ];
  const resolved = resolveRoomAcl(acl, SESSIONS);
  assert.deepEqual(resolved.map((item) => item.resolved.status), [
    "connected",
    "connected",
    "connected",
    "offline",
    "federated",
    "link",
    "unknown",
  ]);
  assert.deepEqual(resolved[0]?.resolved, { status: "connected", sessionId: ALICE, name: "alice" });
  assert.deepEqual(resolved[1]?.resolved, { status: "connected", sessionId: "uuid-bob", name: "Bob" });
  assert.match(roomAclAnnotation(resolved[1]!), /connected as "Bob"/);
  assert.match(roomAclAnnotation(resolved[3]!), /dead entry or offline session/);
  assert.match(roomAclAnnotation(resolved[4]!), /federated/);
  assert.match(roomAclAnnotation(resolved[5]!), /linked room/);
  assert.match(roomAclAnnotation(resolved[6]!), /does not match a connected session/);
});

test("resolveRoomAcl without a roster never fails and reports unknown for roster-dependent entries", () => {
  const acl: RoomAclEntry[] = [
    { participant: ALICE, level: "admin" },
    { participant: GONE, level: "read" },
    { participant: "worker@fed:6f6285b6", level: "comment" },
    { participant: "#ops", level: "comment" },
  ];
  for (const roster of [null, undefined]) {
    const resolved = resolveRoomAcl(acl, roster);
    assert.deepEqual(resolved.map((item) => item.resolved.status), ["unknown", "unknown", "federated", "link"]);
  }
});

test("roomAclGrantWarning warns only for a participant that matches no session and is not federated/link", () => {
  assert.equal(roomAclGrantWarning("alice", SESSIONS), undefined);
  assert.equal(roomAclGrantWarning(ALICE, SESSIONS), undefined);
  assert.equal(roomAclGrantWarning("bob", SESSIONS), undefined);
  assert.equal(roomAclGrantWarning("worker@fed:6f6285b6", SESSIONS), undefined);
  assert.equal(roomAclGrantWarning("#ops", SESSIONS), undefined);
  const warning = roomAclGrantWarning("typo-name", SESSIONS);
  assert.match(String(warning), /does not match any currently connected session/);
  assert.match(String(roomAclGrantWarning(GONE, SESSIONS)), /does not match/);
  assert.equal(roomAclGrantWarning("typo-name", null), undefined, "without a roster no warning is invented");
});
