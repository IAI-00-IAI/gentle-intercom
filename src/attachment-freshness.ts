import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import type { Attachment } from "./types.ts";

const MAX_HASH_BYTES = 10 * 1024 * 1024;

// Reads at most the size fstat reports, so a pseudo-file that reports 0 bytes cannot stall the event loop.
function hashFile(file: string): string | undefined {
  try {
    const fd = openSync(file, "r");
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || stats.size > MAX_HASH_BYTES) return undefined;
      const buffer = Buffer.allocUnsafe(stats.size);
      const bytesRead = readSync(fd, buffer, 0, stats.size, 0);
      return createHash("sha256").update(buffer.subarray(0, bytesRead)).digest("hex");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/**
 * Whether a path may be hashed for the freshness pin.
 *
 * The pin exists to warn that an attached file changed since it was sent. That
 * is a statement about files the sender actually attached, so the path is
 * confined to the workspace: an absolute path inside it, with no traversal out.
 *
 * Why this is not just tidiness. Before this guard, a peer could send
 *   { type: "file", name: "<any absolute path>" }
 * and the receiving side opened that path and hashed it. The digest rides back
 * on the attachment, so the peer gets a yes/no oracle on file contents: send a
 * candidate, compare digests, learn whether a file the owner can read contains
 * something they guessed. Inside one uid that stays within the socket's
 * perimeter. Across ssh it does not - the message arrives through an
 * authenticated transport, so the peer on the other machine is probing files on
 * this host.
 *
 * Both sides are realpath'd so a symlink inside the workspace cannot point out
 * of it. A path that does not resolve yet is judged on its literal form, because
 * the freshness tag also reports files that have since been deleted.
 */
export function isPinnablePath(file: string, workspace: string): boolean {
  if (!isAbsolute(file) || !isAbsolute(workspace)) return false;

  const root = resolve(workspace);
  const candidate = resolve(file);

  const within = (base: string, path: string): boolean =>
    path === base || path.startsWith(base + sep);

  if (!within(root, candidate)) return false;

  // Resolve symlinks when both ends exist. A link in the workspace pointing at
  // /etc/passwd must not pass, and realpath is the only way to see that.
  try {
    const realRoot = realpathSync(root);
    const realFile = realpathSync(candidate);
    return within(realRoot, realFile);
  } catch {
    // One end missing: fall back to the literal comparison already done above.
    return true;
  }
}

function pinnedPath(attachment: Attachment, workspace: string): string | undefined {
  if (attachment.type !== "file") return undefined;
  return isPinnablePath(attachment.name, workspace) ? attachment.name : undefined;
}

export function pinFileAttachments(
  attachments: Attachment[] | undefined,
  workspace: string = process.cwd(),
): Attachment[] | undefined {
  return attachments?.map((attachment) => {
    const file = pinnedPath(attachment, workspace);
    const sha256 = file ? hashFile(file) : undefined;
    return sha256 ? { ...attachment, sha256 } : attachment;
  });
}

export function attachmentFreshnessTag(
  attachment: Attachment,
  workspace: string = process.cwd(),
): string {
  const file = pinnedPath(attachment, workspace);
  if (!file || !attachment.sha256) return "";
  if (!existsSync(file)) return " (no longer on disk)";
  const sha256 = hashFile(file);
  return sha256 && sha256 !== attachment.sha256 ? " (changed on disk since it was sent)" : "";
}
