/**
 * Peer levels: absence means the minimum, never the maximum.
 *
 * The two ways to build "fixed until the registry exists" fail in opposite
 * directions, and these tests pin which one we chose. A peer nobody evaluated must
 * not be able to interrupt a working session.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_PEER_LEVEL, levelFor, readPeerLevels } from "./peer-levels.ts";

test("a peer that is not listed is read, which is no permission at all", () => {
  const levels = readPeerLevels([{ peer: "orku", level: "write" }]);

  assert.equal(levelFor("orku", levels), "write");
  assert.equal(
    levelFor("someone-nobody-evaluated", levels),
    "read",
    "absence must mean the minimum; defaulting to write grants a peer nobody vouched for",
  );
  assert.equal(DEFAULT_PEER_LEVEL, "read", "the default is the decision, so it is asserted");
});

test("an empty or missing list grants nothing", () => {
  assert.deepEqual(readPeerLevels(undefined), []);
  assert.deepEqual(readPeerLevels(null), []);
  assert.deepEqual(readPeerLevels([]), []);
  assert.equal(levelFor("anyone", readPeerLevels(undefined)), "read");
});

test("a misspelled level does not become a stronger one", () => {
  const levels = readPeerLevels([{ peer: "orku", level: "writ" }]);
  assert.deepEqual(levels, [], "an entry we cannot read is dropped, not guessed at");
  assert.equal(levelFor("orku", levels), "read", "and dropping falls to the minimum");
});

test("no wildcard, range, or pattern grants anything", () => {
  const levels = readPeerLevels([
    { peer: "*", level: "write" },
    { peer: "ork*", level: "admin" },
  ]);
  assert.equal(
    levelFor("orku", levels),
    "read",
    "a pattern is not a name; a list that can be generalized generalizes itself",
  );
  assert.equal(levelFor("anything", levels), "read");
});

test("entries are matched exactly, and case in the level is normalized", () => {
  const levels = readPeerLevels([{ peer: "LABY", level: "ADMIN" }]);
  assert.equal(levelFor("LABY", levels), "admin", "the level name is normalized");
  assert.equal(levelFor("laby", levels), "read", "the peer name is not: names are exact");
});

test("malformed items are skipped without taking the list down", () => {
  const levels = readPeerLevels([
    "not an object",
    42,
    null,
    { level: "write" },
    { peer: "", level: "write" },
    { peer: "sofy", level: 3 },
    { peer: "laby", level: "read" },
  ]);
  assert.deepEqual(levels, [{ peer: "laby", level: "read" }], "the one valid entry survives");
});

test("the three levels are the three the wake decision understands", () => {
  const levels = readPeerLevels([
    { peer: "a", level: "read" },
    { peer: "b", level: "write" },
    { peer: "c", level: "admin" },
  ]);
  assert.deepEqual(levels.map((entry) => entry.level), ["read", "write", "admin"]);
});
