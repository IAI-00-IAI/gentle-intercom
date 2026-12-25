import test from "node:test";
import assert from "node:assert/strict";
import {
  ROOM_ATTACHMENT_MAX_CONTENT_BYTES,
  ROOM_ATTACHMENTS_MAX_TOTAL_BYTES,
  validateRoomAttachments,
} from "./rooms-attachments.ts";

function file(name: string, content = "hola"): { type: "file"; name: string; content: string } {
  return { type: "file", name, content };
}

test("validateRoomAttachments accepts valid entries with optional language and sha256", () => {
  const result = validateRoomAttachments([
    { type: "file", name: "notes.md", content: "hola", language: "md", sha256: "a".repeat(64) },
    { type: "snippet", name: "x.ts", content: "const x = 1;" },
    { type: "context", name: "c", content: "" },
  ]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.attachments.length, 3);
  assert.deepEqual(result.attachments[0], { type: "file", name: "notes.md", content: "hola", language: "md", sha256: "a".repeat(64) });
  assert.deepEqual(result.attachments[2], { type: "context", name: "c", content: "" });
});

test("validateRoomAttachments enforces count, content, name, type and optional field caps", () => {
  assert.equal(validateRoomAttachments("nope").ok, false);
  assert.equal(validateRoomAttachments([null]).ok, false);
  assert.equal(validateRoomAttachments([{ type: "image", name: "a", content: "" }]).ok, false);
  assert.equal(validateRoomAttachments([{ type: "file", name: "a", content: 5 }]).ok, false);
  assert.equal(validateRoomAttachments([file("")]).ok, false);
  assert.equal(validateRoomAttachments([file("   ")]).ok, false);
  assert.equal(validateRoomAttachments([file("n".repeat(200))]).ok, true);
  assert.equal(validateRoomAttachments([file("n".repeat(201))]).ok, false);

  const five = Array.from({ length: 5 }, (_, i) => file(`f${i}`));
  assert.equal(validateRoomAttachments(five).ok, true);
  assert.equal(validateRoomAttachments([...five, file("f5")]).ok, false);

  assert.equal(validateRoomAttachments([file("big", "x".repeat(ROOM_ATTACHMENT_MAX_CONTENT_BYTES))]).ok, true);
  assert.equal(validateRoomAttachments([file("big", "x".repeat(ROOM_ATTACHMENT_MAX_CONTENT_BYTES + 1))]).ok, false);
  // Multi-byte content is measured in UTF-8 bytes, not characters.
  const twoByteChars = Math.ceil((ROOM_ATTACHMENT_MAX_CONTENT_BYTES + 1) / 2);
  assert.equal(validateRoomAttachments([file("utf8", "ñ".repeat(twoByteChars))]).ok, false);

  const perAttachment = "x".repeat(ROOM_ATTACHMENT_MAX_CONTENT_BYTES);
  const three = Array.from({ length: 3 }, (_, i) => file(`f${i}`, perAttachment));
  const remainder = ROOM_ATTACHMENTS_MAX_TOTAL_BYTES - 3 * ROOM_ATTACHMENT_MAX_CONTENT_BYTES;
  assert.equal(validateRoomAttachments([...three, file("extra", "y".repeat(remainder))]).ok, true);
  assert.equal(validateRoomAttachments([...three, file("extra", "y".repeat(remainder + 1))]).ok, false);
  assert.equal(validateRoomAttachments([...three, file("extra", "y")]).ok, true);
  // Four full-size attachments pass the per-item cap but exceed the total cap.
  assert.equal(validateRoomAttachments(Array.from({ length: 4 }, (_, i) => file(`g${i}`, perAttachment))).ok, false);

  assert.equal(validateRoomAttachments([{ type: "file", name: "a", content: "", language: "x".repeat(64) }]).ok, true);
  assert.equal(validateRoomAttachments([{ type: "file", name: "a", content: "", language: "x".repeat(65) }]).ok, false);
  assert.equal(validateRoomAttachments([{ type: "file", name: "a", content: "", sha256: "z".repeat(64) }]).ok, false);
  assert.equal(validateRoomAttachments([{ type: "file", name: "a", content: "", sha256: "a".repeat(63) }]).ok, false);
});
