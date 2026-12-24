---
okf_version: "0.2"
type: plan
title: "Diseño — salas de agentes (rooms) en gentle-intercom"
description: "Salas multiagente persistentes y consultables: la sala como sesión virtual #nombre con log append-only de mensajes y decisiones, capacidad aditiva v1 rooms-v1 y federación por relay del dueño."
tags: [intercom, rooms, salas, diseno, plan, federacion]
status: current
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-23T13:30:00+01:00"
sources:
  - "Requisito de Ricardo (2026-12-23): salas multiagente, comunicación perdurable y consultable, restringida a intercom y decisiones"
  - "gentle-intercom @ a430d74 (main, 0.20.9): protocolo v1, features, extensión, MCP, CLI, federación"
  - "Análisis de pi-messenger @ a704e72 (odd/plans/pi-messenger-integracion.md)"
language: es-ES
---

# Salas de agentes (`rooms`) para `gentle-intercom`: diseño

> Requisito de Ricardo: poder disponer de **salas** multiagente (no solo 1↔1) en las que
> la comunicación **perdure** y se pueda **consultar y revisar**. Su imagen: una **sesión
> compartida** por todos los participantes, restringida a las comunicaciones de intercom y,
> en su caso, a las **decisiones** adoptadas. Diseño propuesto; sin implementar.

## 0. Resumen

Una sala es una **sesión virtual y persistente** del broker: se llama `#nombre`, aparece en
el roster como una sesión más (sin proceso Pi ni modelo detrás), tiene un **log append-only**
en disco con número de secuencia y unos **miembros** que la siguen. Publicar añade una
entrada (`message` o `decision`); cualquier miembro (o quien se una) puede leer el histórico
desde un cursor. Es una capacidad **aditiva de v1** (`rooms-v1`) con la misma puerta por
capacidad que `ask-defer-v1`, y la federación se añade después con un modelo de **dueño +
relay** que reutiliza el transporte y la confianza del companion.

## 1. Modelo

- **Sala**: nombre (`design`, `#design` en el roster), scope/pool (como las sesiones), lista
  de miembros, log `rooms/<sala>.jsonl` bajo `<intercomDir>/` (propiedad del broker;
  sobrevive reinicio) con `seq` monotónico por sala.
- **Entrada** (inmutable): `{ seq, id, room, kind: "message" | "decision", from: { id, name },
  ts, text, replyTo?, attachments?, topic? }`.
  - `message`: la conversación y el debate (argumentos), con adjuntos si se permiten y
    `replyTo` para enlazar con lo que responde o argumenta.
  - `proposal`: una decisión candidata puesta a debate; `topic` opcional.
  - `decision`: la decisión **adoptada** e inmutable; puede llevar `topic`, `replyTo` (la
    propuesta o el mensaje que la motiva), `basis: [entryIds]` con los mensajes del debate que
    la fundamentan, y `supersedes` si otra decisión posterior la reemplaza.
  Todo el debate queda en el log y es la **fundamentación** consultable de la decisión; no hay
  votación ni estado mutable: el estado de una propuesta se deriva de las decisiones que la
  referencian. Revisable con `room read`.
- **Participantes**: sesiones locales (cualquier sesión Pi), sesiones federadas
  (`<sessionId>@fed:<fingerprint>`), **operadores humanos** y otras **salas**. El operador
  humano ya existe en gentle-intercom: el cliente `operator` del CLI (`gentle-intercom inbox`,
  `tail`, `reply`) se registra como sesión nombre **`human`** e id estable **`human`**, y
  `send --to human` desde cualquier sesión llega al operador (`odd/tasks/operator-cli.md`
  S1–S3; `src/cli.ts` 405–415). El operador debe poder **nombrarse**: en federado puede haber
  varios operadores distintos (uno por máquina o persona). Hoy los comandos operator fuerzan
  `human`; el cambio (`--name`, por defecto `human`, id estable siguiendo al nombre) está
  pedido a SOFY. En salas, cada operador nombrado es un participante más y entra con
  `gentle-intercom room …`.
- **Permisos por sala (ACL)**: cada participante tiene un **nivel ordenado**
  `read < comment < propose < decide < admin` (jerarquía: cada nivel incluye los anteriores;
  cerrado por defecto: quien no está en la ACL no ve la sala). `read` = `room read` y recibir
  réplicas; `comment` = `post` (debate y argumentos); `propose` = añadir `proposal`;
  `decide` = adoptar `decision`; `admin` = además gestionar la ACL y los enlaces sala-sala. El
  creador es `admin`. Las publicaciones federadas se autorizan contra la ACL por la identidad
  federada del participante. El antiguo nivel `write` queda desglosado en estos cuatro niveles
  para poder establecer jerarquías (quien decide frente a quien solo propone o comenta).
- **Miembros**: se entra con `join` si la ACL lo concede y se sale con `leave`. Estar en una
  sala no reenvía el histórico como wake: `join` devuelve el `seq` actual y el histórico se lee
  con `read` (`since`, `limit`).
- **Roster**: `list` muestra las salas como `#nombre (miembros, último seq)` además de las
  sesiones; el filtro por pool se hereda.

## 2. Superficie para agentes y humanos

- **Pi (`intercom` tool)**: nueva acción `room` con `op`:
  `list | join | leave | post | propose | decide | read`.
  - `post { room, message, attachments?, replyTo?, noWake? }` → añade un `message` y avisa a
    los miembros.
  - `propose { room, topic, message }` → añade una `proposal` a debate.
  - `decide { room, topic, message, replyTo?, basis? }` → añade una `decision` adoptada que
    cita la propuesta y/o los mensajes que la fundamentan.
  - `read { room, since?, limit? }` → entradas en orden (revisar la sala y el debate).
  - `join`/`leave` gestionan la membresía; `list` enumera salas y último `seq`.
- **MCP**: una herramienta `intercom_room` con las mismas `op` (sin wake: el host lee con
  `read`), para que Claude Code/Codex/OpenCode puedan entrar en salas.
- **CLI**: `gentle-intercom room list|join|post|read|decide [--json]`; el operador (sesión
  `human`) puede leer y publicar como un participante más.
- **Wake**: una entrada nueva de sala avisa a los miembros conectados con la lógica de wake
  ya existente (`peerLevels`, `wake`, `noWake`); un `post` con `noWake` no despierta a nadie
  (informe), y quien no esté conectado se pone al día con `read since=<último seq visto>`.
- **Overlay de salas**: pestaña en `/gi-intercom` para listar salas, leer el log (mensajes,
  propuestas y decisiones), publicar, proponer y decidir. **El render se pospone** hasta que el
  plan esté más claro; el overlay sigue en el alcance.
- **Salas como interlocutoras**: una sala puede ser participante de otra sala (`#A` en `#B`):
  enlace con `direction`, `filter` (`kinds`, `topics` opcionales) y nivel de permiso (`read` o
  `write`) concedido por la sala destino. Las entradas reenviadas llevan procedencia (sala de
  origen + autor original), el mismo `id` (dedupe) y límite de saltos para que A↔B no se
  realimente.

## 3. Cable: `rooms-v1`, aditivo sobre v1

Igual que `ask-defer-v1`: el broker lo anuncia en `registered.features`; el cliente lo
anuncia en `register.features`; los frames nuevos solo se envían a clientes que lo anuncian;
un cliente nuevo contra un broker viejo mantiene el comportamiento actual (no ve salas).

- **Cliente → broker**: `room_join { room }`, `room_leave { room }`, `room_post { room, entryId,
  kind, text, replyTo?, topic?, attachments?, noWake? }`, `room_read { room, since?, limit? }`,
  `room_list {}`.
- **Broker → cliente**: `room_entry { room, entry }`, `room_read_result { room, entries,
  nextSeq }`, `room_list_result { rooms }`, `room_error { room, code, reason }`.
- **Orden y durabilidad**: el broker asigna `seq`, escribe la entrada en el JSONL (fsync /
  append) y solo entonces hace fan-out a los miembros; idempotencia por `entryId` (reintento
  de un cliente no duplica).
- Las entradas de sala no tocan el `replyWaiter` de `ask` ni el `pending`: son otro carril.
  Responder dentro de una sala se hace citando `replyTo` en otra entrada (no hay ask 1↔1 en
  la sala).

## 4. Federación (`gentle-companion`)

**F1 y F2 van en el mismo tirón**, y la misma implementación sirve para los dos escenarios:
salas solo locales y salas con sesiones federadas.

- **Solo locales**: el broker de la máquina es dueño del log; sin gateway ni mensajes federados.
- **Con federadas**: el log vive en el broker de la **máquina anfitriona**; una sesión
  **gateway** en esa máquina (elegida o dedicada) habla con las sesiones federadas. Un miembro
  remoto publica enviando un mensaje federado normal (`<sessionId>@fed:<fingerprint>`) con
  sobre `{ room, entryId, kind, text, replyTo?, topic?, basis? }` al gateway; el gateway
  autoriza contra la ACL (identidad federada), publica en la sala local (que asigna `seq` y
  persiste) y **replica** cada entrada a los miembros remotos con envíos federados; dedupe por
  `entryId`; el orden es el del broker anfitrión. `read` remoto = pedir el histórico al gateway
  por el mismo sobre (`kind: "read"`).
- **Sin gateway vivo** se distingue el caso:
  - **Sala nueva**: no hay sala todavía; crearla en federado necesita gateway vivo y falla con
    un error claro (`room_host_offline`), sin encolar nada.
  - **Continuación de una sala existente** (que «debería estar viva»): el envío se **encola en
    local** (persistente, en la máquina del miembro: p. ej. `<intercomDir>/rooms/pending/`),
    se **avisa** al remitente (`queued: true`, motivo `room_host_offline`) y se **pregunta cómo
    proceder en ese momento** (esperar a que vuelva el gateway, cancelar, o reenviar por otro
    canal), sin reintentos silenciosos indefinidos. **La pregunta se hace por los dos lados**:
    en el **resultado de la herramienta** para el agente que publica, y como **notificación al
    operador** de la situación (para que pueda poner medios o indicar cómo proceder).
  - **Relevo a otro gateway** (failover): objetivo futuro, fuera del alcance actual.
- Autorización y transporte: los del companion (fingerprint, túnel, niveles); no se inventa un
  canal nuevo. Alternativa descartada: un canal broadcast propio en el companion.

## 5. Por qué no es `pi-messenger`

El `broadcast` de pi-messenger es efímero (escribe en inbox ajenas y el receptor **borra** el
fichero al leerlo), sin histórico ni decisiones; su feed es de actividad, no de conversación.
Su overlay de chat es la única idea aprovechable. No hay transporte que reutilizar (ver
`odd/plans/pi-messenger-integracion.md`).

## 6. Coste y fases

| Fase | Qué | Coste orientativo |
|---|---|---|
| F1 + F2 (mismo tirón) | Broker (log, `rooms-v1`, fan-out, ACL), tool `intercom` acción `room`, `intercom_room` MCP, `gentle-intercom room` CLI (operador `human` incluido), federación con gateway + réplica + dedupe, docs y tests | ~1100–1600 líneas + tests |
| F3 | Overlay de salas, enlaces sala-sala con filtro y permisos, render de `read` | ~400–700 líneas + tests |

## 7. Decisiones (2026-12-23, fase de planificación)

1. **Naturaleza**: capacidad **nativa del broker** (`rooms-v1`, aditiva a v1 con la misma
   puerta por capacidad que `ask-defer-v1`). Descartada la extensión sobre el bus.
2. **API**: **acción `room` dedicada** en la herramienta `intercom` + `intercom_room` en MCP
   + `gentle-intercom room` en CLI, con la sala visible en el roster como `#nombre`. Descartado
   `send` a `#sala`.
3. **Entradas flexibles**: el log guarda el **debate** (`message`, `proposal`, `decision`),
   no solo decisiones; el debate es la fundamentación consultable de la decisión adoptada
   (`decision` con `basis`/`replyTo`/`topic`, `supersedes` opcional). Sin votación ni estado
   mutable.
4. **Wake** por defecto en `post`: sí, con las compuertas actuales (`peerLevels`, `wake`,
   `noWake`).
5. **Federación y local en el mismo tirón** (F1+F2), cubriendo los dos escenarios: solo
   sesiones locales y sesiones federadas.
6. **Permisos**: **aprobados** (2026-12-23) — ACL por sala con niveles ordenados `read <
   comment < propose < decide < admin` (jerarquía; `write` desglosado), cerrado por defecto,
   creador `admin`, asignables a sesión local, sesión federada, operador nombrado u otra sala.
7. **Operadores nombrados como participantes**: **aprobado** — `human` por defecto y
   `--name` para nombrar operadores (pedido a SOFY); cada uno con su nivel en la ACL.
8. **Overlay de salas**: **aprobada la propuesta** cuando el plan esté definido (pestaña en
   `/gi-intercom`, incluida la **sala como interlocutora** con enlaces sala-sala con filtro y
   permisos); el render se concreta entonces.
9. **Sin gateway vivo**: **aprobado** — distinguir sala nueva (falla con error claro, sin
   encolar) de continuación de una sala existente (encolar en local, avisar al remitente y
   preguntar cómo proceder en ese momento, sin reintentos silenciosos perpetuos). La pregunta
   se hace **por los dos lados**: resultado de la herramienta para el agente que publica y
   notificación al operador de la situación.
10. **Relevo a otro gateway**: objetivo futuro; se verá más adelante, fuera del alcance actual.
11. **Alcance ahora**: **solo diseño**; no se implementa nada hasta nueva orden. F1+F2 y F3
    quedan como plan. Detalle pendiente para cuando se implemente: render del overlay.
## 8. Implementación (2026-12-23)

Implementado en la rama `feat/rooms` (commits `20b7587` núcleo+tool+MCP+CLI, `b75b8eb` federación;
merge con la identidad de operador de SOFY `c82a114`). Detalles resueltos al implementar:

- Ficheros: `<intercomDir>/rooms/<scope>/<sala>.jsonl` + `<sala>.acl.json`; espejo remoto
  `rooms-remote.json`; cola local `rooms-outbox/<sala>.jsonl`.
- Operaciones extra de gestión: `acl`, `grant`, `revoke`, `outbox`, `flush`.
- Gateway: dirección `<gatewaySessionId>@fed:<fingerprint>` en el parámetro `host` de la acción
  `room`; sobre `{"gentleIntercomRoom":1,...}` en un mensaje federado; identidad autorizada =
  `<sessionId>@fed:<fp8>` del prefijo del daemon; el gateway publica con `onBehalfOf` (solo admin),
  replica con `kind:"replicate"` y responde con `kind:"result"`.
- Sin gateway: sala nueva → `room_host_offline`; continuación → cola local + `queued: true` +
  aviso al operador (`human` o nombrado) + opciones en el resultado (`outbox`/`flush`).
- F3 implementado (overlay `/gi-rooms` y enlaces sala-a-sala con nivel/filtro/procedencia/límite de 4 saltos). El failover de gateway sigue como objetivo futuro.
