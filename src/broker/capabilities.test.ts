/**
 * Capability negotiation: the pair uses what both can announce.
 *
 * Two brokers of different vintages have to be able to talk. The old rule was
 * version equality, which refused every peer that had not upgraded; these tests
 * pin the replacement, and each one fails if the equality comes back.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  INTERCOM_PROTOCOL_VERSION,
  negotiate,
  readCapabilities,
} from "./capabilities.ts";
import { isBrokerHealthOkMessage } from "./spawn.ts";

test("a peer that announces no capabilities predates them, and is not refused", () => {
  const health = { type: "health_ok", requestId: "req-1", protocol: "pi-intercom", version: 1 };

  assert.equal(
    isBrokerHealthOkMessage(health, "req-1"),
    true,
    "a peer without the field must still be recognised: silence is not incompatibility",
  );
});

test("a peer announcing capabilities is accepted, and keeps the version at 1", () => {
  const health = {
    type: "health_ok",
    requestId: "req-1",
    protocol: "pi-intercom",
    version: 1,
    capabilities: ["wake", "attachments"],
  };

  assert.equal(isBrokerHealthOkMessage(health, "req-1"), true);
  assert.equal(INTERCOM_PROTOCOL_VERSION, 1, "adding a field must not raise the version");
});

test("the protocol marker and the request id are still required", () => {
  assert.equal(
    isBrokerHealthOkMessage({ type: "health_ok", requestId: "req-1" }, "req-1"),
    false,
    "without the protocol marker this is not a broker health reply",
  );
  assert.equal(
    isBrokerHealthOkMessage(
      { type: "health_ok", requestId: "req-2", protocol: "pi-intercom", version: 1 },
      "req-1",
    ),
    false,
    "a reply to another request is not our reply",
  );
  assert.equal(
    isBrokerHealthOkMessage(
      { type: "health_ok", requestId: "req-1", protocol: "other", version: 1 },
      "req-1",
    ),
    false,
    "another protocol is another protocol",
  );
});

test("a newer version from a peer is not refused by equality", () => {
  assert.equal(
    isBrokerHealthOkMessage(
      { type: "health_ok", requestId: "req-1", protocol: "pi-intercom", version: 2 },
      "req-1",
    ),
    true,
    "a future peer must be able to say hello; what it may do is negotiated separately",
  );
});

test("an absent capability list reads as predating capabilities, never as unknown", () => {
  assert.equal(readCapabilities(undefined), undefined);
  assert.equal(readCapabilities(null), undefined);
  assert.equal(readCapabilities("wake"), undefined);
});

test("a malformed capability list is unusable, not empty", () => {
  assert.equal(
    readCapabilities(["wake", 1]),
    undefined,
    "a list carrying a non-string is not a list of capabilities; reading it as empty would hide the bug",
  );
  assert.deepEqual(readCapabilities([]), [], "an explicit empty list is a declaration of nothing");
});

test("unknown capability names are ignored rather than fatal", () => {
  assert.deepEqual(
    readCapabilities(["wake", "from-the-future"]),
    ["wake"],
    "a peer may know more than we do",
  );
});

test("wake needs both sides, and the refusal names who was silent", () => {
  const silentPeer = negotiate("wake", ["wake"], undefined);
  assert.equal(silentPeer.available, false);
  assert.equal(
    silentPeer.reason,
    "the peer announces no capabilities; it predates them",
    "the silence is theirs, and saying so is the difference between 'I turned it off' and 'they cannot say'",
  );

  const peerWithoutWake = negotiate("wake", ["wake"], ["attachments"]);
  assert.equal(peerWithoutWake.available, false);
  assert.match(peerWithoutWake.reason ?? "", /the peer announces capabilities/, "the peer spoke, and said no");

  const weAreSilent = negotiate("wake", undefined, ["wake"]);
  assert.equal(weAreSilent.available, false);
  assert.match(
    weAreSilent.reason ?? "",
    /^this node does not announce wake$/,
    "when we are the silent side, the report must say so rather than blame the peer",
  );
});

test("wake is available only when both announce it", () => {
  assert.deepEqual(negotiate("wake", ["wake"], ["wake"]), { available: true });
  assert.equal(negotiate("wake", ["attachments"], ["wake"]).available, false);
  assert.equal(negotiate("wake", ["wake"], []).available, false);
});

test("the three refusals are distinct, so a person can tell them apart", () => {
  const reasons = new Set([
    negotiate("wake", ["wake"], undefined).reason,
    negotiate("wake", ["wake"], ["attachments"]).reason,
    negotiate("wake", undefined, ["wake"]).reason,
  ]);
  assert.equal(reasons.size, 3, "three different situations must not collapse into one message");
});
