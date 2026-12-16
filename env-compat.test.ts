import test from "node:test";
import assert from "node:assert/strict";
import { envRenamed } from "./env-compat.ts";
import { getAskTimeoutMs, getIntercomScopeId } from "./config.ts";
import { shouldUseWindowsTcpTransport } from "./broker/paths.ts";
import { resolveOrigin } from "./cross-machine-envelope.ts";

/**
 * The package renamed from `pi-intercom` to `gentle-intercom`, and its environment
 * variables read under the new `GENTLE_INTERCOM_` prefix while the old `PI_INTERCOM_`
 * spelling keeps working so nobody's scripts or shells break on upgrade.
 *
 * The policy, stated once: the new name wins when both are set, and the old name is
 * announced. These tests pin all three outcomes (both, old only, neither) plus one
 * reader per migrated site family, because a helper that works and a reader that
 * ignores it is a migration that silently did nothing.
 */

function withEnv<T>(values: Record<string, string | undefined>, fn: () => T): T {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return fn();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("envRenamed prefers the new name and announces the old one it ignored", () => {
  const warns: string[] = [];
  const value = envRenamed(
    "GENTLE_INTERCOM_SAMPLE",
    "PI_INTERCOM_SAMPLE",
    { GENTLE_INTERCOM_SAMPLE: "new", PI_INTERCOM_SAMPLE: "old" },
    (message) => warns.push(message),
  );

  assert.equal(value, "new");
  assert.equal(warns.length, 1);
  assert.match(warns[0]!, /PI_INTERCOM_SAMPLE/);
  assert.match(warns[0]!, /GENTLE_INTERCOM_SAMPLE/);
});

test("envRenamed reads the old name when the new one is absent, and asks for the rename", () => {
  const warns: string[] = [];
  const value = envRenamed(
    "GENTLE_INTERCOM_SAMPLE",
    "PI_INTERCOM_SAMPLE",
    { PI_INTERCOM_SAMPLE: "old" },
    (message) => warns.push(message),
  );

  assert.equal(value, "old");
  assert.equal(warns.length, 1);
  assert.match(warns[0]!, /PI_INTERCOM_SAMPLE/);
});

test("envRenamed returns undefined when neither name is set", () => {
  const warns: string[] = [];
  const value = envRenamed("GENTLE_INTERCOM_SAMPLE", "PI_INTERCOM_SAMPLE", {}, (message) => warns.push(message));

  assert.equal(value, undefined);
  assert.deepEqual(warns, []);
});

test("getAskTimeoutMs reads the new ask timeout name", () => {
  withEnv({ GENTLE_INTERCOM_ASK_TIMEOUT_MS: "42", PI_INTERCOM_ASK_TIMEOUT_MS: undefined }, () => {
    assert.equal(getAskTimeoutMs(), 42);
  });
});

test("getAskTimeoutMs still reads the old name, and the new name wins when both are set", () => {
  withEnv({ GENTLE_INTERCOM_ASK_TIMEOUT_MS: undefined, PI_INTERCOM_ASK_TIMEOUT_MS: "43" }, () => {
    assert.equal(getAskTimeoutMs(), 43);
  });
  withEnv({ GENTLE_INTERCOM_ASK_TIMEOUT_MS: "44", PI_INTERCOM_ASK_TIMEOUT_MS: "45" }, () => {
    assert.equal(getAskTimeoutMs(), 44);
  });
});

test("getIntercomScopeId reads both spellings, the new one first", () => {
  assert.equal(getIntercomScopeId({ GENTLE_INTERCOM_SCOPE_ID: "new-scope" }), "new-scope");
  assert.equal(getIntercomScopeId({ PI_INTERCOM_SCOPE_ID: "old-scope" }), "old-scope");
  assert.equal(
    getIntercomScopeId({ GENTLE_INTERCOM_SCOPE_ID: "new-scope", PI_INTERCOM_SCOPE_ID: "old-scope" }),
    "new-scope",
  );
});

test("shouldUseWindowsTcpTransport reads both transport opt-in spellings", () => {
  assert.equal(shouldUseWindowsTcpTransport("win32", { GENTLE_INTERCOM_TRANSPORT: "tcp" }), true);
  assert.equal(shouldUseWindowsTcpTransport("win32", { GENTLE_INTERCOM_TCP: "1" }), true);
  assert.equal(shouldUseWindowsTcpTransport("win32", { PI_INTERCOM_TRANSPORT: "tcp" }), true);
  assert.equal(shouldUseWindowsTcpTransport("win32", { PI_INTERCOM_TCP: "1" }), true);
});

test("resolveOrigin reads the new session id name from the env it is given", () => {
  const origin = resolveOrigin(
    [{ id: "session-new", name: "orchestrator" }],
    "fallback-name",
    "host-a",
    undefined,
    { GENTLE_INTERCOM_SESSION_ID: "session-new" } as NodeJS.ProcessEnv,
  );

  assert.equal(origin.sessionId, "session-new");
  assert.equal(origin.name, "orchestrator");
});
