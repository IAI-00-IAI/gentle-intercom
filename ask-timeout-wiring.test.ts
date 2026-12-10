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
