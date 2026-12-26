---
okf_version: "0.2"
type: Reference
title: "Contrato de la CLI de salas (para hosts y daemons)"
description: "Formas JSON estables, códigos de salida, identidad de operador, entorno, paginación, límites de federación y comportamiento push de la CLI de salas de gentle-intercom, para el daemon de companion y cualquier consumidor fuera del TUI."
tags: [intercom, rooms, cli, contrato, referencia, companion]
status: current
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-23T18:00:00+01:00"
sources:
  - "src/cli.ts (comando room, reportFailure, identidad de operador de SOFY c82a114)"
  - "src/broker/client.ts formas RoomReply y src/broker/broker.ts manejadores de salas"
language: es-ES
---

# Contrato de la CLI de salas (para hosts y daemons)

Respuesta a las seis preguntas de ORQ/CODY para la UI de salas de companion.

## 1. Invocación, entorno e identidad de operador

- Binario: bin del paquete **`gentle-intercom`** (trampolín `src/cli.mjs`; necesita el `tsx` del paquete, es decir paquete instalado o clon con `npm install`). Desde un clon: `node src/cli.mjs room …` dentro del paquete.
- La CLI habla con el **broker local** y no lo arranca; debe estar corriendo (lo arranca cualquier sesión Pi con la extensión).
- `PI_CODING_AGENT_DIR` debe ser el **mismo agent dir** que las sesiones Pi (por defecto `~/.gentle-shell/agent`); `GENTLE_INTERCOM_SCOPE_ID` debe coincidir con el pool de las sesiones si se usan pools. `HOME` solo importa si `PI_CODING_AGENT_DIR` no está definido.
- Identidad de operador: `--name <operador>` o `GENTLE_INTERCOM_OPERATOR_NAME` (por defecto `human`), 1–64 caracteres de `[A-Za-z0-9._-]`; el nombre **es también el id estable de sesión**. Los comandos `room` son comandos de operador y la usan (`list` a secas no tiene id estable); **`--name` se acepta en todas las ops `room`** (list/join/leave/post/propose/decide/read/grant/revoke/acl/link/unlink/links/outbox/flush).
- **Concurrencia**: dos procesos CLI vivos con el mismo nombre de operador chocan — el segundo registro se rechaza porque el id lo tiene el primer proceso vivo (el broker responde error de sesión retenida; la CLI informa fallo de conexión con código `E_CONNECTION`). `inbox --wait` retiene el nombre toda su ventana; un `room …` corto lo retiene solo durante esa invocación.
- **Recomendación para el daemon**: dale su propia identidad, p. ej. `--name companion` (o `GENTLE_INTERCOM_OPERATOR_NAME=companion`), para que nunca choque con la terminal humana que use `human`; un nombre por instancia del daemon. Todos los comandos `room` son de un tiro (conecta, ejecuta, desconecta).

## 2. Contrato JSON (`--json`)

Cada comando imprime un objeto JSON por invocación con `--json`.

**Éxito** `{ "ok": true, ... }`:

| Operación | Campos extra |
|---|---|
| `room list` | `rooms: [{ room, members, lastSeq }]` |
| `room join` / `room leave` | `room`, `seq?` (último seq tras unirse) |
| `room post` / `propose` / `decide` | `room`, `seq`, `entry` (la entrada añadida), `entryId` |
| `room read` | `room`, `entries: RoomEntry[]`, `nextSeq` |
| `room grant` / `revoke` / `acl` | `room`, `acl: [{ participant, level }]` |
| `room link` / `unlink` / `links` | `room`, `links: [{ from, level, filter? }]` |
| `room outbox` | `outbox: [{ room, host, envelope }]` |
| `room flush` | `sent`, `kept` |

**Error** `{ "ok": false, "code": "E_…", "error": "<mensaje humano>", "reason"?: "timeout" }` — `code` siempre está presente en fallos de salas:
códigos del broker `E_ROOM_FORBIDDEN`, `E_ROOM_INVALID`, `E_ROOM_NOT_FOUND`, `E_ROOM_REF`, `E_ROOM_DUPLICATE`, `E_ROOM_LAST_ADMIN`, `E_ROOM_REFUSED`, `E_ROOM_UNSUPPORTED`; códigos de la CLI `E_USAGE`, `E_CONNECTION`, `E_INVALID`.

**Códigos de salida**: `0` éxito; `1` fallo (uso, conexión, rechazo/error de sala; `room flush` devuelve 1 si queda algo en cola); `2` timeout del ask (no lo usa `room`).

**Atribución (`via`)**: `room post|propose|decide` aceptan `--via-device <dispositivo>` y/o
`--via-label <etiqueta>` (1–120 caracteres cada uno, sin caracteres de control); la entrada
lleva `via: { device?, label? }` en `room read` y en la `entry` del ack. Sin flags la entrada no
lleva `via` (por defecto consola). El broker anuncia `room-via-v1`; un broker antiguo ignora el
campo.

## 3. Salas federadas

- `room list` y todas las ops de sala de la CLI son **locales** de este broker y scope (salas concedidas al operador en la ACL). Las salas federadas **no** se listan.
- Las ops federadas necesitan la dirección del gateway (`host: "<gatewaySessionId>@fed:<fp>"`) y están implementadas **solo en la herramienta `intercom` de la extensión Pi**; dependen de que los sobres federados de respuesta lleguen al manejador de entrada de la sesión Pi. Una CLI suelta o un servidor MCP no pueden recibir esos sobres hoy, así que la CLI no tiene `--host`. Un daemon de companion que necesite salas federadas debe puentear por una sesión Pi (o esperar un listener del lado del daemon, no construido).
- `room outbox`/`room flush` actúan sobre el fichero local de outbox que escribe la extensión cuando un gateway federado no era alcanzable; `flush` reenvía por el daemon de companion (mejor esfuerzo, sin confirmación de respuesta).

## 4. Paginación

`room read <sala> --since <seq> --limit <n> --json` devuelve entradas con `seq > since` (por defecto 0, `limit` por defecto 50, máximo 200) y `nextSeq` (último seq asignado en la sala). Continúa con `--since <seq de la última entrada>`; `nextSeq` indica si queda algo (último seq de entrada < nextSeq).

## 5. Push

**No hay push a no-miembros.** El broker envía `room_entry` solo a miembros unidos cuyo cliente anunció `rooms-v1` (sesiones Pi con extensión). La CLI y el MCP no reciben nada: el daemon hace polling con `room read --since <cursor>`. `room join` devuelve el `seq` actual (cursor inicial) y da de alta al operador en el fan-out; `room leave` lo saca.

## 6. Avisos de sala (inbox)

Un participante objetivo que está offline (o conectado sin `rooms-v1`, como la CLI y MCP)
recibe el aviso de sala como un **`message` normal de intercom**:

- estructura: frame/evento `message` normal cuyo `message` tiene id
  `room-notice:<room>:<entryId>`, `content.text` como
  `[room #design seq 12] message from bob (replyTo: p1): hola`, y el campo aditivo
  `roomNotice: { room, seq, kind, entryId }`. `from` es la sesión del autor si está conectada;
  si no, una sesión sintética `<autor>`. `noWake` se conserva.
- cómo se lee: CLI `inbox`/`tail` (`--json` da `{from,id,text,replyTo?}`; el texto empieza por
  `[room #…]`), MCP `intercom_pending` (el texto incluye el prefijo), una sesión Pi lo recibe
  como mensaje entrante; la entrada sigue en el log para `room read --since`. Los avisos
  offline se persisten por scope en `<intercomDir>/room-notices/` durante 24 h y se entregan
  una vez al registrarse una sesión con el id o nombre destino.
- quién recibe qué: propuestas y decisiones → todos los participantes de la sala (ACL ≥ read ∪
  autores ∩ ACL); mensajes en hilo de propuesta → participantes del hilo; mensajes sueltos →
  solo miembros unidos. Los participantes conectados con `rooms-v1` reciben `room_entry` en
  su lugar, nunca ambos.

## 7. Identidades de participante en la ACL de sala

- Una sesión local casa con una entrada de ACL por su `SessionInfo.id` completo (UUID largo) o
  por su `SessionInfo.name` completo (nombre/alias de sesión), sin distinguir mayúsculas. El id
  corto de 8 caracteres de `list` no es un identificador de ACL.
- Los operadores CLI se registran con `id = name = --name` (o `GENTLE_INTERCOM_OPERATOR_NAME`,
  por defecto `human`), así que conceder `human` (o el nombre de operador elegido) apunta a ese
  operador de shell.
- `grant` no valida existencia: se guarda cualquier cadena no vacía. Una errata o el id de una
  sesión que ya no existe es una entrada muerta; no hay un cajón implícito «human».
- Los participantes federados usan `<sessionId>@fed:<fp8>` (prefijo de huella de 8 hex del
  daemon), la identidad que verifica el gateway que reenvía la entrada.
- El emparejamiento se hace por id o nombre al consultar la ACL: renombrar una sesión (cambiar
  su alias) invalida una entrada concedida por el nombre antiguo; una entrada concedida por el
  id estable de sesión sigue casando.

### Entradas de ACL resueltas (salida aditiva)

`room acl`, `grant` y `revoke` mantienen el frame igual (`room_acl_result { requestId, room,
acl: [{ participant, level }] }`) y enriquecen la salida en el cliente contra `listSessions()`:

- **JSON** (`--json`, `details` de la tool): cada entrada `acl` añade
  `resolved: { status: "connected" | "offline" | "federated" | "link" | "unknown", name?: string, sessionId?: string }`:
  - `connected`: casó con una sesión viva por id completo o nombre completo (sin distinguir
    mayúsculas), con `sessionId` y `name` si la sesión lo tiene;
  - `offline`: un UUID de sesión completo (8-4-4-4-12 hex) que ninguna sesión viva tiene —
    entrada muerta o sesión offline;
  - `federated`: `<sessionId>@fed:<hex>`; `link`: `#room`; `unknown`: cualquier otra cosa
    (nombre de sesión offline, errata, nombre de operador offline).
  Sin roster (cliente viejo, fallo de `listSessions`) las entradas que dependen del roster son
  `unknown` sin fallar. `grant` añade `warning?: string` arriba cuando el participante no casa
  con ninguna sesión conectada y no es `@fed:`/`#room`; el grant sigue teniendo éxito (en texto
  el aviso va a stderr).
  Forma: `{ ok: true, room, acl: [{ participant, level, resolved }], warning? }`.
- **Texto** añade la resolución a cada línea: `bob: comment (connected as "bob")`,
  `<uuid>: read (no connected session; dead entry or offline session)`,
  `x@fed:ab12: read (federated)`, `#ops: comment (linked room)`,
  `typo: read (does not match a connected session or known operator)`.

### Arrancar el broker desde un daemon companion

La CLI no arranca el broker salvo que se lo pidan. Para uso bajo demanda:

- `gentle-intercom ensure-broker --json [--timeout-ms <n>]` — llama al
  `spawnBrokerIfNeeded` empaquetado con la config cargada (`brokerCommand`/`brokerArgs`,
  `PI_CODING_AGENT_DIR`), espera al socket hasta `--timeout-ms` (por defecto 5000) e
  imprime `{"ok":true}` (salida 0) o `{"ok":false,"code":"E_TIMEOUT"|"E_CONNECTION","error":"..."}`
  (salida 1). No registra sesión; los llamadores concurrentes comparten el lock de spawn.
- `--ensure-broker` en cualquiera de `list`, `send`, `ask`, `inbox`, `tail`, `reply`,
  `room` asegura el broker antes de conectar, con los mismos códigos de error JSON.
- `GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS` (entero ms >= 1000, por defecto 5000) fija el
  apagado por inactividad del broker arrancado con ese entorno. Un broker ya vivo conserva
  su propio retardo.

## Salas federadas desde la CLI

Las ops `room` aceptan `--host <gatewaySessionId>@fed:<fp8>`, una sesión origen
`--as <origin>` (por defecto `companion`, o `GENTLE_INTERCOM_FEDERATED_ORIGIN`; 1–64 de
`[A-Za-z0-9_-]`) y `--wait-ms <n>` (por defecto 5000, máx 60000). El origen debe ser la
sesión federada virtual del daemon companion (`intercomFederatedSession`): la CLI envía por
el transporte federado del daemon con `fromSession=<origin>` y espera el resultado en la
inbox del daemon (`POST /api/federation/inbox` con `{session, waitMs}`, long-poll con tope
30000, drenando `{messages:[{text, sobre JSON crudo, fromSession?, peer, label?}]}`). Sólo se
aceptan resultados con `peer` del gateway y `fromSession` de su sesión; los sobres
`replicate` que llegan mientras se espera actualizan `rooms-remote.json`.

Con `--host`, cada forma JSON conserva los campos locales y añade `host` y `federated: true`:

- `room list --host` → `{ok:true, host, federated:true, rooms:[{room, host, level, federated:true}]}`
  (salas que administra el gateway donde el origen tiene `read` o superior).
- `room join|read|post|propose|decide`: formas locales (`{ok:true, room, entries, nextSeq}` /
  `{ok:true, room, seq, entry, entryId}`); `entry.from` es `<origin>@fed:<fp8>`. `leave
  --host` es un no-op local `{ok:true, room, host, federated:true}` (sin membresía remota
  persistente).
- `room acl|grant|revoke --host`: `{ok:true, room, host, federated:true,
  acl:[{participant, level, resolved:{status, name?, sessionId?}}], warning?}` (resuelto
  contra el roster del host; `warning` sólo en `grant` de participante desconocido).
- `room links|link|unlink --host`: `{ok:true, room, host, federated:true, links:[...]}`.

ACL y enlaces exigen que la identidad remota sea `admin` en la ACL de la sala (y la sesión
gateway admin en el host). Los fallos salen con código 1 y `{ok:false, code, error, ...extra}`:

- gateway inalcanzable o entrega rechazada: las escrituras (`post/propose/decide`) encolan
  en `rooms-outbox` (registro con `host`, `origin`, sobre) y devuelven
  `{code:"room_host_offline", queued:true, room, host, requestId, error}`; las lecturas de
  una sala con mirror que case devuelven `{ok:true, cached:true, room, host, entries,
  nextSeq}` (salida 0) o `{code:"room_host_offline", room, host, error}` sin mirror; el resto
  devuelve `room_host_offline` sin cola.
- resultado `ok:false` del gateway: `code` del gateway (`E_ROOM_FORBIDDEN`, `E_ROOM_INVALID`,
  `E_ROOM_REFUSED`, `E_ROOM_LAST_ADMIN`, …), `error` = motivo.
- sin resultado dentro de `--wait-ms`: `{code:"E_ROOM_TIMEOUT", delivered:true,
  confirmed:false, room?, host, requestId, error}` (no encola); los gateways viejos que
  ignoran las ops nuevas caen aquí.
- fallo de inbox/transporte de companion: `{code:"E_CONNECTION", ...}`.

`room outbox --json` sigue siendo `{ok:true, outbox:[...]}`. `room flush` (con `--wait-ms`
opcional) envía cada sobre encolado con su `origin` registrado (o `--as`/default) y espera el
resultado del gateway: `ok:true` confirmado → se quita, `sent`; rechazo definitivo
`ok:false` → se quita, `refused`; fallo de entrega/timeout → queda en la cola. JSON:
`{ok:true, sent, kept, refused}`; salida 0 si `kept==0`, 1 si no (JSON igualmente válido).

### Enlaces salientes

`room links <room> --outgoing [--json]` lista las salas locales a las que esta sala
reenvía: JSON `{ok:true, room, links:[{room:"<destino>", level, filter?}]}` (ordenado por
destino), texto `#<room> -> #<destino> <level>` (más el filtro JSON si existe). Sin
`--outgoing` la salida sigue siendo los enlaces entrantes `[{from, level, filter?}]`.
`--outgoing` es sólo local: con `--host` la CLI sale con código 1 y `E_USAGE` ("outgoing
links are local only"). Quitar un enlace saliente es el unlink existente en el destino:
`room links <destino> --source-room <sala>`.

### Adjuntos en entradas

`room post|propose|decide --attachments-file <ruta>` lee un array JSON de `Attachment`
(`{type:"file"|"snippet"|"context", name, content, language?, sha256?}`); `--text` sigue
siendo obligatorio. Validación (mismos topes que el broker): máximo 5 adjuntos, `content`
≤ 64 KiB (65536 bytes UTF-8) cada uno, total ≤ 200 KiB (204800 bytes), `name` 1–200
caracteres, `language` ≤ 64 caracteres, `sha256` 64 hex. Fichero/JSON/forma inválidos
salen con código 1 y `{ok:false, code:"E_ROOM_INVALID", error}` antes de enviar nada. Con
`--host` sale con código 1 y `E_USAGE` ("attachments are not supported in federated rooms
yet"). La entrada guardada lleva `attachments` en `room_read` y en el `entry` del ack JSON.

### Helper de gateway del daemon: `room gateway-apply` (F5)

Un daemon del host sin sesión Pi puede actuar como gateway de la sala ejecutando un sobre
contra el broker local con el mismo parser, tabla de ops/niveles, `onBehalfOf` y rechazos
que usa el gateway de la extensión Pi:

```bash
gentle-intercom room gateway-apply --remote-participant <sessionId>@fed:<fp8> \
  --name <operador-gateway> [--envelope-file <ruta>]
# entrada: un sobre de sala JSON por stdin (o --envelope-file); sin prefijo ni texto
# --remote-participant es atajo de --from-session <id> --fingerprint <fp8>
# --name por defecto: GENTLE_INTERCOM_OPERATOR_NAME o "companion"
```

`--name` es la sesión del broker que actúa como gateway; debe ser `admin` de la ACL de la
sala, y la identidad remota es `<from-session>@fed:<fp8>` del prefijo verificado por el
daemon. La salida por stdout es siempre un objeto JSON (no hace falta `--json`):

- salida 0: `{"ok":true,"result":{gentleIntercomRoom:1,"kind":"result","room":...,"requestId":...,"ok":true|false,...},"replicates":[{"participant":"<id>@fed:<fp8>","envelope":{gentleIntercomRoom:1,"kind":"replicate","room":...,"entryResult":...}}]}`
  — `result` es el sobre de resultado que se devuelve al solicitante (`ok:false` interno
  con `code`/`reason` es un rechazo de sala, sigue siendo resultado); `replicates` lista a
  los demás participantes federados de la ACL tras escribir una entrada, cada uno con su
  sobre `replicate` listo (vacío si no aplica).
- salida 1: `{"ok":false,"code":"...","error":"..."}` — nada que devolver. Códigos:
  `E_NOT_ROOM_ENVELOPE` (la entrada no es un sobre de sala; va al inbox normal),
  `E_ROOM_INVALID` (sobre malformado, no es `request`, o entrada ilegible), `E_USAGE`,
  `E_ROOM_UNSUPPORTED` (broker sin salas), `E_CONNECTION`.

La réplica y la respuesta son transporte del daemon: envía `result` a
`<from-session>@fed:<fp8>` y cada `replicates[].envelope` a su `participant`, desde la
sesión gateway. Las respuestas no entregadas van a la cola propia del daemon; el
`rooms-outbox` de intercom es para peticiones salientes de un miembro, no para respuestas
de gateway.
