import test from "node:test";
import assert from "node:assert/strict";
import { parseRoomComposerInput } from "./rooms-overlay.ts";

test("room composer input: plain text is a message, p:/d: with optional topic", () => {
  assert.deepEqual(parseRoomComposerInput("hola a la sala"), { kind: "message", text: "hola a la sala" });
  assert.deepEqual(parseRoomComposerInput("  "), null);
  assert.deepEqual(parseRoomComposerInput("p: codec | usar A"), { kind: "proposal", topic: "codec", text: "usar A" });
  assert.deepEqual(parseRoomComposerInput("propose: usar A"), { kind: "proposal", text: "usar A" });
  assert.deepEqual(parseRoomComposerInput("d: codec | adoptamos A"), { kind: "decision", topic: "codec", text: "adoptamos A" });
  assert.deepEqual(parseRoomComposerInput("decide: adoptamos A"), { kind: "decision", text: "adoptamos A" });
  assert.equal(parseRoomComposerInput("p:"), null);
  assert.equal(parseRoomComposerInput("d: topic |"), null);
});

import { RoomsOverlay } from "./rooms-overlay.ts";
import { visibleWidth } from "@earendil-works/pi-tui";

const theme = { fg: (_n: string, text: string) => text, bold: (text: string) => text } as any;
const keybindings = {
  matches: (data: string, id: string) => (
    (id === "tui.select.confirm" && data === "\r")
    || (id === "tui.select.cancel" && data === "\u001b")
    || (id === "tui.select.up" && data === "\u001b[A")
    || (id === "tui.select.down" && data === "\u001b[B")
  ),
  getKeys: () => ["enter"],
} as any;

test("rooms overlay renders list and room views at the declared width and posts through the composer", async () => {
  const posted: Array<{ room: string; entry: any }> = [];
  const entries = [
    { seq: 1, id: "m1", room: "design", kind: "message", from: { id: "alice", name: "alice" }, ts: 1, text: "hola", via: { device: "movil", label: "Ricardo" } },
  ];
  const client = {
    sessionId: "sess",
    supportsFeature: () => true,
    roomList: async () => ({ kind: "list", rooms: [{ room: "design", members: 2, lastSeq: 1 }, { room: "ops", members: 1, lastSeq: 0 }] }),
    roomRead: async () => ({ kind: "entries", entries, nextSeq: 1 }),
    roomPost: async (room: string, entry: any) => {
      posted.push({ room, entry });
      return { kind: "ack", ok: true, seq: 2, entry: { ...entry, seq: 2, room, from: { id: "self" }, ts: 2 } };
    },
  } as any;
  const overlay = new RoomsOverlay({ requestRender() {} } as any, theme, keybindings, client, () => {});
  await new Promise((resolve) => setTimeout(resolve, 10));
  for (const width of [40, 88]) {
    for (const line of overlay.render(width)) assert.equal(visibleWidth(line), width);
  }
  overlay.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  const roomText = overlay.render(88).join("\n");
  assert.match(roomText, /via Ricardo\/movil/);
  for (const line of overlay.render(88)) assert.equal(visibleWidth(line), 88);
  for (const ch of "p: codec | usar A") overlay.handleInput(ch);
  overlay.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(posted.length, 1);
  assert.equal(posted[0]?.room, "design");
  assert.equal(posted[0]?.entry.kind, "proposal");
  assert.equal(posted[0]?.entry.topic, "codec");
  assert.equal(posted[0]?.entry.text, "usar A");
  // Esc returns to the list and the overlay closes from there.
  overlay.handleInput("\u001b");
  await new Promise((resolve) => setTimeout(resolve, 10));
});

import { parseRoomAdminCommand } from "./rooms-overlay.ts";

test("room composer admin commands: grant/revoke parse and invalid input is rejected", () => {
  assert.deepEqual(parseRoomAdminCommand("g: bob comment"), { action: "grant", participant: "bob", level: "comment" });
  assert.deepEqual(parseRoomAdminCommand("grant: worker@fed:6f6285b6 propose"), { action: "grant", participant: "worker@fed:6f6285b6", level: "propose" });
  assert.deepEqual(parseRoomAdminCommand("x: bob"), { action: "revoke", participant: "bob" });
  assert.deepEqual(parseRoomAdminCommand("revoke: #ops"), { action: "revoke", participant: "#ops" });
  assert.equal(parseRoomAdminCommand("g: bob owner"), null, "unknown level");
  assert.equal(parseRoomAdminCommand("g: bob"), null, "level required");
  assert.equal(parseRoomAdminCommand("x:"), null);
  assert.equal(parseRoomAdminCommand("hola"), null);
});

test("the rooms overlay grants, revokes and shows the ACL from the composer", async () => {
  const aclCalls: Array<{ action: string; participant?: string; level?: string }> = [];
  let acl = [{ participant: "alice", level: "admin" }] as Array<{ participant: string; level: string }>;
  const client = {
    sessionId: "sess",
    supportsFeature: () => true,
    roomList: async () => ({ kind: "list", rooms: [{ room: "design", members: 1, lastSeq: 0 }] }),
    roomRead: async () => ({ kind: "entries", entries: [], nextSeq: 0 }),
    roomAcl: async (_room: string, action: string, options: { participant?: string; level?: string } = {}) => {
      aclCalls.push({ action, ...options });
      if (action === "grant") acl = [...acl, { participant: options.participant!, level: options.level! }];
      if (action === "revoke") acl = acl.filter((entry) => entry.participant !== options.participant);
      return { kind: "acl", acl };
    },
    roomPost: async () => ({ kind: "ack", ok: true, seq: 1 }),
  } as any;
  const overlay = new RoomsOverlay({ requestRender() {} } as any, theme, keybindings, client, () => {});
  await new Promise((resolve) => setTimeout(resolve, 10));
  overlay.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  for (const ch of "g: bob propose") overlay.handleInput(ch);
  overlay.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  const afterGrant = overlay.render(88).join("\n");
  assert.match(afterGrant, /ACL/);
  assert.match(afterGrant, /bob: propose/);
  assert.deepEqual(aclCalls[0], { action: "grant", participant: "bob", level: "propose" });

  for (const ch of "x: bob") overlay.handleInput(ch);
  overlay.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(aclCalls[1], { action: "revoke", participant: "bob" });
  assert.doesNotMatch(overlay.render(88).join("\n"), /bob: propose/);
});

test("the rooms overlay joins or creates a room with n and leaves with the composer command", async () => {
  const joins: string[] = [];
  const leaves: string[] = [];
  let rooms = [{ room: "design", members: 1, lastSeq: 0 }];
  const client = {
    sessionId: "sess",
    supportsFeature: () => true,
    roomList: async () => ({ kind: "list", rooms }),
    roomJoin: async (name: string) => {
      joins.push(name);
      rooms = [...rooms, { room: name, members: 1, lastSeq: 0 }];
      return { kind: "ack", ok: true, room: name, seq: 0 };
    },
    roomRead: async (name: string) => ({ kind: "entries", entries: [], nextSeq: 0, room: name }),
    roomLeave: async (name: string) => {
      leaves.push(name);
      return { kind: "ack", ok: true, room: name };
    },
    roomPost: async () => ({ kind: "ack", ok: true, seq: 1 }),
  } as any;
  const overlay = new RoomsOverlay({ requestRender() {} } as any, theme, keybindings, client, () => {});
  await new Promise((resolve) => setTimeout(resolve, 10));

  // n opens the join/create prompt; Esc cancels without calling roomJoin.
  overlay.handleInput("n");
  assert.match(overlay.render(88).join("\n"), /join\/create room:/);
  overlay.handleInput("\u001b");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(joins, []);

  overlay.handleInput("n");
  for (const ch of "ops") overlay.handleInput(ch);
  overlay.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(joins, ["ops"]);
  assert.match(overlay.render(88).join("\n"), /#ops/);

  for (const ch of "leave") overlay.handleInput(ch);
  overlay.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(leaves, ["ops"]);
  const listView = overlay.render(88).join("\n");
  assert.match(listView, /Rooms/);
  assert.match(listView, /#design/);
});
