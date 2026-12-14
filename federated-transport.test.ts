/**
 * Talking to a session that is not on this disk: the refusal is the hard part.
 *
 * The companion answers one 404 for four situations on purpose, because telling an
 * unauthorised caller whether a session exists is an oracle. These tests pin that the
 * diagnosis is therefore computed from the published list, and that the four cases
 * stay four cases instead of collapsing into "it did not work".
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  decideFederatedSend,
  refusedAfterListing,
  unreachable,
  type FederatedSession,
  federatedSendOptions,
} from "./federated-transport.ts";

function session(id: string, level: "read" | "write" | "admin"): FederatedSession {
  return { id, level };
}

test("a session the peer lists at write may be written", () => {
  const decision = decideFederatedSend([session("abc", "write")], "abc");

  assert.equal(decision.allowed, true);
  if (!decision.allowed) return;
  assert.equal(decision.level, "write");
});

test("a session the peer does not list is not-listed, and says what it actually searched", () => {
  const decision = decideFederatedSend([session("other", "write")], "abc");

  assert.equal(decision.allowed, false);
  if (decision.allowed) return;
  assert.equal(decision.refusal.kind, "not-listed");
  // Measured 2026-12-13: `NEW@fed:<fingerprint>` was refused with "it is not shared with us,
  // or no session has that id" while the roster of the same minute listed alias NEW at
  // level write. Both causes were false, and a refusal that names two false causes sends
  // the reader to the wrong place. It now says what it looked at and how much it saw.
  assert.match(decision.refusal.because, /lists no session with id or alias "abc"/);
  assert.match(decision.refusal.because, /among the 1 it shares with us/);
  assert.doesNotMatch(decision.refusal.because, /not shared with us/, "the list cannot tell sharing from existence");
});

test("a session listed at read is refused as read-only, not as missing", () => {
  const decision = decideFederatedSend([session("abc", "read")], "abc");

  assert.equal(decision.allowed, false);
  if (decision.allowed) return;
  assert.equal(decision.refusal.kind, "read-only");
  assert.match(decision.refusal.because, /"read"/, "name the level we have");
  assert.match(decision.refusal.because, /"write"/, "and the level that would work");
});

test("not-listed and read-only are different problems, with different remedies", () => {
  const missing = decideFederatedSend([], "abc");
  const tooLow = decideFederatedSend([session("abc", "read")], "abc");

  assert.equal(missing.allowed, false);
  assert.equal(tooLow.allowed, false);
  if (missing.allowed || tooLow.allowed) return;

  assert.notEqual(
    missing.refusal.kind,
    tooLow.refusal.kind,
    "one asks for a share, the other asks for a level; collapsing them sends the operator to the wrong fix",
  );
});

test("admin may write, because it is above write", () => {
  const decision = decideFederatedSend([session("abc", "admin")], "abc");
  assert.equal(decision.allowed, true);
});

test("an alias reaches its session through its peer, and the route still uses the id", () => {
  const listed: FederatedSession = { id: "uuid-1", alias: "ORKU", level: "write" };

  const byAlias = decideFederatedSend([listed], "ORKU");
  assert.equal(byAlias.allowed, true, "the roster publishes the alias, so the address must accept it");
  if (!byAlias.allowed) return;
  assert.equal(byAlias.sessionId, "uuid-1", "the peer routes on the id, never on the label");
  assert.equal(byAlias.level, "write");

  // The alias only ever resolves inside a peer that was already resolved by fingerprint:
  // a bare alias never reaches this function without one.
  assert.equal(decideFederatedSend([listed], "orku").allowed, true, "an alias is a label, not a case-sensitive id");

  const byId = decideFederatedSend([listed], "uuid-1");
  assert.equal(byId.allowed, true);
  if (!byId.allowed) return;
  assert.equal(byId.sessionId, "uuid-1");
});

test("an alias shared by two sessions is refused by name, never guessed", () => {
  const a: FederatedSession = { id: "aaaaaaaa-1111", alias: "NEW", level: "write" };
  const b: FederatedSession = { id: "bbbbbbbb-2222", alias: "NEW", level: "write" };

  const decision = decideFederatedSend([a, b], "NEW");
  assert.equal(decision.allowed, false);
  if (decision.allowed) return;
  assert.equal(decision.refusal.kind, "ambiguous-name", "found, but not resolvable: not the same as absent");
  assert.match(decision.refusal.because, /alias of 2 sessions/);
  assert.match(decision.refusal.because, /aaaaaaaa/, "the refusal names the candidates");
  assert.match(decision.refusal.because, /bbbbbbbb/);
  assert.match(decision.refusal.because, /name the session id/);
});

test("read-only still refuses when the session is reached by alias", () => {
  const listed: FederatedSession = { id: "uuid-1", alias: "NEW", level: "read" };

  const decision = decideFederatedSend([listed], "NEW");
  assert.equal(decision.allowed, false);
  if (decision.allowed) return;
  assert.equal(decision.refusal.kind, "read-only", "reaching it by label does not grant the level");
});

test("listing first means a read peer is refused without a call", () => {
  // The decision is pure, so "no call" is structural: nothing here can make one.
  const decision = decideFederatedSend([session("abc", "read")], "abc");
  assert.equal(decision.allowed, false);
});

test("a call refused after the peer listed it is its own kind, not 'not-listed'", () => {
  const refusal = refusedAfterListing("abc");

  assert.equal(refusal.kind, "listed-but-refused");
  assert.notEqual(
    refusal.kind,
    "not-listed",
    "the peer answered twice and disagreed; that is a race, and retrying after a fresh list is a real action",
  );
});

test("an unreachable peer says nothing about the session", () => {
  const refusal = unreachable("abc");

  assert.equal(refusal.kind, "unreachable");
  assert.match(
    refusal.because,
    /nothing was learned/,
    "a peer we could not reach is not a peer that said no; conflating them invents an answer",
  );
});

test("the four refusals are four kinds, because the four fixes differ", () => {
  const missing = decideFederatedSend([], "abc");
  const tooLow = decideFederatedSend([session("abc", "read")], "abc");
  const kinds = new Set<string>();
  if (!missing.allowed) kinds.add(missing.refusal.kind);
  if (!tooLow.allowed) kinds.add(tooLow.refusal.kind);
  kinds.add(refusedAfterListing("abc").kind);
  kinds.add(unreachable("abc").kind);

  assert.equal(kinds.size, 4, "four situations with four remedies must not collapse into fewer kinds");
});

// ---------------------------------------------------------------------------
// Addressing and delivery
// ---------------------------------------------------------------------------

import { parseFederatedTarget, resolvePeer, sendFederated } from "./federated-transport.ts";

const PEER_A = "a".repeat(64);
const PEER_B = "b".repeat(64);

function row(fingerprint: string, sessions: FederatedSession[] | null, extra: object = {}) {
  return { fingerprint, label: fingerprint.slice(0, 4), sessions, ...extra };
}

test("a federated target needs the fed: prefix, or it is an SSH machine", () => {
  assert.deepEqual(parseFederatedTarget("sess-1@fed:abcd"), { sessionId: "sess-1", peerPrefix: "abcd" });
  assert.equal(parseFederatedTarget("agent@myhost"), null, "no prefix means SSH, not federation");
  assert.equal(parseFederatedTarget("nobody"), null);
});

test("a federated target missing a half is an error, not a guess", () => {
  assert.throws(() => parseFederatedTarget("@fed:abcd"), /needs a session/);
  assert.throws(() => parseFederatedTarget("sess-1@fed:"), /needs a session/);
});

test("a prefix that matches two peers refuses instead of picking one", () => {
  const resolved = resolvePeer([row(PEER_A, []), row(PEER_B, [])], "");
  assert.equal(resolved.ok, false);
  if (resolved.ok) return;
  assert.match(resolved.because, /matches 2 peers/, "picking one would address a machine nobody named");
});

test("an unknown prefix is reported as unknown, with the prefix quoted", () => {
  const resolved = resolvePeer([row(PEER_A, [])], "zzz");
  assert.equal(resolved.ok, false);
  if (resolved.ok) return;
  assert.match(resolved.because, /"zzz"/);
});

test("a send to a listed write session is delivered", async () => {
  const calls: string[] = [];
  const result = await sendFederated(
    { sessionId: "s1", peerPrefix: "aaaa" },
    "hola",
    {
      listPeers: async () => [row(PEER_A, [{ id: "s1", level: "write" }])],
      postPrompt: async (peer, session) => {
        calls.push(`${peer.slice(0, 4)}:${session}`);
        return true;
      },
    },
  );

  assert.equal(result.delivered, true);
  assert.deepEqual(calls, ["aaaa:s1"]);
});

test("a read-only session is refused without posting", async () => {
  let posted = false;
  const result = await sendFederated(
    { sessionId: "s1", peerPrefix: "aaaa" },
    "hola",
    {
      listPeers: async () => [row(PEER_A, [{ id: "s1", level: "read" }])],
      postPrompt: async () => {
        posted = true;
        return true;
      },
    },
  );

  assert.equal(result.delivered, false);
  if (result.delivered) return;
  assert.equal(result.refusal.kind, "read-only");
  assert.equal(posted, false, "a refusal must cost no call at all");
});

test("an unlisted session is not-listed, and nothing is posted", async () => {
  let posted = false;
  const result = await sendFederated(
    { sessionId: "nope", peerPrefix: "aaaa" },
    "hola",
    {
      listPeers: async () => [row(PEER_A, [{ id: "s1", level: "write" }])],
      postPrompt: async () => {
        posted = true;
        return true;
      },
    },
  );

  assert.equal(result.delivered, false);
  if (result.delivered) return;
  assert.equal(result.refusal.kind, "not-listed");
  assert.equal(posted, false);
});

test("a peer with no reachable endpoint is unreachable, never not-listed", async () => {
  const result = await sendFederated(
    { sessionId: "s1", peerPrefix: "aaaa" },
    "hola",
    {
      listPeers: async () => [
        row(PEER_A, null, { fetch: "unreachable", reason: "no endpoint registered" }),
      ],
      postPrompt: async () => true,
    },
  );

  assert.equal(result.delivered, false);
  if (result.delivered) return;
  assert.equal(
    result.refusal.kind,
    "unreachable",
    "a peer we could not ask says nothing about the session; calling it not-listed invents an answer",
  );
});

test("a call refused after listing is listed-but-refused, not not-listed", async () => {
  const result = await sendFederated(
    { sessionId: "s1", peerPrefix: "aaaa" },
    "hola",
    {
      listPeers: async () => [row(PEER_A, [{ id: "s1", level: "write" }])],
      postPrompt: async () => false,
    },
  );

  assert.equal(result.delivered, false);
  if (result.delivered) return;
  assert.equal(result.refusal.kind, "listed-but-refused");
});

test("a listing that throws is unreachable, not a refusal about the session", async () => {
  const result = await sendFederated(
    { sessionId: "s1", peerPrefix: "aaaa" },
    "hola",
    {
      listPeers: async () => {
        throw new Error("connection refused");
      },
      postPrompt: async () => true,
    },
  );

  assert.equal(result.delivered, false);
  if (result.delivered) return;
  assert.equal(result.refusal.kind, "unreachable");
});

// ---------------------------------------------------------------------------
// The local daemon adapter
// ---------------------------------------------------------------------------

import { companionAdminUrl, createCompanionDeps } from "./federated-transport.ts";

test("the daemon address defaults to the documented loopback, and a bare host:port works", () => {
  assert.equal(companionAdminUrl({}), "http://127.0.0.1:43721");
  assert.equal(
    companionAdminUrl({ PI_COMPANION_ADMIN_ADDR: "127.0.0.1:49999" }),
    "http://127.0.0.1:49999",
  );
  assert.equal(
    companionAdminUrl({ PI_COMPANION_ADMIN_ADDR: "http://127.0.0.1:49999" }),
    "http://127.0.0.1:49999",
    "a scheme already present must not be doubled",
  );
});

test("the adapter reads the peer list from the payload, and escapes the ids it sends", async () => {
  const seen: string[] = [];
  const deps = createCompanionDeps("http://local", async (input) => {
    seen.push(input);
    return { status: 200, ok: true, json: async () => ({ peers: [row(PEER_A, [])] }) };
  });

  const rows = await deps.listPeers();
  assert.equal(rows.length, 1);

  await deps.postPrompt("a/b", "s 1", "hola");
  assert.match(seen[1], /sessions\/s%201\/prompt$/, "the session id must be escaped, or a slash becomes a path");
});

test("a refused prompt is false, not a thrown error, so the caller can tell it from a dead daemon", async () => {
  const deps = createCompanionDeps("http://local", async () => ({
    status: 404,
    ok: false,
    json: async () => ({ error: "no such session" }),
  }));

  assert.equal(await deps.postPrompt(PEER_A, "s1", "hola"), false);
});

// ---------------------------------------------------------------------------
// Asking, and the correlation a reply needs
// ---------------------------------------------------------------------------

import { checkReplyTo, isSafeSessionId } from "./federated-transport.ts";

test("the session id alphabet is the peer's, so we refuse first and say why", () => {
  assert.equal(isSafeSessionId("01a1f3db-ebf0"), true);
  assert.equal(isSafeSessionId("a".repeat(64)), true, "64 is the last accepted length");
  assert.equal(isSafeSessionId("a".repeat(65)), false, "65 is not");
  assert.equal(isSafeSessionId(""), false);
  assert.equal(isSafeSessionId("has space"), false);
  assert.equal(isSafeSessionId("has/slash"), false, "a slash would become a path segment");
  assert.equal(isSafeSessionId("has.dot"), false);
});

test("an absent replyTo is a send, not a reply to nobody", () => {
  const checked = checkReplyTo(undefined);
  assert.equal(checked.ok, true);
  if (!checked.ok) return;
  assert.equal(checked.replyTo, undefined, "absent means 'I expect no reply'");
});

test("a malformed replyTo is refused with its reason, before any call", async () => {
  const checked = checkReplyTo("not an id");
  assert.equal(checked.ok, false);
  if (checked.ok) return;
  assert.match(checked.because, /not a session id/);
  assert.match(checked.because, /letters, digits/, "the reason must say what would be accepted");

  let posted = false;
  const result = await sendFederated(
    { sessionId: "s1", peerPrefix: "aaaa" },
    "hola",
    {
      listPeers: async () => [row(PEER_A, [{ id: "s1", level: "write" }])],
      postPrompt: async () => {
        posted = true;
        return true;
      },
    },
    { replyTo: "not an id" },
  );

  assert.equal(result.delivered, false);
  if (result.delivered) return;
  assert.match(result.refusal.because, /not a session id/);
  assert.equal(posted, false, "a correlation we cannot join must not be sent anyway");
});

test("a valid replyTo reaches the peer as a field", async () => {
  const seen: Array<string | undefined> = [];
  const result = await sendFederated(
    { sessionId: "s1", peerPrefix: "aaaa" },
    "hola",
    {
      listPeers: async () => [row(PEER_A, [{ id: "s1", level: "write" }])],
      postPrompt: async (_peer, _session, _text, replyTo) => {
        seen.push(replyTo);
        return true;
      },
    },
    { replyTo: "ask-42" },
  );

  assert.equal(result.delivered, true);
  assert.deepEqual(seen, ["ask-42"]);
});

test("the body sends replyTo as its own key, and omits it when absent", async () => {
  const bodies: string[] = [];
  const deps = createCompanionDeps("http://local", async (_input, init) => {
    bodies.push(init?.body ?? "");
    return { status: 200, ok: true, json: async () => ({ peers: [] }) };
  });

  await deps.postPrompt(PEER_A, "s1", "hola", "ask-42");
  await deps.postPrompt(PEER_A, "s1", "hola");

  assert.deepEqual(JSON.parse(bodies[0]), { text: "hola", replyTo: "ask-42" });
  assert.deepEqual(JSON.parse(bodies[1]), { text: "hola" }, "absent must not become a key with undefined");
});

// ---------------------------------------------------------------------------
// The return address (piece 1 of the from_session contract, 2026-12-14)
//
// The transport can carry it and the receiving daemon writes it into the prefix; what was
// missing was the extension ever sending it, so every answer arrived without one and the
// peer could not tell who was talking. Two cases, because absence is legitimate too.
// ---------------------------------------------------------------------------

test("the outgoing body carries the return address when there is one", async () => {
  const bodies: unknown[] = [];
  const deps = createCompanionDeps("http://daemon", async (url, init) => {
    if (url.endsWith("/api/federation/sessions")) {
      return { status: 200, ok: true, json: async () => ({ peers: [{ fingerprint: "f".repeat(64), label: "peer", fetch: "answered", sessions: [{ id: "s1", level: "write" }] }] }) };
    }
    bodies.push(JSON.parse(init!.body!));
    return { status: 200, ok: true, json: async () => ({ sent: true }) };
  });

  const result = await sendFederated(
    { sessionId: "s1", peerPrefix: "f".repeat(64) } as never,
    "hola",
    deps,
    { replyTo: "ask-1", fromSession: "my-session" },
  );
  assert.equal(result.delivered, true);
  assert.deepEqual(bodies[0], { text: "hola", replyTo: "ask-1", fromSession: "my-session" });
});

test("with no return address the field is absent, not empty", async () => {
  // A send from a pipe or a script has no session behind it. An invented address answers the
  // wrong place, and an empty string is a value the far end would have to guess about.
  const bodies: unknown[] = [];
  const deps = createCompanionDeps("http://daemon", async (url, init) => {
    if (url.endsWith("/api/federation/sessions")) {
      return { status: 200, ok: true, json: async () => ({ peers: [{ fingerprint: "f".repeat(64), label: "peer", fetch: "answered", sessions: [{ id: "s1", level: "write" }] }] }) };
    }
    bodies.push(JSON.parse(init!.body!));
    return { status: 200, ok: true, json: async () => ({ sent: true }) };
  });

  await sendFederated({ sessionId: "s1", peerPrefix: "f".repeat(64) } as never, "hola", deps, {});
  assert.deepEqual(bodies[0], { text: "hola" });
  assert.ok(!("fromSession" in (bodies[0] as object)));
});

test("both branches build their options the same way, and absence stays absence", () => {
  // The plain send and the reply must agree, and the field that made them disagree was found
  // in the published tree rather than by a test: the reply passed the origin and the send did
  // not, so a NEW message arrived with no return address while an answer had one.
  assert.deepEqual(
    federatedSendOptions("ask-1", "my-session"),
    { replyTo: "ask-1", fromSession: "my-session" },
    "an answer carries both",
  );
  assert.deepEqual(
    federatedSendOptions(undefined, "my-session"),
    { fromSession: "my-session" },
    "a new message still carries the return address, and no correlation",
  );
  const fromConsole = federatedSendOptions(undefined, undefined);
  assert.deepEqual(fromConsole, {}, "a prompt typed at the console has no session behind it");
  assert.ok(!("fromSession" in fromConsole), "the key is absent, not empty");
  assert.ok(!("fromSession" in federatedSendOptions("ask-1", undefined)));
});
