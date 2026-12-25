/**
 * Room entry attachments: one validation used by the broker and the CLI so both refuse
 * the same shapes with the same reason.
 *
 * Content is inline text (never a path), bounded because a room entry is replicated and
 * forwarded through links; the caps keep entries and the federated envelope manageable.
 */
import type { Attachment } from "./types.ts";

export const ROOM_ATTACHMENTS_MAX_COUNT = 5;
export const ROOM_ATTACHMENT_MAX_CONTENT_BYTES = 64 * 1024;
export const ROOM_ATTACHMENTS_MAX_TOTAL_BYTES = 200 * 1024;
export const ROOM_ATTACHMENT_MAX_NAME_CHARS = 200;
export const ROOM_ATTACHMENT_MAX_LANGUAGE_CHARS = 64;

const ATTACHMENT_TYPES = new Set(["file", "snippet", "context"]);
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

export type RoomAttachmentsValidation =
  | { ok: true; attachments: Attachment[] }
  | { ok: false; reason: string };

export function validateRoomAttachments(value: unknown): RoomAttachmentsValidation {
  if (!Array.isArray(value)) {
    return { ok: false, reason: "attachments must be an array" };
  }
  if (value.length > ROOM_ATTACHMENTS_MAX_COUNT) {
    return { ok: false, reason: `attachments: at most ${ROOM_ATTACHMENTS_MAX_COUNT} attachments per entry` };
  }
  const attachments: Attachment[] = [];
  let totalBytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return { ok: false, reason: `attachments[${index}]: must be an object` };
    }
    const record = item as Record<string, unknown>;
    if (typeof record.type !== "string" || !ATTACHMENT_TYPES.has(record.type)) {
      return { ok: false, reason: `attachments[${index}]: type must be file, snippet or context` };
    }
    if (typeof record.name !== "string") {
      return { ok: false, reason: `attachments[${index}]: name must be a string` };
    }
    const name = record.name.trim();
    if (name.length < 1 || name.length > ROOM_ATTACHMENT_MAX_NAME_CHARS) {
      return { ok: false, reason: `attachments[${index}]: name must be 1-${ROOM_ATTACHMENT_MAX_NAME_CHARS} characters` };
    }
    if (typeof record.content !== "string") {
      return { ok: false, reason: `attachments[${index}]: content must be a string` };
    }
    const contentBytes = Buffer.byteLength(record.content, "utf8");
    if (contentBytes > ROOM_ATTACHMENT_MAX_CONTENT_BYTES) {
      return { ok: false, reason: `attachments[${index}]: content exceeds ${ROOM_ATTACHMENT_MAX_CONTENT_BYTES} bytes` };
    }
    totalBytes += contentBytes;
    if (totalBytes > ROOM_ATTACHMENTS_MAX_TOTAL_BYTES) {
      return { ok: false, reason: `attachments: total content exceeds ${ROOM_ATTACHMENTS_MAX_TOTAL_BYTES} bytes` };
    }
    let language: string | undefined;
    if (record.language !== undefined) {
      if (typeof record.language !== "string" || record.language.length > ROOM_ATTACHMENT_MAX_LANGUAGE_CHARS) {
        return { ok: false, reason: `attachments[${index}]: language must be a string of at most ${ROOM_ATTACHMENT_MAX_LANGUAGE_CHARS} characters` };
      }
      language = record.language;
    }
    let sha256: string | undefined;
    if (record.sha256 !== undefined) {
      if (typeof record.sha256 !== "string" || !SHA256_HEX.test(record.sha256)) {
        return { ok: false, reason: `attachments[${index}]: sha256 must be 64 hex characters` };
      }
      sha256 = record.sha256;
    }
    attachments.push({
      type: record.type as Attachment["type"],
      name,
      content: record.content,
      ...(language !== undefined ? { language } : {}),
      ...(sha256 !== undefined ? { sha256 } : {}),
    });
  }
  return { ok: true, attachments };
}
