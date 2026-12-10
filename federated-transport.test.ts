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

test("a session the peer does not list is not-listed, and says the two causes", () => {
  const decision = decideFederatedSend([session("other", "write")], "abc");

  assert.equal(decision.allowed, false);
  if (decision.allowed) return;
  assert.equal(decision.refusal.kind, "not-listed");
  assert.match(
    decision.refusal.because,
    /not shared with us, or no session has that id/,
    "the list cannot tell sharing from existence, and the message must not pretend it can",
  );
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

test("the alias is never an address", () => {
  const listed: FederatedSession = { id: "uuid-1", alias: "ORKU", level: "write" };

  assert.equal(
    decideFederatedSend([listed], "ORKU").allowed,
    false,
    "addressing by alias would name a session the peer cannot find; id drives",
  );
  assert.equal(decideFederatedSend([listed], "uuid-1").allowed, true);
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
