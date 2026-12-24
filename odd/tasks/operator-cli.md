# Operator CLI — the human as a participant

A light operator client in the CLI so a person can read and answer intercom messages without opening a Pi session. Uses the existing broker and protocol unchanged.

## Specs

S1. **New commands**: `gentle-intercom inbox`, `gentle-intercom tail`, `gentle-intercom reply --to <sender> --id <message-id> --text <text>`. `gentle-intercom send` and `ask`, `list`, `relay` keep working as they do today (`--name` still overrides; the operator flavour is `send --name human`).

S2. **Identity**: every operator command (`inbox`, `tail`, `reply`) registers as a session whose **name is also its stable session id** (the second argument of `IntercomClient.connect(registration, sessionId)`), so `send --to <name>` from any session reaches that operator across invocations (broker mailbox redelivery by session id). The name defaults to **`human`**; `--name <operator>` or `GENTLE_INTERCOM_OPERATOR_NAME` picks another one (1-64 of letters, digits, `. _ -`, because it doubles as an id), so different operators can coexist (one per machine or person in a federated setup). No new protocol message: only the existing register/send/message API.

S3. **Never interrupts**: the operator registers as a plain session (level default `read`), never sets `expectsReply: true`, never sends wakes; `inbox`, `tail`, `reply` are receive-side only for the broker — `reply` sends with `replyTo` correlation (`client.send(sender, { text, replyTo: id })`) and no `expectsReply`.

S4. **`inbox`**: connects as the operator identity (default `human`), collects for a bounded window (`--wait-ms`, default 500) every message the broker delivers (mailbox included), prints one line per message: `<from> <id> <text>`; `--json` emits `{ok:true,messages:[{from,id,text,replyTo?}]}`; zero messages is success (`{ok:true,messages:[]}`).

S5. **`tail`**: connects as the operator identity (default `human`) and prints each message as it arrives (same format); runs until SIGINT/SIGTERM (`--seconds N` optional bound); `--json` prints one JSON object per line (`{from,id,text,replyTo?}`); Ctrl-C exits 0.

S6. **`reply --to <sender> --id <id> --text <text>`**: sends `client.send(sender, { text, replyTo: id })`; on success prints `replied to <sender> (<id>)` (and `--json` `{ok:true,replyTo:<id>}`); a delivery failure exits 1 with the reason; missing --to/--id/--text is a usage error.

S7. **No regressions**: existing CLI tests keep passing (default `send` registration name unchanged); CLI usage string lists the new commands.

## Tasks

T1 | S1-S7 | worker | one commit on `feat/operator`

## Log

L1 (Ricardo, 2026-12-21, via ORQ): «Si, aprobado el cliente operator» — adelante con el cliente ligero `operator` en el CLI de intercom: `inbox`/`tail`/`reply`/`send`, con nombre `human`, sin interrumpir sesiones y sin tocar el protocolo (el broker ya admite sesiones arbitrarias). Rama aparte (`feat/operator`), con tests, sin tag.

L2 (Ricardo, 2026-12-23, via LABY): el operador debe poder **llamarse distinto de `human`**, porque en configuraciones federadas conviven varios operadores (uno por máquina o persona): `--name <nombre>` (y/o default por config/env, por defecto `human`), con el id estable de sesión siguiendo al nombre (`<nombre>`), manteniendo `send --to <nombre>` entre invocaciones; mismo `register`, sin mensaje de protocolo nuevo.
