/**
 * An ask that times out must tell the broker, or the pair stays blocked.
 *
 * The defect this pins: the client gave up at its own timeout and cleaned only its own
 * state, while the broker kept the ask edge until its own -- much longer -- timeout. In
 * that window the pair was refused as "target session is already waiting for a reply",
 * about a question the asker had already abandoned.
 *
 * The wait lives inside a closure in index.ts, so this is a structural test: it fails
 * if the call is removed, which is the failure it exists to catch. Same shape as
 * reclaim-wiring.test.ts, and for the same reason -- an invariant nobody can invoke
 * from outside still has to be checked.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const ROOT = new URL(".", import.meta.url).pathname;
const INDEX = readFileSync(join(ROOT, "index.ts"), "utf8");
const CLI = readFileSync(join(ROOT, "cli.ts"), "utf8");
const CONFIG = readFileSync(join(ROOT, "config.ts"), "utf8");

/** The body of the waiter's setTimeout, from its opening line to its closing `}, askTimeoutMs)`. */
function timeoutBlock(): string {
  const start = INDEX.indexOf("const timeout = setTimeout(() => {");
  assert.ok(start >= 0, "the waiter timeout must exist");
  const end = INDEX.indexOf("}, askTimeoutMs);", start);
  assert.ok(end > start, "the waiter timeout must close on askTimeoutMs");
  return INDEX.slice(start, end);
}

test("the waiter timeout tells the broker, so the pair is not left refused", () => {
  const block = timeoutBlock();

  assert.match(
    block,
    /cancelOnAbort\?\.\(\);/,
    "a timeout must cancel the ask at the broker: without it the edge outlives the asker's patience",
  );
});

test("the cancellation happens before the waiter is rejected", () => {
  const block = timeoutBlock();
  const cancel = block.indexOf("cancelOnAbort?.()");
  const reject = block.indexOf("rejectReplyWaiter");

  assert.ok(cancel >= 0, "the cancel call must be present");
  assert.ok(reject >= 0, "the rejection must be present");
  assert.ok(
    cancel < reject,
    "the broker must be told before the local waiter is torn down, or the rejection could race the cancel",
  );
});

test("the abort path still cancels too, so both ways out agree", () => {
  const abortBlock = INDEX.slice(INDEX.indexOf("const onAbort = () => {"));
  const end = abortBlock.indexOf("};");
  assert.match(
    abortBlock.slice(0, end),
    /cancelOnAbort\?\.\(\)/,
    "abort and timeout are two ways of giving up, and both must withdraw the ask",
  );
});

test("the two ask timeouts do not share a name, because they are not the same number", () => {
  const cliConstant = /export const (DEFAULT_\w*ASK_TIMEOUT_MS) = (\d[\d_]*)/.exec(CLI);
  const configConstant = /const (DEFAULT_ASK_TIMEOUT_MS) = ([^;]+);/.exec(CONFIG);

  assert.ok(cliConstant, "the CLI must declare its timeout");
  assert.ok(configConstant, "the broker must declare its timeout");
  assert.notEqual(
    cliConstant[1],
    configConstant[1],
    "one name for two different values is how a reader stops being able to tell which is which",
  );
});

test("the CLI waits less than the broker holds, and says so", () => {
  const cliValue = Number(/export const DEFAULT_CLI_ASK_TIMEOUT_MS = ([\d_]+)/.exec(CLI)?.[1]?.replace(/_/g, ""));
  assert.equal(cliValue, 120_000, "the CLI waits two minutes");

  assert.match(
    CONFIG,
    /10 \* 60 \* 1000/,
    "the broker holds ten minutes, which is what makes the cancel on timeout necessary rather than tidy",
  );
  assert.ok(
    cliValue < 10 * 60 * 1000,
    "a person at a terminal should not sit ten minutes, so the CLI is deliberately shorter",
  );
});

test("the timeout message describes what actually happens now", () => {
  const block = timeoutBlock();

  assert.match(block, /withdrawn/, "the ask is withdrawn from the broker");
  assert.match(
    block,
    /may still answer it/,
    "and the message was delivered, so the recipient may still answer -- the two facts are separate",
  );
  assert.doesNotMatch(
    block,
    /This waiter timeout is not cancellation/,
    "the old text said it was not a cancellation; after this change that sentence would be false",
  );
});

test("the CLI cancels its ask too, on its own path", () => {
  // The CLI does not go through the extension's waitForReply: it has its own timer in
  // cli.ts. Fixing only the extension left the CLI -- the one used to reproduce the
  // defect -- still abandoning its ask at the broker.
  assert.match(
    CLI,
    /deps\.client\.cancelAsk\?\.\(sentId\)/,
    "the CLI timeout must withdraw the ask, or the pair stays refused after it gives up",
  );
  assert.match(
    CLI,
    /cancelAsk\?\(messageId: string\): void;/,
    "and the client interface must declare it, or the real client's method is unreachable",
  );
});

test("the CLI cancels before it settles, so the two cannot race", () => {
  const start = CLI.indexOf("const timer = setTimeout(() => {");
  const end = CLI.indexOf("}, opts.timeoutMs);", start);
  assert.ok(start >= 0 && end > start, "the CLI timer must exist");

  const block = CLI.slice(start, end);
  const cancel = block.indexOf("cancelAsk");
  const settle = block.indexOf('settle({ kind: "timeout" })');

  assert.ok(cancel >= 0, "the cancel must be inside the timer");
  assert.ok(settle >= 0, "the settle must be inside the timer");
  assert.ok(cancel < settle, "tell the broker before tearing down the local wait");
});

test("an idle session wakes even when the delivery says steer", () => {
  // The defect ORQ measured: a steer is right only while a turn is running. Choosing it
  // for an idle session injects the message into a context nobody reads until a human
  // types -- the ask sat 137 seconds and expired, and "it woke in 20s" was really
  // "a human typed".
  const start = INDEX.indexOf("const wantsWake = wakeDecision.wake");
  assert.ok(start >= 0, "the wake decision must exist");
  const block = INDEX.slice(start, INDEX.indexOf("pi.sendMessage(", start));

  assert.match(
    block,
    /const liveContext = getLiveContext\(runtimeContext, generation\);/,
    "the live context must be read unconditionally, not only when delivery is trigger",
  );
  assert.match(block, /const idleNow = liveContext\?\.isIdle\(\) === true;/, "idleness is what decides");
  assert.match(
    block,
    /const startTurn = wakeWithTriggerTurn && idleNow && wantsWake;/,
    "startTurn must depend on idleness, not on the delivery label",
  );
  assert.doesNotMatch(
    block,
    /const triggerContext = trigger \? getLiveContext/,
    "gating the context on trigger is exactly what left an idle session steering into the void",
  );
});

test("a steer still steers a session that is not idle", () => {
  const start = INDEX.indexOf("const wantsWake = wakeDecision.wake");
  const block = INDEX.slice(start, INDEX.indexOf("pi.sendMessage(", start));

  assert.match(
    block,
    /const trigger = delivery === "trigger" && wantsWake;/,
    "the delivery label still decides between a plain message and a steer",
  );
  // Four-way since 2026-12-19: a denied wake sends { triggerTurn: false }, never
  // steer. `steer` is only for the permitted case (busy with wake === true).
  const sendChoices = INDEX.slice(INDEX.indexOf("pi.sendMessage(", start));
  assert.match(sendChoices, /startTurn \? \{ triggerTurn: true \}/, "idle wake still starts a turn");
  assert.match(sendChoices, /: trigger \? undefined/, "a plain message stays plain");
  assert.match(
    sendChoices,
    /wakeDecision\.wake \? \{ deliverAs: "steer" \} : \{ triggerTurn: false \}/,
    "steer only when wake is granted; a denied wake delivers without a turn",
  );
});

test("noWake still stops an idle session from waking", () => {
  const start = INDEX.indexOf("const wantsWake = wakeDecision.wake");
  const block = INDEX.slice(start, INDEX.indexOf("pi.sendMessage(", start));

  assert.match(
    block,
    /shouldTriggerInboundMessage\(entry, forceTrigger\)/,
    "the gate that honours noWake and inboundTrigger must still be consulted",
  );
});
