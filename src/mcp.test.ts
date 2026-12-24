import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { McpServer, MCP_TOOLS } from "./mcp.ts";
import type { McpClientPort } from "./mcp.ts";
import type { Message, SessionInfo, SessionRegistration } from "./types.ts";

class FakeClient extends EventEmitter implements McpClientPort {
  sessionId: string | null = "sess-self-1";
  connected = true;
  sent: Array<{ to: string; options: Record<string, unknown> }> = [];
  sessions: SessionInfo[] = [
    {
      id: "sess-self-1",
      name: "worker",
      cwd: "/tmp/work",
      model: "mcp-client",
      pid: 1,
      startedAt: 0,
      lastActivity: 0,
      status: "idle",
    },
    {
      id: "sess-other-2",
      name: "planner",
      cwd: "/tmp/plan",
      model: "claude",
      pid: 2,
      startedAt: 0,
      lastActivity: 0,
      status: "idle",
    },
  ];
  private seq = 0;

  isConnected(): boolean {
    return this.connected;
  }
  async connect(): Promise<void> {
    this.connected = true;
  }
  async disconnect(): Promise<void> {
    this.connected = false;
  }
  async listSessions(): Promise<SessionInfo[]> {
    return this.sessions;
  }
  async send(to: string, options: { text: string; replyTo?: string; expectsReply?: boolean; noWake?: boolean }) {
    this.sent.push({ to, options });
    this.seq += 1;
    return { id: `msg-${this.seq}`, delivered: true };
  }
  deferred: string[] = [];
  async deferAsk(messageId: string): Promise<boolean> {
    this.deferred.push(messageId);
    return true;
  }
}

function fromSession(name: string, id: string): SessionInfo {
  return {
    id,
    name,
    cwd: "/tmp",
    model: "claude",
    pid: 99,
    startedAt: 0,
    lastActivity: 0,
    status: "idle",
  };
}

function message(id: string, text: string, extra: Partial<Message> = {}): Message {
  return {
    id,
    timestamp: Date.now(),
    content: { text },
    ...extra,
  };
}

async function callTool(server: McpServer, name: string, args: Record<string, unknown> = {}) {
  const line = JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const response = await server.handleLine(line);
  assert.ok(response);
  const parsed = JSON.parse(response);
  return parsed.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
}

test("initialize answers with protocolVersion, tools capability and serverInfo", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const response = await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    }),
  );
  assert.ok(response);
  const parsed = JSON.parse(response);
  assert.equal(parsed.result.protocolVersion, "2024-11-05");
  assert.deepEqual(parsed.result.capabilities, { tools: {} });
  assert.equal(parsed.result.serverInfo.name, "gentle-intercom-mcp");
});

test("tools/list exposes the intercom tools including rooms", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const response = await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
  assert.ok(response);
  const names = JSON.parse(response).result.tools.map((t: { name: string }) => t.name).sort();
  assert.deepEqual(names, [
    "intercom_ask",
    "intercom_list",
    "intercom_pending",
    "intercom_reply",
    "intercom_room",
    "intercom_send",
    "intercom_status",
  ]);
  assert.equal(MCP_TOOLS.length, 7);
});

test("notifications get no response line", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  assert.equal(await server.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })), null);
});

test("malformed JSON is a parse error", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const response = await server.handleLine("{not json");
  assert.ok(response);
  assert.equal(JSON.parse(response).error.code, -32700);
});

test("an unknown method is method-not-found", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const response = await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "nope" }));
  assert.ok(response);
  assert.equal(JSON.parse(response).error.code, -32601);
});

test("intercom_send passes to/text to the client", async () => {
  const client = new FakeClient();
  const server = new McpServer(client, { name: "worker" });
  const result = await callTool(server, "intercom_send", { to: "planner", message: "hello" });
  assert.equal(result.isError, undefined);
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0]!.to, "planner");
  assert.equal(client.sent[0]!.options.text, "hello");
});

test("intercom_send with noWake forwards the flag", async () => {
  const client = new FakeClient();
  const server = new McpServer(client, { name: "worker" });
  await callTool(server, "intercom_send", { to: "planner", message: "fyi", noWake: true });
  assert.equal(client.sent[0]!.options.noWake, true);
});

test("intercom_list lists sessions and marks self", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const result = await callTool(server, "intercom_list");
  assert.match(result.content[0]!.text, /planner/);
  assert.match(result.content[0]!.text, /worker/);
  assert.match(result.content[0]!.text, /\[self\]/);
});

test("inbound messages are queued and intercom_pending drains them", async () => {
  const client = new FakeClient();
  const server = new McpServer(client, { name: "worker" });
  client.emit("message", fromSession("planner", "sess-other-2"), message("m-1", "do the thing"));

  const first = await callTool(server, "intercom_pending");
  assert.match(first.content[0]!.text, /planner/);
  assert.match(first.content[0]!.text, /do the thing/);

  const second = await callTool(server, "intercom_pending");
  assert.equal(second.content[0]!.text, "No pending messages.");
});

test("intercom_pending with peek keeps the queue", async () => {
  const client = new FakeClient();
  const server = new McpServer(client, { name: "worker" });
  client.emit("message", fromSession("planner", "sess-other-2"), message("m-1", "keep me"));
  await callTool(server, "intercom_pending", { peek: true });
  const again = await callTool(server, "intercom_pending");
  assert.match(again.content[0]!.text, /keep me/);
});

test("intercom_reply answers the original sender with replyTo", async () => {
  const client = new FakeClient();
  const server = new McpServer(client, { name: "worker" });
  client.emit("message", fromSession("planner", "sess-other-2"), message("m-1", "question?", { expectsReply: true }));
  await callTool(server, "intercom_pending");

  const result = await callTool(server, "intercom_reply", { replyTo: "m-1", message: "the answer" });
  assert.equal(result.isError, undefined);
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0]!.to, "sess-other-2");
  assert.equal(client.sent[0]!.options.replyTo, "m-1");
  assert.equal(client.sent[0]!.options.text, "the answer");
});

test("intercom_reply to an unknown id is a tool error", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const result = await callTool(server, "intercom_reply", { replyTo: "nope", message: "x" });
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /Unknown message id/);
});

test("intercom_send without a target is a tool error", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const result = await callTool(server, "intercom_send", { message: "hi" });
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /"to"/);
});

test("intercom_ask returns the reply when it arrives", async () => {
  const client = new FakeClient();
  const server = new McpServer(client, { name: "worker" });

  const pending = server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "intercom_ask", arguments: { to: "planner", message: "q?", timeoutMs: 1000 } },
    }),
  );

  // Let the server send and register its waiter.
  await new Promise((resolve) => setTimeout(resolve, 10));
  client.emit(
    "message",
    fromSession("planner", "sess-other-2"),
    message("m-reply", "the answer", { replyTo: "msg-1" }),
  );

  const response = await pending;
  assert.ok(response);
  const parsed = JSON.parse(response);
  assert.match(parsed.result.content[0].text, /the answer/);
  assert.equal(client.sent[0]!.options.expectsReply, true);
});

test("intercom_ask times out, defers the ask and names the open ask", async () => {
  const client = new FakeClient();
  const server = new McpServer(client, { name: "worker" });
  const result = await callTool(server, "intercom_ask", { to: "planner", message: "q?", timeoutMs: 5 });
  assert.match(result.content[0]!.text, /No reply/);
  assert.match(result.content[0]!.text, /intercom_pending/);
  assert.deepEqual(client.deferred, ["msg-1"], "the MCP ask must defer the broker edge when it stops waiting");
});

test("an unknown tool name is a tool error", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const result = await callTool(server, "no_such_tool");
  assert.equal(result.isError, true);
});

test("intercom_status reports connection and session", async () => {
  const server = new McpServer(new FakeClient(), { name: "worker" });
  const result = await callTool(server, "intercom_status");
  assert.match(result.content[0]!.text, /Connected: yes/);
  assert.match(result.content[0]!.text, /worker/);
});
