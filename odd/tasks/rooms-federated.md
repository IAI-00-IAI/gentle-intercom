# Rooms federated CLI / gateway (F1-F4)

**Spec (2026-12-24, Ricardo via ORQ/CODY):** companion daemon may list/read/write/ACL/link
FEDERATED rooms through a gateway without a Pi session on its machine; CLI `room ... --host
<gatewaySessionId>@fed:<fp8> --as <origin> --wait-ms <n>` uses the companion daemon's
virtual federated session + inbox; host gateway (Pi extension session, room admin) executes
the additive envelope v1 ops; remote identity from the signed prefix only; ACL/link ops
require a federated admin; offline writes queue in rooms-outbox; read falls back to
rooms-remote.json mirror; flush confirms via gateway.

## Specs

- S1: `--host` on `room list|join|leave|read|post|propose|decide|acl|grant|revoke|links|link|unlink`;
  `--as` (default `companion`/`GENTLE_INTERCOM_FEDERATED_ORIGIN`); `--wait-ms` 1..60000 default 5000.
- S2: JSON shapes add `host` + `federated:true`; `list` -> `rooms:[{room,host,level,federated:true}]`;
  `acl/grant/revoke` -> resolved entries + `warning?`.
- S3: Errors: `room_host_offline` (queued:true for writes / cached mirror for read / no queue
  otherwise), gateway `E_ROOM_*`, `E_ROOM_TIMEOUT` (delivered:true, confirmed:false), `E_CONNECTION`.
- S4: Envelope v1 additive ops `list|acl|grant|revoke|links|link|unlink`, fields
  `participant/level/sourceRoom/filter`, results `rooms/acl/links/warning`; identity only from
  daemon prefix; ACL/links require remote admin + gateway admin.
- S5: Daemon companion contract: virtual session, raw envelope inbox `POST /api/federation/inbox`
  `{session, waitMs?}` -> `{messages:[{text, receivedAt?, fromSession?, peer, label?}]}` drain.
- S6: `room flush` sends with recorded origin, waits result: confirmed->sent/removed,
  refused->refused/removed, failure/timeout->kept; JSON `{ok:true,sent,kept,refused}`.

## Tasks

- T1 CLI flags/validation + federated ops module + tests (rooms-federated-cli.test.ts)
- T2 Envelope additive fields + gateway handler module + tests (rooms-federation-gateway.test.ts)
- T3 Extension tool host ops + docs EN/ES + full suite
- T4 Commit/push Forgejo, hand SHA to ORQ/CODY for live integration

## Log

- L1 (2026-12-24): ORQ relays approval for companion federated rooms; design agreed with CODY
  (8 clarification points: raw inbox text, peer full fingerprint/fromSession, gateway fp8
  allowlist grant, --as, HTTP mapping, gateway not configured, flush shape, mirror/poller).
  Companion side delivered at da7e977 (merged af6b5e5). Branch feat/rooms-federated from d70896d.

- L2 (2026-12-25, F5): Ricardo approved the daemon gateway (F5) with `intercomGatewayMode`
  (`pi|daemon|auto`) and `intercomGatewayOperator` (default `companion`); CODY implements the
  companion side. gentle-intercom provides `room gateway-apply` (parser/ops/levels/onBehalfOf
  reused from `rooms-federation-gateway.ts`), reading one envelope on stdin or
  `--envelope-file`, taking the daemon-verified origin as `--remote-participant` (or
  `--from-session` + `--fingerprint`), executing as `--name <gateway operator>` and printing
  `{ok:true, result, replicates}` or `{ok:false, code, error}`. Transport stays
  `/federation/sessions/{virtual}/prompt`; undelivered gateway responses are the daemon's
  own queue, not `rooms-outbox`.

- L3 (2026-12-26): CODY's live F5 test found `gateway-apply` printed `result` without the
  `gentleIntercomRoom:1` marker (the Pi extension adds it with `buildRoomEnvelope` at send
  time), so a consumer's `parseRoomEnvelope` ignored it and timed out. Fixed on
  `fix/gateway-apply-envelope-marker`: `result` and `replicates[].envelope` both carry the
  marker; tests parse both back with `parseRoomEnvelope`.
