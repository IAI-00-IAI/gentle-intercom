/**
 * End-to-end: `gentle-intercom ensure-broker --json` starts a real broker in an isolated
 * agent dir (no Pi session running), using the packaged spawner and config; a second call
 * reuses it. This is the companion daemon path on a host with no live sessions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getTsxLoaderPath } from "./broker/spawn.ts";

const repoDir = join(fileURLToPath(new URL(".", import.meta.url)), "..");

test("ensure-broker starts a broker without a session and reuses it on the next call", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-intercom-ensure-"));
  const env = {
    ...process.env,
    HOME: agentDir,
    USERPROFILE: agentDir,
    PI_CODING_AGENT_DIR: agentDir,
  };
  delete env.GENTLE_INTERCOM_SCOPE_ID;
  const brokerPath = join(repoDir, "src", "broker", "broker.ts");
  const cliPath = join(repoDir, "src", "cli.ts");
  const args = ["--import", pathToFileURL(getTsxLoaderPath(repoDir)).href, cliPath, "ensure-broker", "--json"];
  try {
    const first = spawnSync(process.execPath, args, { cwd: repoDir, env, encoding: "utf8", timeout: 20_000 });
    assert.equal(first.status, 0, `stderr: ${first.stderr}\nstdout: ${first.stdout}`);
    assert.deepEqual(JSON.parse(first.stdout), { ok: true });
    const socketPath = join(agentDir, "gentle-intercom", "broker.sock");
    assert.equal(existsSync(socketPath), true, "broker socket exists after ensure-broker");
    const pid = Number(readFileSync(join(agentDir, "gentle-intercom", "broker.pid"), "utf8").trim());
    assert.ok(Number.isInteger(pid) && pid > 0, "broker pid file exists");

    const second = spawnSync(process.execPath, args, { cwd: repoDir, env, encoding: "utf8", timeout: 20_000 });
    assert.equal(second.status, 0, `stderr: ${second.stderr}`);
    assert.deepEqual(JSON.parse(second.stdout), { ok: true });
    assert.equal(
      Number(readFileSync(join(agentDir, "gentle-intercom", "broker.pid"), "utf8").trim()),
      pid,
      "the second call reuses the running broker",
    );
    assert.ok(existsSync(brokerPath));
  } finally {
    try {
      const pid = Number(readFileSync(join(agentDir, "gentle-intercom", "broker.pid"), "utf8").trim());
      if (Number.isInteger(pid) && pid > 0) process.kill(pid, "SIGTERM");
    } catch {
      // already gone or never started
    }
    rmSync(agentDir, { recursive: true, force: true });
  }
});
