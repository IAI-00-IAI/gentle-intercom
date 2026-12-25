/**
 * rooms-v1: broker-owned rooms with an append-only log, a per-room ACL and fan-out.
 *
 * A real broker process is spawned in an isolated agent dir; clients are the ordinary
 * IntercomClient, so the wire path (register features, room frames, disk persistence)
 * is what is exercised.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const agentDir = mkdtempSync(join(tmpdir(), "pi-intercom-rooms-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.HOME = agentDir;
process.env.USERPROFILE = agentDir;
delete process.env.GENTLE_INTERCOM_SCOPE_ID;

const repoDir = process.cwd();
const { IntercomClient } = await import("./broker/client.ts");
const { ROOMS_FEATURE } = await import("./types.ts");
const { getTsxLoaderPath } = await import("./broker/spawn.ts");
const tsxImportArgs = ["--import", pathToFileURL(getTsxLoaderPath()).href];

type Client = InstanceType<typeof IntercomClient>;

async function startBroker(): Promise<ChildProcess> {
  const broker = spawn(process.execPath, [...tsxImportArgs, join(repoDir, "src", "broker", "broker.ts")], {
    cwd: repoDir,
    env: { ...process.env, HOME: agentDir, USERPROFILE: agentDir, PI_CODING_AGENT_DIR: agentDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("broker did not start in time")), 10000);
    let out = "";
    broker.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes("Intercom broker started")) {
        clearTimeout(timer);
        resolve();
      }
    });
    broker.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`broker exited early with code ${code}`));
    });
  });
  return broker;
}

async function stopBroker(broker: ChildProcess): Promise<void> {
  if (broker.exitCode === null && broker.signalCode === null) {
    broker.kill("SIGTERM");
    await once(broker, "exit").catch(() => undefined);
  }
  // Let the socket/pid files stop being answered before the next broker starts.
  await new Promise((resolve) => setTimeout(resolve, 100));
}

async function connect(name: string, sessionId?: string): Promise<Client> {
  const client = new IntercomClient();
  const registration = {
    name,
    cwd: repoDir,
    model: "test-model",
    pid: process.pid,
    startedAt: Date.now(),
    lastActivity: Date.now(),
  };
  if (sessionId) await client.connect(registration, sessionId);
  else await client.connect(registration);
  return client;
}

async function withClients<T>(names: string[], fn: (clients: Client[]) => Promise<T>): Promise<T> {
  const broker = await startBroker();
  const clients: Client[] = [];
  try {
    for (const name of names) clients.push(await connect(name));
    return await fn(clients);
  } finally {
    for (const client of clients) await client.disconnect().catch(() => undefined);
    await stopBroker(broker);
  }
}

test("a room is created on first join with its creator as admin; others need a grant", async () => {
  await withClients(["alice", "bob"], async ([alice, bob]) => {
    assert.equal(alice.supportsFeature(ROOMS_FEATURE), true, "the broker advertises rooms-v1");
    assert.equal(alice.supportsFeature("room-links-v1"), true, "the broker advertises room-links-v1");
    assert.equal(alice.supportsFeature("room-via-v1"), true, "the broker advertises room-via-v1");

    const created = await alice.roomJoin("design");
    assert.equal(created.kind, "ack");
    assert.equal(created.kind === "ack" && created.ok, true);
    assert.equal(created.kind === "ack" && created.seq, 0);

    const refused = await bob.roomJoin("design");
    assert.equal(refused.kind, "ack");
    assert.equal(refused.kind === "ack" && refused.ok, false);
    assert.equal(refused.kind === "ack" && refused.code, "E_ROOM_FORBIDDEN");

    const aclBefore = await alice.roomAcl("design", "list");
    assert.equal(aclBefore.kind, "acl");
    assert.deepEqual(aclBefore.kind === "acl" && aclBefore.acl, [{ participant: alice.sessionId, level: "admin" }]);

    const granted = await alice.roomAcl("design", "grant", { participant: "bob", level: "comment" });
    assert.equal(granted.kind, "acl");
    assert.deepEqual(granted.kind === "acl" && granted.acl.map((entry) => [entry.participant, entry.level]), [
      [alice.sessionId, "admin"],
      ["bob", "comment"],
    ]);

    const joined = await bob.roomJoin("design");
    assert.equal(joined.kind === "ack" && joined.ok, true);

    const comment = await bob.roomPost("design", { entryId: "e1", kind: "message", text: "hola" });
    assert.equal(comment.kind === "ack" && comment.ok, true);
    assert.equal(comment.kind === "ack" && comment.entry?.seq, 1);
    assert.equal(comment.kind === "ack" && comment.entry?.from.id, bob.sessionId);

    const proposalRefused = await bob.roomPost("design", { entryId: "e2", kind: "proposal", text: "¿lo hacemos así?" });
    assert.equal(proposalRefused.kind === "ack" && proposalRefused.ok, false);
    assert.equal(proposalRefused.kind === "ack" && proposalRefused.code, "E_ROOM_FORBIDDEN");
  });
});

test("entries fan out to joined members and are reviewed with a cursor", async () => {
  await withClients(["alice", "bob", "carol", "dave"], async ([alice, bob, carol, dave]) => {
    await alice.roomJoin("fanout");
    await alice.roomAcl("fanout", "grant", { participant: "bob", level: "decide" });
    await bob.roomJoin("fanout");
    await alice.roomAcl("fanout", "grant", { participant: "carol", level: "read" });

    const delivered: Array<{ room: string; entry: { seq: number; text: string } }> = [];
    bob.on("room_entry", (room: string, entry: { seq: number; text: string }) => delivered.push({ room, entry }));

    const posted = await alice.roomPost("fanout", { entryId: "m1", kind: "message", text: "primer mensaje" });
    assert.equal(posted.kind === "ack" && posted.ok, true);
    const deadline = Date.now() + 2000;
    while (delivered.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]?.room, "fanout");
    assert.equal(delivered[0]?.entry.text, "primer mensaje");

    const second = await bob.roomPost("fanout", { entryId: "m2", kind: "message", text: "respuesta", replyTo: "m1" });
    assert.equal(second.kind === "ack" && second.ok, true);
    assert.equal(second.kind === "ack" && second.entry?.replyTo, "m1");

    const all = await bob.roomRead("fanout");
    assert.equal(all.kind, "entries");
    assert.equal(all.kind === "entries" && all.entries.map((entry) => entry.seq).join(","), "1,2");
    assert.equal(all.kind === "entries" && all.nextSeq, 2);

    const after = await alice.roomRead("fanout", { since: 1, limit: 10 });
    assert.equal(after.kind === "entries" && after.entries.map((entry) => entry.id).join(","), "m2");

    const limited = await alice.roomRead("fanout", { since: 0, limit: 1 });
    assert.equal(limited.kind === "entries" && limited.entries.length, 1);

    const list = await carol.roomList();
    assert.equal(list.kind, "list");
    assert.deepEqual(list.kind === "list" && list.rooms, [{ room: "fanout", members: 2, lastSeq: 2 }]);

    const forbidden = await carol.roomRead("missing");
    assert.equal(forbidden.kind, "error");
    assert.equal(forbidden.kind === "error" && forbidden.code, "E_ROOM_NOT_FOUND");

    // A session with no ACL entry sees neither the room nor its history.
    const listForDave = await dave.roomList();
    assert.deepEqual(listForDave.kind === "list" && listForDave.rooms, []);
    const readForDave = await dave.roomRead("fanout");
    assert.equal(readForDave.kind === "error" && readForDave.code, "E_ROOM_FORBIDDEN");
  });
});

test("the debate is grounded into a decision: proposal, basis and supersedes", async () => {
  await withClients(["alice", "bob"], async ([alice, bob]) => {
    await alice.roomJoin("decision");
    await alice.roomAcl("decision", "grant", { participant: "bob", level: "propose" });

    const debate = await bob.roomPost("decision", { entryId: "arg1", kind: "message", text: "conviene A por X" });
    assert.equal(debate.kind === "ack" && debate.ok, true, "propose includes comment");

    const proposal = await bob.roomPost("decision", { entryId: "p1", kind: "proposal", text: "usar A", topic: "codec" });
    assert.equal(proposal.kind === "ack" && proposal.ok, true);
    assert.equal(proposal.kind === "ack" && proposal.entry?.topic, "codec");

    const badBasis = await alice.roomPost("decision", { entryId: "d0", kind: "decision", text: "decidido", basis: ["nope"] });
    assert.equal(badBasis.kind === "ack" && badBasis.ok, false);
    assert.equal(badBasis.kind === "ack" && badBasis.code, "E_ROOM_REF");

    const badReply = await alice.roomPost("decision", { entryId: "d0b", kind: "decision", text: "decidido", replyTo: "nope" });
    assert.equal(badReply.kind === "ack" && badReply.code, "E_ROOM_REF");

    const decided = await alice.roomPost("decision", { entryId: "d1", kind: "decision", text: "adoptamos A", topic: "codec", replyTo: "p1", basis: ["arg1", "p1"] });
    assert.equal(decided.kind === "ack" && decided.ok, true);
    assert.equal(decided.kind === "ack" && decided.entry?.kind, "decision");
    assert.deepEqual(decided.kind === "ack" ? decided.entry?.basis : undefined, ["arg1", "p1"]);

    const superseded = await alice.roomPost("decision", { entryId: "d2", kind: "decision", text: "adoptamos B", supersedes: "d1" });
    assert.equal(superseded.kind === "ack" && superseded.ok, true);

    const badSupersede = await alice.roomPost("decision", { entryId: "d3", kind: "decision", text: "x", supersedes: "p1" });
    assert.equal(badSupersede.kind === "ack" && badSupersede.code, "E_ROOM_REF", "only a decision can be superseded");

    const retried = await alice.roomPost("decision", { entryId: "d1", kind: "decision", text: "adoptamos A", topic: "codec", replyTo: "p1", basis: ["arg1", "p1"] });
    assert.equal(retried.kind === "ack" && retried.ok, true);
    assert.equal(retried.kind === "ack" && retried.entry?.seq, decided.kind === "ack" ? decided.entry?.seq : -1, "entryId is idempotent");

    const log = await alice.roomRead("decision");
    assert.equal(log.kind === "entries" && log.entries.length, 4, "no duplicate entry for the retried id");
  });
});

test("replaying a known entryId never leaks an entry to a session the room does not grant", async () => {
  await withClients(["alice", "bob", "dave"], async ([alice, bob, dave]) => {
    await alice.roomJoin("leakprobe");
    const secret = await alice.roomPost("leakprobe", { entryId: "secret", kind: "message", text: "TOP SECRET" });
    assert.equal(secret.kind === "ack" && secret.ok, true);

    const stolen = await dave.roomPost("leakprobe", { entryId: "secret", kind: "message", text: "give me" });
    assert.equal(stolen.kind === "ack" && stolen.ok, false);
    assert.equal(stolen.kind === "ack" && stolen.code, "E_ROOM_FORBIDDEN");
    assert.equal(JSON.stringify(stolen).includes("TOP SECRET"), false, "the entry text must not leak in the refusal");

    await alice.roomAcl("leakprobe", "grant", { participant: "bob", level: "comment" });
    const collision = await bob.roomPost("leakprobe", { entryId: "secret", kind: "message", text: "mine" });
    assert.equal(collision.kind === "ack" && collision.ok, false);
    assert.equal(collision.kind === "ack" && collision.code, "E_ROOM_DUPLICATE");

    const ownRetry = await alice.roomPost("leakprobe", { entryId: "secret", kind: "message", text: "TOP SECRET" });
    assert.equal(ownRetry.kind === "ack" && ownRetry.ok, true);
  });
});

test("ACL management: admin only, last admin protected, revocation enforced", async () => {
  await withClients(["alice", "bob"], async ([alice, bob]) => {
    await alice.roomJoin("aclroom");
    await alice.roomAcl("aclroom", "grant", { participant: "bob", level: "comment" });
    await bob.roomJoin("aclroom");

    const notAdmin = await bob.roomAcl("aclroom", "grant", { participant: "carol", level: "read" });
    assert.equal(notAdmin.kind, "error");
    assert.equal(notAdmin.kind === "error" && notAdmin.code, "E_ROOM_FORBIDDEN");

    const lastAdmin = await alice.roomAcl("aclroom", "revoke", { participant: alice.sessionId! });
    assert.equal(lastAdmin.kind === "error" && lastAdmin.code, "E_ROOM_LAST_ADMIN");

    const demoteSelf = await alice.roomAcl("aclroom", "grant", { participant: alice.sessionId!, level: "comment" });
    assert.equal(demoteSelf.kind === "error" && demoteSelf.code, "E_ROOM_LAST_ADMIN", "grant cannot demote the last admin either");
    const stillAdmin = await alice.roomAcl("aclroom", "list");
    assert.deepEqual(stillAdmin.kind === "acl" && stillAdmin.acl.find((entry) => entry.participant === alice.sessionId), { participant: alice.sessionId, level: "admin" });

    const madeAdmin = await alice.roomAcl("aclroom", "grant", { participant: "bob", level: "admin" });
    assert.equal(madeAdmin.kind, "acl");

    const revoked = await alice.roomAcl("aclroom", "revoke", { participant: alice.sessionId! });
    assert.equal(revoked.kind, "acl");
    assert.deepEqual(revoked.kind === "acl" && revoked.acl.map((entry) => [entry.participant, entry.level]), [["bob", "admin"]]);

    const denied = await alice.roomPost("aclroom", { entryId: "x1", kind: "message", text: "sin permiso" });
    assert.equal(denied.kind === "ack" && denied.ok, false);
    assert.equal(denied.kind === "ack" && denied.code, "E_ROOM_FORBIDDEN");

    const invalidLevel = await bob.roomAcl("aclroom", "grant", { participant: "carol", level: "owner" as never });
    assert.equal(invalidLevel.kind === "error" && invalidLevel.code, "E_ROOM_INVALID");
  });
});

test("rooms persist across a broker restart (log and ACL on disk)", async () => {
  const first = await startBroker();
  const alice = await connect("alice", "alice-stable");
  let bob = await connect("bob", "bob-stable");
  try {
    await alice.roomJoin("persist");
    await alice.roomAcl("persist", "grant", { participant: "bob-stable", level: "comment" });
    await bob.roomJoin("persist");
    const posted = await bob.roomPost("persist", { entryId: "persisted-1", kind: "message", text: "sobrevive" });
    assert.equal(posted.kind === "ack" && posted.ok, true);
  } finally {
    await bob.disconnect().catch(() => undefined);
    await alice.disconnect().catch(() => undefined);
    await stopBroker(first);
  }

  const second = await startBroker();
  const alice2 = await connect("alice", "alice-stable");
  const bob2 = await connect("bob", "bob-stable");
  try {
    const read = await bob2.roomRead("persist");
    assert.equal(read.kind, "entries");
    assert.equal(read.kind === "entries" && read.entries.length, 1);
    assert.equal(read.kind === "entries" && read.entries[0]?.text, "sobrevive");
    assert.equal(read.kind === "entries" && read.nextSeq, 1);

    const list = await alice2.roomList();
    assert.deepEqual(list.kind === "list" && list.rooms.map((room) => room.room), ["persist"]);

    const stillAllowed = await bob2.roomPost("persist", { entryId: "persisted-2", kind: "message", text: "sigo dentro" });
    assert.equal(stillAllowed.kind === "ack" && stillAllowed.ok, true, "the ACL survived the restart");

    const adminAfterRestart = await alice2.roomAcl("persist", "list");
    assert.equal(adminAfterRestart.kind, "acl");
  } finally {
    await bob2.disconnect().catch(() => undefined);
    await alice2.disconnect().catch(() => undefined);
    await stopBroker(second);
  }
});

after(() => rmSync(agentDir, { recursive: true, force: true }));

test("a room link forwards entries into another room with permission, filter and loop protection", async () => {
  await withClients(["alice", "bob", "carol"], async ([alice, bob, carol]) => {
    await alice.roomJoin("link-source");
    await alice.roomJoin("link-target");
    await alice.roomAcl("link-target", "grant", { participant: "bob", level: "read" });
    await bob.roomJoin("link-target");

    const denied = await bob.roomLinks("link-target", "set", { from: "link-source", level: "decide" });
    assert.equal(denied.kind === "error" && denied.code, "E_ROOM_FORBIDDEN", "only an admin sets links");

    const readOnly = await alice.roomLinks("link-target", "set", { from: "link-source", level: "read" });
    assert.equal(readOnly.kind === "error" && readOnly.code, "E_ROOM_INVALID", "a read link forwards nothing");

    const set = await alice.roomLinks("link-target", "set", { from: "link-source", level: "decide" });
    assert.equal(set.kind, "links");
    assert.deepEqual(set.kind === "links" && set.links, [{ from: "link-source", level: "decide" }]);

    const posted = await alice.roomPost("link-source", { entryId: "ls-1", kind: "message", text: "desde la fuente" });
    assert.equal(posted.kind === "ack" && posted.ok, true);

    const targetView = await bob.roomRead("link-target");
    assert.equal(targetView.kind, "entries");
    assert.equal(targetView.kind === "entries" && targetView.entries.length, 1);
    const forwarded = targetView.kind === "entries" ? targetView.entries[0] : undefined;
    assert.equal(forwarded?.id, "ls-1", "same entry id so dedupe works");
    assert.equal(forwarded?.room, "link-target");
    assert.equal(forwarded?.seq, 1, "own sequence in the destination room");
    assert.equal(forwarded?.text, "desde la fuente");
    assert.deepEqual(forwarded?.origin, { room: "link-source", id: "ls-1", chain: ["link-source", "link-target"] });

    // A link back cannot feed the loop: the entry id already exists in link-source.
    await alice.roomLinks("link-source", "set", { from: "link-target", level: "decide" });
    const sourceView = await alice.roomRead("link-source");
    assert.equal(sourceView.kind === "entries" && sourceView.entries.length, 1, "no duplicated loop entry in the source room");

    // Filter by kind: only decisions cross.
    const filtered = await alice.roomLinks("link-target", "set", { from: "link-source", level: "decide", filter: { kinds: ["decision"] } });
    assert.equal(filtered.kind, "links");
    await alice.roomPost("link-source", { entryId: "ls-2", kind: "message", text: "no debería cruzar" });
    await alice.roomPost("link-source", { entryId: "ls-3", kind: "decision", topic: "codec", text: "sí cruza" });
    const afterFilter = await alice.roomRead("link-target");
    assert.equal(afterFilter.kind, "entries");
    const ids = afterFilter.kind === "entries" ? afterFilter.entries.map((entry) => entry.id) : [];
    assert.deepEqual(ids, ["ls-1", "ls-3"]);

    // Topic filter combines with kind filter.
    await alice.roomLinks("link-target", "set", { from: "link-source", level: "decide", filter: { topics: ["otro"] } });
    await alice.roomPost("link-source", { entryId: "ls-4", kind: "decision", topic: "otro", text: "cruzа" });
    const afterTopic = await alice.roomRead("link-target");
    const topicIds = afterTopic.kind === "entries" ? afterTopic.entries.map((entry) => entry.id) : [];
    assert.deepEqual(topicIds, ["ls-1", "ls-3", "ls-4"]);

    // Unlink stops forwarding.
    const removed = await alice.roomLinks("link-target", "remove", { from: "link-source" });
    assert.deepEqual(removed.kind === "links" && removed.links, []);
    await alice.roomPost("link-source", { entryId: "ls-5", kind: "message", text: "ya no cruza" });
    const finalView = await bob.roomRead("link-target");
    assert.equal(finalView.kind === "entries" && finalView.entries.some((entry) => entry.id === "ls-5"), false);
  });
});

test("links persist across a broker restart and forwarding stops after four hops", async () => {
  const rooms = ["hop-a", "hop-b", "hop-c", "hop-d", "hop-e", "hop-f"];
  const first = await startBroker();
  const alice = await connect("alice", "alice-stable");
  try {
    for (const room of rooms) {
      const joined = await alice.roomJoin(room);
      assert.equal(joined.kind === "ack" && joined.ok, true);
    }
    // a -> b -> c -> d -> e -> f: four forwarding edges reach e, never f.
    for (let index = 1; index < rooms.length; index += 1) {
      const linked = await alice.roomLinks(rooms[index]!, "set", { from: rooms[index - 1]!, level: "comment" });
      assert.equal(linked.kind, "links");
    }
    await alice.roomPost("hop-a", { entryId: "hop-1", kind: "message", text: "viaja" });
    const counts = async () => {
      const result: Record<string, number> = {};
      for (const room of rooms) {
        const view = await alice.roomRead(room);
        result[room] = view.kind === "entries" ? view.entries.length : -1;
      }
      return result;
    };
    assert.deepEqual(await counts(), { "hop-a": 1, "hop-b": 1, "hop-c": 1, "hop-d": 1, "hop-e": 1, "hop-f": 0 });
    const e = await alice.roomRead("hop-e");
    assert.deepEqual(e.kind === "entries" ? e.entries[0]?.origin?.chain : undefined, ["hop-a", "hop-b", "hop-c", "hop-d", "hop-e"]);
  } finally {
    await alice.disconnect().catch(() => undefined);
    await stopBroker(first);
  }

  const second = await startBroker();
  const alice2 = await connect("alice", "alice-stable");
  try {
    const links = await alice2.roomLinks("hop-b", "list");
    assert.deepEqual(links.kind === "links" && links.links.map((link) => [link.from, link.level]), [["hop-a", "comment"]]);
    await alice2.roomPost("hop-a", { entryId: "hop-2", kind: "message", text: "tras reinicio" });
    const view = await alice2.roomRead("hop-e");
    assert.equal(view.kind === "entries" && view.entries.some((entry) => entry.id === "hop-2"), true, "links still forward after restart");
    const f = await alice2.roomRead("hop-f");
    assert.equal(f.kind === "entries" && f.entries.length, 0, "hop cap still holds after restart");
  } finally {
    await alice2.disconnect().catch(() => undefined);
    await stopBroker(second);
  }
});

test("entries can carry via attribution and invalid via is rejected", async () => {
  await withClients(["alice"], async ([alice]) => {
    await alice.roomJoin("viaroom");
    const posted = await alice.roomPost("viaroom", {
      entryId: "v1",
      kind: "message",
      text: "desde el móvil",
      via: { device: "movil-ricardo", label: "Ricardo" },
    });
    assert.equal(posted.kind === "ack" && posted.ok, true);
    assert.deepEqual(posted.kind === "ack" ? posted.entry?.via : undefined, { device: "movil-ricardo", label: "Ricardo" });
    const read = await alice.roomRead("viaroom");
    assert.deepEqual(read.kind === "entries" ? read.entries[0]?.via : undefined, { device: "movil-ricardo", label: "Ricardo" });

    const noVia = await alice.roomPost("viaroom", { entryId: "v2", kind: "message", text: "consola" });
    assert.equal(noVia.kind === "ack" && noVia.entry?.via, undefined, "without via the entry has none");

    for (const [entryId, via] of [
      ["bad1", {}],
      ["bad2", { device: "" }],
      ["bad3", { device: "x".repeat(121) }],
      ["bad4", { device: 5 }],
      ["bad5", { device: "ok", extra: "no" }],
      ["bad6", "movil"],
    ] as const) {
      const rejected = await alice.roomPost("viaroom", { entryId, kind: "message", text: "x", via: via as never });
      assert.equal(rejected.kind === "ack" && rejected.ok, false, `via ${JSON.stringify(via)} must be rejected`);
      assert.equal(rejected.kind === "ack" && rejected.code, "E_ROOM_INVALID");
    }
    const max = await alice.roomPost("viaroom", { entryId: "v3", kind: "message", text: "largo", via: { label: "l".repeat(120) } });
    assert.equal(max.kind === "ack" && max.ok, true, "120 chars is the boundary and is accepted");
  });
});

test("fan-out follows proposal threads and room-wide announcements", async () => {
  await withClients(["alice", "bob", "carol", "dave", "erin"], async ([alice, bob, carol, dave, erin]) => {
    assert.equal((await alice.roomJoin("fanroom")).kind === "ack", true);
    for (const [participant, level] of [["bob", "propose"], ["carol", "comment"], ["dave", "read"], ["erin", "comment"]] as const) {
      assert.equal((await alice.roomAcl("fanroom", "grant", { participant, level })).kind, "acl");
    }
    const got = new Map<string, string[]>();
    const hook = (name: string, client: InstanceType<typeof IntercomClient>) => {
      got.set(name, []);
      client.on("room_entry", (_room: string, entry: { id: string }) => {
        got.get(name)!.push(entry.id);
      });
    };
    hook("alice", alice); hook("bob", bob); hook("carol", carol); hook("dave", dave); hook("erin", erin);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
    const has = (name: string, id: string) => got.get(name)!.includes(id);

    // Proposal: whole room P(room) — even connected participants that never joined.
    await bob.roomPost("fanroom", { entryId: "p1", kind: "proposal", topic: "codec", text: "usar A" });
    await settle();
    assert.equal(has("carol", "p1"), true, "ACL participant carol gets the proposal without joining");
    assert.equal(has("dave", "p1"), true, "read-level participant dave gets the proposal without joining");
    assert.equal(has("erin", "p1"), true);
    assert.equal(has("bob", "p1"), false, "the author is not notified of their own entry");
    assert.equal(has("alice", "p1"), true, "joined admin alice gets it");

    // Message replying to the proposal: Q(P) = thread authors (bob, carol) minus the author.
    await carol.roomPost("fanroom", { entryId: "m1", kind: "message", replyTo: "p1", text: "¿por qué?" });
    await settle();
    assert.equal(has("bob", "m1"), true, "proposal creator bob gets the reply");
    assert.equal(has("alice", "m1"), true, "joined member alice gets every entry");
    assert.equal(has("dave", "m1"), false, "outsider dave does not get the thread message");
    assert.equal(has("erin", "m1"), false, "erin is not in the thread");

    // Deep reply in the thread: bob, carol (thread authors) minus author erin.
    await erin.roomPost("fanroom", { entryId: "m2", kind: "message", replyTo: "m1", text: "estoy de acuerdo" });
    await settle();
    assert.equal(has("bob", "m2"), true);
    assert.equal(has("carol", "m2"), true, "carol authored an entry in the thread");
    assert.equal(has("dave", "m2"), false);

    // Topic association: no replyTo, topic matches the latest proposal with that topic.
    await erin.roomPost("fanroom", { entryId: "m3", kind: "message", topic: "codec", text: "por tema" });
    await settle();
    assert.equal(has("bob", "m3"), true);
    assert.equal(has("carol", "m3"), true);
    assert.equal(has("dave", "m3"), false);

    // Decision citing p1: whole room P(room) again.
    await alice.roomPost("fanroom", { entryId: "d1", kind: "decision", replyTo: "p1", basis: ["p1"], text: "adoptamos A" });
    await settle();
    for (const name of ["bob", "carol", "dave", "erin"]) {
      assert.equal(has(name, "d1"), true, `decision reaches ${name}`);
    }

    // Reply to the decision: thread of the proposal it cites; dave is outside the thread.
    await carol.roomPost("fanroom", { entryId: "m4", kind: "message", replyTo: "d1", text: "anotado" });
    await settle();
    assert.equal(has("bob", "m4"), true, "reply to the decision reaches the proposal thread");
    assert.equal(has("erin", "m4"), true);
    assert.equal(has("dave", "m4"), false);

    // A plain message outside any proposal thread stays joined-only.
    await erin.roomPost("fanroom", { entryId: "m5", kind: "message", text: "charla suelta" });
    await settle();
    assert.equal(has("alice", "m5"), true);
    assert.equal(has("bob", "m5"), false, "plain messages do not go to non-joined participants");
    assert.equal(has("dave", "m5"), false);
  });
});

test("offline participants get an inbox notice; connected non-rooms clients get the notice as a message", async () => {
  const broker = await startBroker();
  try {
    const alice = await connect("alice", "alice-stable");
    await alice.roomJoin("noticeroom");
    await alice.roomAcl("noticeroom", "grant", { participant: "bob-stable", level: "propose" });
    await alice.roomAcl("noticeroom", "grant", { participant: "carol", level: "comment" });
    await alice.roomAcl("noticeroom", "grant", { participant: "dave-cli", level: "read" });

    const bob = await connect("bob", "bob-stable");
    await bob.roomPost("noticeroom", { entryId: "np1", kind: "proposal", topic: "t", text: "propuesta de bob" });
    await bob.disconnect();

    const carol = await connect("carol");
    await carol.roomPost("noticeroom", { entryId: "nm1", kind: "message", replyTo: "np1", text: "respuesta de carol" });
    await new Promise((resolve) => setTimeout(resolve, 80));

    // Reconnecting the offline participant flushes the notice as an ordinary inbox message.
    // The listener is attached before connect: the flush arrives right after registered.
    const bob2 = new IntercomClient();
    const bobMessages: any[] = [];
    bob2.on("message", (_from: unknown, message: unknown) => bobMessages.push(message));
    await bob2.connect({ name: "bob", cwd: repoDir, model: "test-model", pid: process.pid, startedAt: Date.now(), lastActivity: Date.now() }, "bob-stable");
    const bobDeadline = Date.now() + 1000;
    while (bobMessages.length === 0 && Date.now() < bobDeadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(bobMessages.length, 1, "one notice despite id and name identities");
    const notice = bobMessages[0];
    assert.equal(notice.id, "room-notice:noticeroom:nm1");
    assert.match(notice.content.text, /\[room #noticeroom seq 2\] message from carol \(replyTo: np1\): respuesta de carol/);
    assert.deepEqual(notice.roomNotice, { room: "noticeroom", seq: 2, kind: "message", entryId: "nm1" });

    // A client that does not consume room_entry (CLI/MCP style) receives notices as messages:
    // the offline proposal notice flushed on connect and the decision notice delivered live.
    const cliLike = new IntercomClient({ roomEntries: false });
    const cliMessages: any[] = [];
    cliLike.on("message", (_from: unknown, message: unknown) => cliMessages.push(message));
    await cliLike.connect({ name: "dave-cli", cwd: repoDir, model: "test-model", pid: process.pid, startedAt: Date.now(), lastActivity: Date.now() });
    await alice.roomPost("noticeroom", { entryId: "nd1", kind: "decision", text: "decisión final" });
    const cliDeadline = Date.now() + 1000;
    while (cliMessages.length < 2 && Date.now() < cliDeadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(cliMessages.map((message) => message.id).sort(), [
      "room-notice:noticeroom:nd1",
      "room-notice:noticeroom:np1",
    ]);
    assert.equal(cliMessages.find((message) => message.id.endsWith(":nd1"))?.roomNotice.kind, "decision");

    const read = await bob2.roomRead("noticeroom");
    assert.equal(read.kind === "entries" && read.entries.some((entry: any) => entry.id === "nm1"), true, "the entry is also in room read");

    await cliLike.disconnect().catch(() => undefined);
    await bob2.disconnect().catch(() => undefined);
    await carol.disconnect().catch(() => undefined);
    await alice.disconnect().catch(() => undefined);
  } finally {
    await stopBroker(broker);
  }
});

test("room links --outgoing lists the local rooms a room forwards into, admin only", async () => {
  await withClients(["alice", "bob"], async ([alice, bob]) => {
    assert.equal(alice.supportsFeature("room-links-outgoing-v1"), true, "the broker advertises room-links-outgoing-v1");
    await alice.roomJoin("src");
    await alice.roomJoin("z-dest");
    await alice.roomJoin("a-dest");
    await alice.roomAcl("src", "grant", { participant: "bob", level: "read" });

    // Incoming links unchanged.
    await alice.roomLinks("z-dest", "set", { from: "src", level: "decide" });
    const incoming = await alice.roomLinks("z-dest", "list");
    assert.deepEqual(incoming.kind === "links" && incoming.links, [{ from: "src", level: "decide" }]);

    const outgoing = await alice.roomLinks("src", "outgoing");
    assert.equal(outgoing.kind, "outgoing-links");
    assert.deepEqual(outgoing.kind === "outgoing-links" && outgoing.links, [{ room: "z-dest", level: "decide" }]);

    await alice.roomLinks("a-dest", "set", { from: "src", level: "comment", filter: { kinds: ["message"], topics: ["release"] } });
    const sorted = await alice.roomLinks("src", "outgoing");
    assert.deepEqual(sorted.kind === "outgoing-links" && sorted.links, [
      { room: "a-dest", level: "comment", filter: { kinds: ["message"], topics: ["release"] } },
      { room: "z-dest", level: "decide" },
    ]);

    // Non-admin of the source cannot list its outgoing links.
    const denied = await bob.roomLinks("src", "outgoing");
    assert.equal(denied.kind === "error" && denied.code, "E_ROOM_FORBIDDEN");

    // Removing the incoming link on the destination removes it from outgoing.
    await alice.roomLinks("z-dest", "remove", { from: "src" });
    const after = await alice.roomLinks("src", "outgoing");
    assert.deepEqual(after.kind === "outgoing-links" && after.links, [
      { room: "a-dest", level: "comment", filter: { kinds: ["message"], topics: ["release"] } },
    ]);
  });
});

test("room entries store validated attachments and refuse invalid ones without advancing seq", async () => {
  await withClients(["alice"], async ([alice]) => {
    await alice.roomJoin("attach");
    const attachment = { type: "file" as const, name: "notes.md", content: "hola", sha256: "a".repeat(64) };
    const posted = await alice.roomPost("attach", {
      entryId: "att-1",
      kind: "message",
      text: "con adjunto",
      attachments: [attachment],
    });
    assert.equal(posted.kind === "ack" && posted.ok, true);
    assert.equal(posted.kind === "ack" && posted.entry?.seq, 1);
    assert.deepEqual(posted.kind === "ack" && posted.entry?.attachments, [attachment]);

    const read = await alice.roomRead("attach");
    assert.equal(read.kind, "entries");
    assert.deepEqual(read.kind === "entries" && read.entries[0]?.attachments, [attachment]);

    const tooMany = await alice.roomPost("attach", {
      entryId: "att-2",
      kind: "message",
      text: "seis",
      attachments: Array.from({ length: 6 }, (_, i) => ({ type: "file", name: `f${i}`, content: "x" })),
    });
    assert.equal(tooMany.kind === "ack" && tooMany.ok, false);
    assert.equal(tooMany.kind === "ack" && tooMany.code, "E_ROOM_INVALID");

    const tooBig = await alice.roomPost("attach", {
      entryId: "att-3",
      kind: "message",
      text: "enorme",
      attachments: [{ type: "file", name: "big", content: "x".repeat(65537) }],
    });
    assert.equal(tooBig.kind === "ack" && tooBig.ok, false);
    assert.equal(tooBig.kind === "ack" && tooBig.code, "E_ROOM_INVALID");

    const after = await alice.roomRead("attach");
    assert.equal(after.kind === "entries" && after.entries.length, 1, "refused posts leave the log untouched");
    assert.equal(after.kind === "entries" && after.nextSeq, 1);
  });
});
