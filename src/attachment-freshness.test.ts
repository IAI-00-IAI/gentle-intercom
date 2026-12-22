/**
 * The freshness pin must not become a file-content oracle.
 *
 * Field problem: a peer sends an attachment with type "file" and an absolute
 * name, and the receiving side opens that path and hashes it. The digest rides
 * back on the attachment. Within one uid that stays inside the socket's
 * perimeter. Across ssh it does not: a peer on another machine can make this
 * host confirm whether any file the owner can read contains a value the peer
 * already guessed.
 *
 * The pin exists for one job - warn that an attached file changed since it was
 * sent - and that job is about files the sender actually attached, not about
 * arbitrary paths. So the pin is confined to the workspace.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  pinFileAttachments,
  attachmentFreshnessTag,
  isPinnablePath,
} from "./attachment-freshness.ts";

function withWorkspace(fn: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "pin-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("isPinnablePath accepts a path inside the workspace", () => {
  withWorkspace((root) => {
    assert.equal(isPinnablePath(join(root, "notes.md"), root), true);
  });
});

test("isPinnablePath rejects an absolute path outside the workspace", () => {
  withWorkspace((root) => {
    assert.equal(isPinnablePath("/etc/hostname", root), false);
  });
});

test("isPinnablePath rejects a path that escapes with ..", () => {
  withWorkspace((root) => {
    assert.equal(isPinnablePath(join(root, "..", "elsewhere"), root), false);
  });
});

test("isPinnablePath rejects a relative path", () => {
  withWorkspace((root) => {
    assert.equal(isPinnablePath("notes.md", root), false);
  });
});

test("isPinnablePath rejects a symlink inside the workspace pointing out of it", () => {
  withWorkspace((root) => {
    const link = join(root, "escape");
    symlinkSync("/etc/hostname", link);
    assert.equal(isPinnablePath(link, root), false);
  });
});

test("pinFileAttachments hashes a file inside the workspace", () => {
  withWorkspace((root) => {
    const file = join(root, "a.txt");
    writeFileSync(file, "hello");
    const pinned = pinFileAttachments([{ type: "file", name: file, content: "" }], root);
    assert.match(pinned?.[0].sha256 ?? "", /^[0-9a-f]{64}$/);
  });
});

test("pinFileAttachments does not hash a file outside the workspace", () => {
  withWorkspace((root) => {
    const outside = join(root, "..", "outside.txt");
    writeFileSync(outside, "secret");
    try {
      const pinned = pinFileAttachments([{ type: "file", name: outside, content: "" }], root);
      // No digest means no oracle: the peer learns nothing about that path.
      assert.equal(pinned?.[0].sha256, undefined);
    } finally {
      rmSync(outside, { force: true });
    }
  });
});

test("pinFileAttachments leaves non-file attachments alone", () => {
  withWorkspace((root) => {
    const pinned = pinFileAttachments([{ type: "snippet", name: "x", content: "y" }], root);
    assert.equal(pinned?.[0].sha256, undefined);
  });
});

test("attachmentFreshnessTag reports a changed file inside the workspace", () => {
  withWorkspace((root) => {
    const file = join(root, "b.txt");
    writeFileSync(file, "one");
    const pinned = pinFileAttachments([{ type: "file", name: file, content: "" }], root)!;
    writeFileSync(file, "two");
    assert.match(attachmentFreshnessTag(pinned[0], root), /changed/);
  });
});

test("attachmentFreshnessTag stays silent for a path outside the workspace", () => {
  withWorkspace((root) => {
    // A peer could send this shape: outside path, arbitrary digest. The tag must
    // not open the path to check it.
    const tag = attachmentFreshnessTag(
      { type: "file", name: "/etc/hostname", content: "", sha256: "0".repeat(64) },
      root,
    );
    assert.equal(tag, "");
  });
});
