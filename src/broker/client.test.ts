import test from "node:test";
import assert from "node:assert/strict";
import { IntercomClient } from "./client.ts";
import { ASK_DEFER_FEATURE } from "../types.ts";

test("validated session lifecycle messages reach broker-message subscribers", () => {
  const client = new IntercomClient();
  (client as any)._sessionId = "session-1";
  const received: unknown[] = [];
  client.onBrokerMessage((message) => received.push(message));
  const session = {
    id: "session-2",
    cwd: "/test",
    model: "test",
    pid: 2,
    startedAt: 1,
    lastActivity: 1,
  };

  (client as any).handleBrokerMessage({ type: "session_joined", session });
  (client as any).handleBrokerMessage({ type: "presence_update", session });
  (client as any).handleBrokerMessage({ type: "session_left", sessionId: "session-2" });

  assert.deepEqual(received, [
    { type: "session_joined", session },
    { type: "presence_update", session },
    { type: "session_left", sessionId: "session-2" },
  ]);
});

test("registered feature negotiation rejects non-string feature entries", () => {
  const client = new IntercomClient();
  assert.throws(
    () => (client as any).handleBrokerMessage({ type: "registered", sessionId: "session-1", features: ["valid", 123] }),
    /Invalid registered features/,
  );
});

test("malformed extension broker messages are rejected", () => {
  const client = new IntercomClient();
  (client as any)._sessionId = "session-1";

  assert.throws(
    () => (client as any).handleBrokerMessage({ type: "extension_owner", namespace: "test/v1", ownerId: "owner" }),
    /Invalid extension_owner/,
  );
  assert.throws(
    () => (client as any).handleBrokerMessage({ type: "extension_owner", namespace: "test/v1", ownerEpoch: "epoch" }),
    /Invalid extension_owner/,
  );
  assert.throws(
    () => (client as any).handleBrokerMessage({ type: "extension_message", namespace: "test/v1" }),
    /Invalid extension_message/,
  );
  assert.throws(
    () => (client as any).handleBrokerMessage({ type: "extension_state", namespace: "test/v1", revision: -1 }),
    /Invalid extension_state/,
  );
  assert.throws(
    () => (client as any).handleBrokerMessage({ type: "extension_state_result", namespace: "test/v1", committed: "yes", revision: 1 }),
    /Invalid extension_state_result/,
  );
  assert.doesNotThrow(() => (client as any).handleBrokerMessage({
    type: "extension_message",
    namespace: "test/v1",
    fromSessionId: "session-2",
    payload: { peerOnly: true },
  }));
});

test("cancelAsk ignores synchronous socket write failures", () => {
  const client = new IntercomClient();
  (client as any)._sessionId = "session-1";
  (client as any).socket = {
    destroyed: false,
    writableEnded: false,
    writable: true,
    write() {
      throw new Error("write failed");
    },
  };

  assert.doesNotThrow(() => client.cancelAsk("ask-1"));
});

test("deferAsk is a no-op when the broker did not advertise ask-defer", async () => {
  const client = new IntercomClient();
  (client as any)._sessionId = "session-1";
  (client as any)._features = new Set<string>();
  let writes = 0;
  (client as any).socket = {
    destroyed: false,
    writableEnded: false,
    writable: true,
    writableLength: 0,
    write() {
      writes += 1;
      return true;
    },
  };

  assert.equal(await client.deferAsk("ask-1"), false);
  assert.equal(writes, 0, "an unknown defer_ask frame would kill the socket on an older broker");
});

test("deferAsk asks the broker and resolves the control result", async () => {
  const client = new IntercomClient();
  (client as any)._sessionId = "session-1";
  (client as any)._features = new Set([ASK_DEFER_FEATURE]);
  const written: Buffer[] = [];
  (client as any).socket = {
    destroyed: false,
    writableEnded: false,
    writable: true,
    writableLength: 0,
    write(chunk: Buffer) {
      written.push(Buffer.from(chunk));
      return true;
    },
  };

  const pending = client.deferAsk("ask-1");
  const frame = written[0]!;
  const length = frame.readUInt32BE(0);
  const sent = JSON.parse(frame.subarray(4, 4 + length).toString("utf8"));
  assert.equal(sent.type, "defer_ask");
  assert.equal(sent.messageId, "ask-1");
  assert.equal(typeof sent.requestId, "string");

  (client as any).handleBrokerMessage({ type: "ask_control_result", requestId: sent.requestId, action: "defer", messageId: "ask-1", applied: true });
  assert.equal(await pending, true);
});

test("ask control messages are validated and ask_deferred reaches subscribers", () => {
  const client = new IntercomClient();
  (client as any)._sessionId = "session-1";
  const deferred: Array<[string, string]> = [];
  client.on("ask_deferred", (messageId: string, fromSessionId: string) => deferred.push([messageId, fromSessionId]));

  (client as any).handleBrokerMessage({ type: "ask_deferred", messageId: "ask-1", fromSessionId: "session-2" });
  assert.deepEqual(deferred, [["ask-1", "session-2"]]);
  assert.throws(
    () => (client as any).handleBrokerMessage({ type: "ask_control_result", requestId: "r", action: "defer", messageId: "ask-1", applied: "yes" }),
    /Invalid ask_control_result/,
  );
  assert.throws(
    () => (client as any).handleBrokerMessage({ type: "ask_deferred", messageId: "ask-1" }),
    /Invalid ask_deferred/,
  );
});

test("roomLinks does not write room_links to a broker without room-links-v1", async () => {
  const client = new IntercomClient();
  (client as any)._sessionId = "session-1";
  (client as any)._features = new Set(["rooms-v1"]);
  let writes = 0;
  (client as any).socket = {
    destroyed: false,
    writableEnded: false,
    writable: true,
    writableLength: 0,
    write() {
      writes += 1;
      return true;
    },
  };
  const reply = await client.roomLinks("design", "list");
  assert.equal(reply.kind, "error");
  assert.equal(reply.kind === "error" && reply.code, "E_ROOM_LINKS_UNSUPPORTED");
  assert.equal(writes, 0, "an unknown room_links frame would make an older broker drop the socket");
});
