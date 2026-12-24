---
okf_version: "0.2"
type: Guide
title: "gentle-intercom: ejemplos de uso y prueba del canal"
description: "Ejemplos listos para copiar de gentle-intercom desde un agente Pi, desde un host MCP y desde la CLI, más una receta para probar el canal de extremo a extremo."
tags: [intercom, usage, examples, mcp, cli, guide]
status: current
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-23T10:00:00+01:00"
sources:
  - "gentle-intercom README.md (acciones de la herramienta, flags de CLI, sección de hosts MCP)"
  - "src/index.ts (acciones de la herramienta intercom, comandos gi-*)"
  - "src/mcp.ts (seis herramientas MCP) y src/cli.ts (comandos de la CLI)"
---

# Usar `gentle-intercom`: ejemplos y prueba del canal

> English: [usage-examples.md](./usage-examples.md)

Tres puertas, un canal: la extensión Pi (herramienta `intercom` y comandos
`gi-*`), el servidor MCP por stdio para hosts no-Pi (herramientas `intercom_*`)
y la CLI `gentle-intercom`. Las tres hablan el mismo protocolo de broker, así
que un mensaje enviado desde cualquiera de ellas llega a las mismas sesiones.

## 1. Desde un agente Pi (herramienta `intercom`)

El agente llama a `intercom` con una `action`:

```ts
intercom({ action: "list" })                       // roster: sesiones, id, cwd, estado
intercom({ action: "list-cwd" })                   // solo peers del mismo directorio
intercom({ action: "status" })                     // conexión, id de sesión, sesiones activas
intercom({ action: "send", to: "worker", message: "Task-3: añade reintentos a src/api/client.ts. Pregunta si algo no está claro." })
intercom({ action: "ask", to: "planner", message: "¿Reintentos solo en idempotentes? ¿Máximo y backoff?" })
intercom({ action: "pending" })                    // preguntas que te esperan: remitente, id, edad, preview
intercom({ action: "reply", message: "Solo GET/PUT/DELETE; máximo 3 con backoff exponencial." })
intercom({ action: "cancel", messageId: "…" })     // retira un mensaje tuyo antes de entregarlo
intercom({ action: "handover", to: "worker", message: "sigue con el schema" })
```

- `ask` espera hasta 30 s (`GENTLE_INTERCOM_ASK_WAIT_MS`) y devuelve la respuesta
  en el mismo turno; si no llega devuelve `pending: true` y la pregunta queda
  abierta (la respuesta tardía llega como mensaje normal). El broker la mantiene
  respondible hasta 10 min (`GENTLE_INTERCOM_ASK_TIMEOUT_MS`).
- `reply` sin `to` responde a la pregunta del turno actual; con varias pendientes,
  pasa `to` o `replyTo`.
- El receptor ve el mensaje como mensaje de chat con la pista
  `intercom({ action: "reply", message: "..." })`.
- Adjuntos: `attachments: [{ type: "snippet", name: "auth.ts", language: "typescript", content: "…" }]`
  (existen los tipos `file`, `snippet` y `context`).
- Comandos: `/gi-alias <nombre>` nombra la sesión para que los peers puedan
  dirigirse a ella, `/gi-intercom` abre el overlay (también `Alt+M`),
  `/gi-intercom-id` inserta el objetivo estable de esta sesión,
  `/gi-intercom-pool <nombre>` cambia de pool y `/gi-handover` mueve el trabajo a
  otra sesión.

## 2. Desde un agente no-Pi (herramientas MCP)

El servidor MCP expone seis herramientas; el modelo del host las llama como
cualquier otra herramienta:

```jsonc
intercom_list    {}
intercom_status  {}
intercom_pending { "peek": true }                      // leer la cola sin vaciarla
intercom_send    { "to": "worker", "message": "revisa el PR 12" }
intercom_ask     { "to": "planner", "message": "¿qué versión de API?", "timeoutMs": 30000 }
intercom_reply   { "replyTo": "<id de pending>", "message": "la respuesta" }
```

**No hay wake**: un host MCP no se interrumpe. Los mensajes entrantes se encolan
en el servidor y el agente del host los ve cuando llama a `intercom_pending` (pide
que lo haga al empezar sus turnos). Dirige a una sesión por su **nombre completo
del roster** (incluye la descripción, p. ej. `/LABY: Laboratorio`) o por id de
sesión; el alias corto no basta.

## 2b. Salas (multiagente, persistentes)

```ts
intercom({ action: "room", op: "list" })
intercom({ action: "room", op: "join", room: "design" })             // la crea contigo como admin
intercom({ action: "room", op: "grant", room: "design", participant: "worker", level: "comment" })
intercom({ action: "room", op: "post", room: "design", message: "Propongo A porque…" })
intercom({ action: "room", op: "propose", room: "design", topic: "codec", message: "usar A" })
intercom({ action: "room", op: "decide", room: "design", topic: "codec", message: "adoptamos A", replyTo: "<id propuesta>", basis: ["<id argumento>"] })
intercom({ action: "room", op: "read", room: "design", since: 0 })
```

Atribución en las entradas: `gentle-intercom room post design --text "…" --via-device movil-ricardo --via-label Ricardo`
(entrada `via: {device, label}`; omitida en consola).

MCP (`intercom_room`): `{ "op": "join", "room": "design" }`, `{ "op": "post", "room": "design", "message": "…" }`,
`{ "op": "read", "room": "design", "since": 0 }`. CLI: `gentle-intercom room join design`,
`gentle-intercom room post design --text "…"`, `gentle-intercom room read design --since 0`.

Sala federada: pasa `host: "<gatewaySessionId>@fed:<fingerprint>"` (p. ej. `human@fed:6f6285b6`) en
`join`/`post`/`propose`/`decide`/`read`. Host caído: una sala nueva falla (`room_host_offline`); un
post a una sala existente se encola (`queued: true`) y se avisa al operador — `room outbox` lo lista,
`room flush` reintenta.

Para daemons/hosts que usan la CLI: ver [rooms-cli-contract_es-ES.md](rooms-cli-contract_es-ES.md).

Fan-out: propuestas y decisiones llegan a todos los participantes de la sala; los mensajes de un hilo de propuesta a los participantes de la propuesta (replyTo/basis/topic); los clientes conectados con `rooms-v1` reciben `room_entry` y los offline un aviso inbox (`room-notice:<room>:<entryId>`, se lee con `inbox`/`intercom_pending`/`room read`).

`room acl` y `room grant` resuelven cada participante contra el roster vivo (`resolved: {status, name?, sessionId?}` en JSON; texto tipo `(connected as "bob")`) y `grant` añade un `warning` no bloqueante si ningún participante conectado casa.

### Salas como interlocutoras y overlay

```ts
intercom({ action: "room", op: "link", room: "destino", sourceRoom: "origen", level: "decide", kinds: ["decision"], topics: ["codec"] })
intercom({ action: "room", op: "links", room: "destino" })
intercom({ action: "room", op: "unlink", room: "destino", sourceRoom: "origen" })
```

Las entradas reenviadas conservan su id (dedupe), llevan `origin` y paran tras 4 saltos. CLI:
`gentle-intercom room link destino --source-room origen --level decide`. En la TUI, `/gi-rooms`
abre el overlay de salas: `n` en la lista une o crea una sala (el primer join la crea, creador
admin); Enter abre la sala seleccionada; texto plano publica un mensaje, `p: tema | texto`
propone, `d: tema | texto` adopta una decisión y `leave` sale de la sala; como admin de la sala,
`g: participante nivel` concede, `x: participante` revoca y `acl` muestra u oculta el panel de ACL.
Todas las ops `room` de la CLI aceptan `--name <operador>` (por defecto `human`).

```
╭──────────────────────────────────────────────────────────────────────────────────────╮
│ Rooms                                                                                │
│ ↑/↓ select • Enter open • Esc close                                                  │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ > #design (3 members, last seq 4)                                                    │
│   #ops (1 member, last seq 0)                                                        │
╰──────────────────────────────────────────────────────────────────────────────────────╯

╭──────────────────────────────────────────────────────────────────────────────────────╮
│ #design                                                                              │
│ ↑/↓ scroll • Esc back • Enter send • p: topic | text proposes • d: decides           │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ #1 [message] alice: propongo partir el codec en dos capas                            │
│ #2 [proposal] bob (topic: codec): usar framing v1 con sobre JSON                     │
│ #3 [message] carol (via #ops): en ops ya lo usamos así                               │
│ #4 [decision] alice (topic: codec; replyTo: p1; basis: m1,p1): adoptamos el sobre    │
│ JSON                                                                                 │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ > p: codec | adoptamos el sobre JSON                                                 │
╰──────────────────────────────────────────────────────────────────────────────────────╯
```

## 3. Desde la shell (CLI)

```bash
gentle-intercom list
gentle-intercom send --to worker --text "build roto en src/api"
gentle-intercom send --to worker --text "pausado el job nocturno, sin respuesta" --no-wake
gentle-intercom ask  --to planner --text "¿qué versión de API?" --timeout-ms 180000
gentle-intercom list --json

# el humano participa en el canal como su propia sesión ("human")
gentle-intercom inbox
gentle-intercom tail
gentle-intercom reply --to <name|session-id> --id <message-id> --text "la respuesta"
```

Códigos de salida: `0` éxito, `1` fallo de uso/conexión/entrega, `2` timeout del ask.

## 4. Probar el canal de extremo a extremo

1. **Roster** — desde el host MCP llama a `intercom_list` (o `gentle-intercom list`
   en la shell): debe listar las sesiones Pi vivas, p. ej.
   `/LABY: Laboratorio (01a20385…)`.
2. **MCP → Pi** — desde el host, `intercom_send` al nombre completo o al id con
   «hola desde el host». El mensaje aparece en la sesión Pi.
3. **Pi → MCP** — en la sesión Pi responde con
   `intercom({ action: "reply", message: "recibido" })`. En el host,
   `intercom_pending` devuelve la respuesta (si era un `intercom_ask` respondido
   dentro de `timeoutMs`, puede llegar directamente como resultado de la herramienta).
4. **MCP ask → Pi** — `intercom_ask` desde el host a la sesión Pi; contesta con
   `reply`. Si nadie contesta en `timeoutMs`, el host recibe pending y lee la
   respuesta luego con `intercom_pending`.
5. **Pi ask → MCP** — `intercom({ action: "ask", to: "opencode-worker", message: "¿sigues ahí?" })`;
   el host lo ve con `intercom_pending` y responde con `intercom_reply` usando el
   `replyTo` de ese mensaje.
6. **Ping desde shell** — `gentle-intercom ask --to <sesión> --text "ping" --timeout-ms 60000`
   imprime la respuesta y sale con `0` (`2` si hay timeout).

## 5. Fallos típicos al probar

- **«Session not found»** — se usó el alias corto; dirige por el nombre completo
  del roster (que incluye la descripción) o por id de sesión.
- **No se ve a nadie / roster vacío** — el `PI_CODING_AGENT_DIR` del servidor MCP
  no coincide con el de las sesiones Pi, así que arrancó otro broker.
- **«Not delivered … Receiver did not confirm receipt within 5000ms»** con el
  receptor ocupado en una llamada de herramienta — el broker sí entregó y el
  mensaje llega segundos después; es la ventana de acuse de 5 s del envío, no un
  fallo.
- **`ask` no recibe respuesta** — el receptor está ocupado, o es un host MCP cuyo
  agente no llama a `intercom_pending` en su bucle; usa `send` o `pending`.

## Arrancar el broker cuando no hay sesiones vivas

El broker se apaga 5 segundos después de que se desconecta la última sesión. Los scripts
y daemons en un host sin sesiones Pi vivas (p. ej. un daemon companion que sirve
`/api/rooms`) pueden arrancarlo bajo demanda con el mismo spawner y configuración que la
extensión:

```bash
gentle-intercom ensure-broker --json [--timeout-ms <n>]
# {"ok":true} salida 0; si falla {"ok":false,"code":"E_TIMEOUT"|"E_CONNECTION","error":"..."} salida 1
# no registra sesión, así que el broker sigue ocioso justo después

gentle-intercom room acl design --ensure-broker --json
# --ensure-broker vale en list, send, ask, inbox, tail, reply y room:
# asegura el broker antes de conectar (timeout por defecto 5000 ms)
```

Para mantener el broker vivo entre peticiones bajo demanda, define
`GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS` (milisegundos entero >= 1000, por defecto
`5000`) en el entorno de la llamada que lo arranca; el broker lanzado lo hereda. Un broker
ya vivo conserva su propio valor (p. ej. los 5 s por defecto si lo arrancó una extensión Pi).

### Salas federadas desde un daemon (sin sesión Pi en esta máquina)

```bash
# La sala del host concede el origen remoto y una sesión Pi gateway debe ser admin allí:
#   room grant <room> --participant companion@fed:<fp8-de-esta-máquina> --level comment
gentle-intercom room list --host gw-session@fed:<fp8-del-host> --as companion --json
gentle-intercom room read design --host gw-session@fed:<fp8-del-host> --as companion --json
gentle-intercom room post design --host gw-session@fed:<fp8-del-host> --as companion --text "hola" --json
gentle-intercom room acl design --host gw-session@fed:<fp8-del-host> --as companion --json
```
Este camino usa el daemon companion como transporte e inbox federados (`POST
/api/federation/inbox`); el daemon necesita una sesión virtual configurada
(`intercomFederatedSession`, por defecto `companion`) y el gateway en `intercomGateways`.
Las escrituras offline se encolan en el outbox (`room outbox --json`, `room flush`).
