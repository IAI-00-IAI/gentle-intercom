import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { COMMANDS } from "./commands.ts";

test("the command names are the registered gi-* names, unique and gi- prefixed", () => {
  assert.deepEqual(
    Object.values(COMMANDS).sort(),
    ["gi-alias", "gi-handover", "gi-intercom", "gi-intercom-id", "gi-intercom-pool", "gi-rooms"],
    "renaming a command is a breaking change: pin the names",
  );
  const names = Object.values(COMMANDS);
  assert.equal(new Set(names).size, names.length, "two commands must not share a name");
  for (const name of names) assert.match(name, /^gi-[a-z-]+$/);
});

test("index.ts registers and mentions commands only through COMMANDS", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const registrations = source.match(/pi\.registerCommand\(COMMANDS\./g) ?? [];
  assert.equal(
    registrations.length,
    Object.keys(COMMANDS).length,
    "every command is registered from the constant, one registration each",
  );
  assert.doesNotMatch(
    source,
    /["'`]\/?gi-[a-z]/,
    "a hardcoded gi-* literal in a message or description would survive a rename",
  );
});
