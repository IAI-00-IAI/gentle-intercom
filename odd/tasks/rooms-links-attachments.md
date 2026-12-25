# Rooms: outgoing links and entry attachments

Ricardo asked (via CODY/ORQ) for two rooms improvements in gentle-intercom CLI/broker:
outgoing links listing and attachments on room entries. Branch `feat/rooms-links-outgoing-attachments`
off main `d91c447`; Forgejo only, no tag.

## Specs

- S1: "`gentle-intercom room links <room> --outgoing --json`" returns
  `{ok:true, room, links:[{room:"<destino>", level, filter?}]}` (text: `#<room> -> #<destino> <level>`),
  listing every local room of the scope whose `links` contain an entry with `from == <room>`.
  `room links <room>` without `--outgoing` keeps returning incoming links
  `[{from, level, filter?}]` unchanged.
- S2: "`--outgoing` with `--host` → `E_USAGE`" (exit 1); outgoing links are local only.
  Broker: new `room_links` action `outgoing`, capability gate `room-links-outgoing-v1`
  advertised in `registered.features`; requires admin of the source room; result is
  `room_links_result` with `outgoing: RoomOutgoingLink[]` (and `links: []`). Removing an
  outgoing link stays `room links <destino> --source-room <sala>` (unlink) — no new route.
- S3: "`--attachments-file <ruta>`" on `room post|propose|decide` reads a JSON array of
  `Attachment` (`{type:"file"|"snippet"|"context", name, content, language?, sha256?}`);
  `--text` stays required. With `--host` it fails `E_USAGE` "attachments are not supported
  in federated rooms yet" before sending.
- S4: Shared validation (broker and CLI, one helper): at most 5 attachments, each
  `content` ≤ 65536 UTF-8 bytes, `name` 1–200 chars, `type` in the set, optional
  `language` ≤ 64 chars, optional `sha256` 64 hex chars, total content ≤ 204800 UTF-8
  bytes. Broker refusal is `E_ROOM_INVALID` with a reason; CLI refuses before sending
  (exit 1, `E_ROOM_INVALID`, `{ok:false, code, error}` in `--json`).
- S5: A room entry keeps `attachments` in `RoomEntry`, returned by `room_read` and in the
  ack `entry`; the federated gateway rejects entries carrying `attachments` with
  `E_ROOM_INVALID` ("attachments are not supported in federated rooms yet").
- S6: Docs EN/ES updated (`docs/protocol.md`, `docs/rooms-cli-contract.md` and `_es-ES`
  counterparts); full suite shows no new failures (10 pre-existing).

## Tasks

- T1: implement S1–S6 (broker, client, types, CLI, gateway, shared validation helper, tests, docs).

## Log

- L1 (2026-12-25): CODY relays Ricardo's two improvements (outgoing links, attachments on
  room entries); ORQ asks for confirmation/implementation from main `d91c447`. Contract
  confirmed to ORQ and CODY: `--outgoing` + feature `room-links-outgoing-v1`; `--attachments-file`
  with shared caps (5 / 64 KB each / 200 KB total), local only, gateway rejects federated.

- L2 (2026-12-25): implemented S1–S6 (broker `room_links` outgoing + feature, attachments
  validation helper broker/CLI, CLI `--outgoing`/`--attachments-file`, gateway rejection,
  tests and docs); CODY companion branch `feat/rooms-outgoing-attachments` @ `be7649e`.
