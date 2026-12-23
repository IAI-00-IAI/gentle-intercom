/**
 * An ask that outlives its wait must not leave the pair blocked or silently withdrawn.
 *
 * The defect this pins: the client gave up at its own timeout and cleaned only its own
 * state, while the broker kept the ask edge until its own -- much longer -- timeout. In
 * that window the pair was refused as "target session is already waiting for a reply",
 * about a question the asker had already abandoned.
 *
 * The fix is a soft wait: the ask waits a short window for a prompt reply, then asks the
 * broker to defer the edge instead of cancelling it. The ask stays answerable until the
 * broker's own timeout, and a late answer arrives as a normal message. Only an older
 * broker without ask-defer falls back to the hard timeout that withdraws the ask.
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

/** The body of the waiter's setTimeout, from its opening line to its closing `}, waitMs)`. */
function timeoutBlock(): string {
  const start = INDEX.indexOf("const timeout = setTimeout(() => {");
  assert.ok(start >= 0, "the waiter timeout must exist");
  const end = INDEX.indexOf("}, waitMs);", start);
  assert.ok(end > start, "the waiter timeout must close on waitMs");
  return INDEX.slice(start, end);
}

test("a soft wait hands the ask to the broker instead of cancelling it", () => {
  const block = timeoutBlock();
  const soft = block.indexOf("if (softWait) {");
  assert.ok(soft >= 0, "the waiter must branch on the soft wait");
  const softEnd = block.indexOf("return;", soft);
  assert.ok(softEnd > soft, "the soft branch must return without falling into the hard path");
  const softBranch = block.slice(soft, softEnd);
  assert.match(softBranch, /AskWaitElapsedError/, "a soft timeout rejects with the defer signal, not a plain error");
  assert.doesNotMatch(softBranch, /cancelOnAbort/, "a soft timeout must not withdraw the ask it is about to defer");
});

test("the hard timeout still withdraws the ask when the broker cannot defer", () => {
  const block = timeoutBlock();
  const soft = block.indexOf("if (softWait) {");
  const hardBranch = block.slice(block.indexOf("return;", soft));
  assert.match(
    hardBranch,
    /cancelOnAbort\?\.\(\);/,
    "without ask-defer a timeout must still tell the broker: otherwise the edge outlives the asker's patience",
  );
  const cancel = hardBranch.indexOf("cancelOnAbort?.()");
  const reject = hardBranch.indexOf("rejectReplyWaiter");
  assert.ok(cancel >= 0 && reject >= 0, "the hard path must cancel and reject");
  assert.ok(cancel < reject, "the broker must be told before the local waiter is torn down");
});

test("the ask action defers the broker edge and reports the ask as pending", () => {
  assert.match(
    INDEX,
    /connectedClient\.supportsFeature\(ASK_DEFER_FEATURE\)/,
    "the soft wait is only used against a broker that advertised ask-defer",
  );
  assert.match(
    INDEX,
    /await connectedClient\.deferAsk\(sendResult\.id\)/,
    "when the soft wait elapses the asker must ask the broker to defer the edge",
  );
  assert.match(INDEX, /pending: true/, "the tool result must say the ask is still open");
  assert.match(INDEX, /waitTimedOut: true/, "and that it timed out waiting, not failed");
});

test("the defer round trip honours an abort and a refused defer", () => {
  assert.match(
    INDEX,
    /const softWaitMs = Math\.min\(askWaitMs, askTimeoutMs\);/,
    "the soft wait must not outlive the broker timeout",
  );
  const defer = INDEX.indexOf("const deferred = await connectedClient.deferAsk(sendResult.id);");
  assert.ok(defer >= 0, "the defer call must exist");
  const after = INDEX.slice(defer, INDEX.indexOf("const replyText = replyMessage.content.text;", defer));
  assert.match(after, /if \(_signal\?\.aborted\) \{/, "an abort during the defer round trip must still withdraw the ask");
  assert.match(after, /connectedClient\.cancelAsk\(sendResult\.id\)/, "an abort or a refused defer must cancel the ask");
  assert.match(after, /if \(!deferred\) \{/, "a broker that did not confirm the defer must not be reported as a pending success");
  assert.match(after, /error: true/, "a refused defer is an error, not a pending ask");
});

test("the abort path still cancels too, so both ways out agree", () => {
  const abortBlock = INDEX.slice(INDEX.indexOf("const onAbort = () => {"));
  const end = abortBlock.indexOf("};");
  assert.match(
    abortBlock.slice(0, end),
    /cancelOnAbort\?\.\(\)/,
    "an explicit abort withdraws the ask; only a timeout defers it",
  );
});

test("the ask wait, the ask timeout and the CLI timeout are three different numbers", () => {
  const cliConstant = /export const (DEFAULT_\w*ASK_TIMEOUT_MS) = (\d[\d_]*)/.exec(CLI);
  const configConstant = /const (DEFAULT_ASK_TIMEOUT_MS) = ([^;]+);/.exec(CONFIG);
  const waitConstant = /const (DEFAULT_ASK_WAIT_MS) = ([^;]+);/.exec(CONFIG);

  assert.ok(cliConstant, "the CLI must declare its timeout");
  assert.ok(configConstant, "the broker must declare its timeout");
  assert.ok(waitConstant, "the extension must declare its soft wait");
  assert.equal(
    new Set([cliConstant[1], configConstant[1], waitConstant[1]]).size,
    3,
    "one name for two different values is how a reader stops being able to tell which is which",
  );

  assert.match(CONFIG, /const DEFAULT_ASK_WAIT_MS = 30 \* 1000;/, "the soft wait is thirty seconds");
  assert.match(CONFIG, /const DEFAULT_ASK_TIMEOUT_MS = 10 \* 60 \* 1000;/, "the broker holds ten minutes");
  assert.match(CLI, /export const DEFAULT_CLI_ASK_TIMEOUT_MS = 120_000/, "the CLI waits two minutes");
  assert.match(CONFIG, /GENTLE_INTERCOM_ASK_WAIT_MS/);
  assert.match(CONFIG, /GENTLE_INTERCOM_ASK_TIMEOUT_MS/);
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
