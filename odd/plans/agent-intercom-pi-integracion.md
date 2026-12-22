---
okf_version: "0.2"
type: plan
title: "Análisis — integración con agent-intercom-pi (dataforxyz)"
description: "Qué es agent-intercom-pi, qué protocolo y transporte usa, cómo se compara con gentle-intercom, y las vías realistas de integración con coste y recomendación."
tags: [intercom, integracion, cross-harness, protocolo, plan, analisis]
status: proposed
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-22T12:05:54+01:00"
sources:
  - "dataforxyz/agent-intercom-pi @ 62ba698 (v0.10.0)"
  - "ctliz/agent-intercom-pi @ 752d411 (v0.14.5, fork con Grok/AGY)"
  - "gentle-intercom @ 4afbc7f (árbol con la reorganización a src/ en staging)"
language: es-ES
---

# Integración con `agent-intercom-pi`: análisis y vías

> Lectura y análisis, **sin implementar y sin tocar código**. Las referencias al repo
> upstream son relativas a la raíz de `dataforxyz/agent-intercom-pi` en el commit
> `62ba698`; a `ctliz/agent-intercom-pi` en `752d411`; las de `gentle-intercom` son
> del árbol de trabajo actual (con la reorganización `src/` aún sin commitear).

## 0. Resumen en tres frases

1. **Es el mismo linaje**: los dos vienen de `pi-intercom` de Nico Bailon. `gentle-intercom`
   conserva el **nombre** de protocolo `pi-intercom` pero en **versión 1**; el original de
   dataforxyz está en **versión 3** y el fork de ctliz en **versión 4**.
2. **No son compatibles hoy**, y no es solo por el número: upstream **verifica las formas
   exactas** (health con `endpoint` y contrato `remoteAccess`; `registered` con
   `{type, sessionId, protocol, version}`; registro con claves exactas). Nuestro broker no
   comprueba versión y emite un `registered` con otra forma (`{type, sessionId, features}`).
3. **La vía realista es un cliente v3 en nuestro lado** (nuestra extensión abriendo una
   segunda conexión a su broker), o un **puente** que lo encapsule. Que ellos entren por
   nuestro broker es la opción más cara; la coexistencia ya funciona por diseño.

## 1. Qué es `dataforxyz/agent-intercom-pi`

**Mensajería entre agentes en la misma máquina, independiente del host.** Lo dicen sus
propias palabras: *"a cross-harness, same-machine messaging system for coding agents"*
(`README.md:7`). El repo es el adaptador nativo de Pi; los otros hosts son repos hermanos
(`README.md:11-14`):

| Host | Repo |
|---|---|
| Pi | `agent-intercom-pi` (este) |
| Codex | `agent-intercom-codex` — MCP + wakeable-worker |
| Claude Code | `agent-intercom-claude` — MCP + wakeable-worker |
| OpenCode | `agent-intercom-opencode` — adaptador nativo |
| Ciclo de flota | `agent-intercom-orchestrator` |

Nació del `pi-intercom` original de Nico Bailon (`README.md:19`). Los adaptadores
comparten *el mismo broker y directorio de runtime* (`README.md:74`); en Codex/Claude los
shortcuts los pone un wrapper (`coi`, `cci`/`ccim`) porque esos hosts no los traen
(`README.md:110-115`).

### Transporte y protocolo

- **Broker local** como proceso TypeScript suelto; se auto-arranca al primer cliente y se
  apaga 5 s después del último (`README.md:543`, `README.md:569`).
- **Socket/pipe local** (Unix socket en Linux/macOS, named pipe en Windows; TCP en
  localhost solo como escape hatch para Windows, `README.md:571-575`).
- **Framing**: 4 bytes big-endian de longitud + JSON (`README.md:545`; código en
  `broker/framing.ts:4-19`).
- **Protocolo** `pi-intercom` **v3** (`broker/paths.ts:8-9`). **Igualdad estricta** en el
  registro: si `protocol`/`version` no coinciden, el broker responde `PROTOCOL_MISMATCH` y
  cierra (`broker/broker.ts:555-561`).
- **Cliente y servidor son igual de estrictos**: su cliente exige `version === 3` en el
  `health_ok` (`broker/spawn.ts:108`), y además exige en la misma respuesta
  `endpoint === "local"` y el contrato `remoteAccess` (`broker/spawn.ts:103-115`); y
  `registered` con las claves exactas `{type, sessionId, protocol, version}`
  (`broker/registration.ts:135-154`, comprobado en `broker/client.ts:451`).
- **Registro**: el frame `register` solo admite `{type, protocol, version, session}` más
  tres opcionales (`broker/registration.ts:115-132`), y `session` tiene claves tipadas con
  `isExactPlainDataRecord` (`broker/registration.ts:65-101`).
- **Flujo de entrega**: ack al escribir en el inbox durable del receptor (`inbox/<hash>.json`),
  delivery "at least once" a través de reconexiones/reloads, ventana de crash estrecha
  documentada (`README.md:547`).
- Tipos de mensaje del broker: `register`, `send`, `list`, `presence`, `unregister`,
  `message_received`/`message_rejected`, `cancel_ask`/`defer_ask`, y respuestas
  `delivery_accepted`, `delivered`, `delivery_failed`, `registered`, `session_joined`,
  `session_left`, `sessions`, `health_ok`, `error`, `ask_*` (`broker/broker.ts`, grep de
  `case`/`type:`).
- **Sin red**: "Same machine only — Uses local sockets/pipes, no network support"
  (`README.md:617`). (Hay registro de acceso remoto/principals en el código —
  `broker/access-registry.ts` — pero el README declara el límite.)

### Identidad

- **Session ID** (UUID) es la clave de direccionamiento; los nombres pueden duplicarse y
  un envío a nombre ambiguo **falla**; en flujos sensibles hay que usar el id estable
  (`README.md:549`).
- **Frontera de confianza = mismo UID**, no criptográfica; `trustedLocal` lo asigna el
  broker, `peerUid` queda sin definir salvo que el runtime lo exponga (`README.md:549`).
- `runtimeInstanceId` efímero por runtime para evitar peleas de reconexión;
  `SESSION_ID_IN_USE` si otro runtime vivo reclama un id (`README.md:549`).

### Instalación y configuración

- `pi install npm:@dataforxyz/agent-intercom-pi` (`README.md:46`); variante git fijada
  `pi install git:github.com/dataforxyz/agent-intercom-pi@v0.9.1` (`README.md:51`).
- El companion `agent-intercom-orchestrator` se instala aparte (`README.md:57-60`).
- Runtime en `~/.pi/agent/intercom/` o `$PI_CODING_AGENT_DIR/intercom/`:
  `broker.sock`, `broker.pid`, `broker.owner`, `broker.spawn.lock`, `inbox/`, `outbox/`,
  `config.json`, `broker-asks.json`, etc. (`README.md:553-566`; `broker/paths.ts:40-42`).
- Herramientas (Pi): **siete** enfocadas — `intercom_send`, `intercom_ask`,
  `intercom_reply`, `intercom_team`, `intercom_list`, `intercom_pending`,
  `intercom_status` (`README.md:132`); en otros hosts las operaciones MCP equivalentes
  (`ctliz/README.md:101`).

### Licencia y mantenimiento

- **AGPL-3.0-or-later** (`package.json:3`), migrado desde MIT el **2026-07-14**
  (`LICENSE_TRANSITION.md:1-12`): último commit MIT `6fc13f7` (tag `mit-final`), primer
  commit AGPL `696a2f3`, primera release AGPL `v0.8.0`.
- Actividad (API de GitHub, 2026-12-22): `agent-intercom-pi` último push **2026-10-06**
  (3 stars); `codex` 2026-09-07; `claude` 2026-08-21; `opencode` 2026-09-04. Versión del
  paquete **0.10.0** (`package.json:2-3`).
- **Nota de licencia para la integración**: nuestro repo es **AGPL-3.0-only**
  (`package.json:31`); upstream es **AGPL-3.0-or-later**. Hablar por el socket no crea
  obra derivada; copiar código de upstream a nuestro repo sí requiere reconciliar
  `only` vs `or-later`. Preferible implementar el protocolo sin copiar su código.

## 2. El fork de ctliz (lo que añade)

Ricardo lo resumió así y el árbol lo confirma: `ctliz/agent-intercom-pi` (v0.14.5,
2026-11-01) añade **Grok Build** y **AGY (Antigravity)** como pares de primera clase:

- `README.md:7,16-17,92-99`: adaptadores Grok Build y AGY, empaquetados como MCP
  (`@ctliz/agent-intercom-grok`, `@ctliz/agent-intercom-agy`), operaciones MCP
  `intercom_whoami`, `intercom_list`, `intercom_send`, `intercom_ask`, `intercom_reply`,
  `intercom_pending`, `intercom_status`, `intercom_team`, `intercom_join`,
  `intercom_set_summary` (`README.md:101`).
- **Protocolo v4** (`broker/paths.ts:9`): routing por scope vía
  `AGENT_INTERCOM_SCOPE_ID` (`README.md:128-130`); `intercom_list` es same-scope, el
  cruce de scope solo por session ID exacto (`README.md:720`).
- También AGPL (`gh api`: AGPL-3.0), 1 star.

**Consecuencia**: v3 (dataforxyz) y v4 (ctliz) tampoco se hablan entre sí (igualdad
estricta de versión en el registro). Si se quiere cubrir Grok/AGY también, el cliente a
implementar sería v4 — o los dos.

## 3. Qué es `gentle-intercom` hoy (lo que habría que tocar)

- **Mismo origen**: derivación de `pi-intercom` de Nico Bailon bajo MIT, con el aviso
  conservado en `LICENSE-MIT` (`README.md:56`, `README.md:124`).
- **Protocolo**: nombre **`pi-intercom`**, versión **1** (`src/broker/paths.ts:9-10`;
  la constante está duplicada en `src/broker/capabilities.ts:19`).
- **Directorio de estado separado a propósito**: `<agentDir>/gentle-intercom`
  (`src/broker/paths.ts:52-62`), y el `agentDir` por defecto es `~/.gentle-shell/agent`
  (`src/broker/paths.ts:28-48`). El comentario dice explícitamente que *el nombre de
  protocolo sigue siendo "pi-intercom" en el cable: los dos hablan el mismo protocolo, y
  eso no es lo que choca — solo el estado es separado*. Es decir: **la coexistencia de
  los dos brokers en la misma máquina ya está prevista**.
- **Broker** (`src/broker/broker.ts`): mismo framing de 4 bytes + JSON
  (`src/broker/framing.ts`), pero en el `register` **no comprueba `protocol`/`version`**
  (`src/broker/broker.ts:516-520` valida solo `isSessionRegistration(session)`), y su
  `registered` es `{type, sessionId, features}` (`src/broker/broker.ts:615-618`), **no**
  `{type, sessionId, protocol, version}`.
- **Lo que sólo tiene `gentle-intercom`**: niveles de peer (`peerLevels`: `read` por
  defecto, `src/broker/peer-levels.ts:29`), capacidades negociadas y decisión de `wake`
  (`src/broker/capabilities.ts:68`, `src/broker/wake.ts:79`), federación entre máquinas
  a través de gentle-companion por HTTP (`src/federated-transport.ts:5-10`, `:339`,
  `:360-369`), bus de extensiones (`extension_message`, `extension_state`), una sola
  herramienta `intercom` con acciones en vez de siete.
- **Licencia**: `AGPL-3.0-only` (`package.json:31`) + `LICENSE-MIT` por el origen.

## 4. Comparación, lado a lado

| Aspecto | `dataforxyz/agent-intercom-pi` | `gentle-intercom` |
|---|---|---|
| Origen | `pi-intercom` (Nico Bailon) | `pi-intercom` (Nico Bailon) — mismo |
| Hosts | Pi + Codex, Claude Code, OpenCode (ctliz: + Grok Build, AGY) | Pi (federado con gentle-companion) |
| Protocolo | `pi-intercom` **v3** (ctliz v4) | `pi-intercom` **v1** |
| Framing | 4-byte BE + JSON | 4-byte BE + JSON (igual) |
| Broker | socket local, auto-spawn, sale a los 5 s | socket local, broker en `gentle-intercom/` |
| Dirección de estado | `~/.pi/agent/intercom/` (o `$PI_CODING_AGENT_DIR/intercom`) | `~/.gentle-shell/agent/gentle-intercom/` (o `$PI_CODING_AGENT_DIR/gentle-intercom`) |
| Chequeo de versión | **estricto** en registro y cliente (`PROTOCOL_MISMATCH`, `version !== 3`) | broker no comprueba; cliente relajado en `health_ok` desde `200644f` |
| Identidad | sessionID (UUID), nombre opcional, mismo UID | igual + `peerLevels` y capacidades |
| Entrega | `delivery_accepted` + `delivered` + inbox durable | `delivered`/`delivery_failed` + `message_receipt` + inbox/mailbox |
| Red | misma máquina | federación HTTP por companion |
| Herramientas | 7 | 1 (`intercom`) + `contact_supervisor` |
| Licencia | AGPL-3.0-or-later | AGPL-3.0-only + LICENSE-MIT |

**Por qué no se hablan ya, verificado**:

1. Su broker rechaza nuestro registro (v1 ≠ v3) → `PROTOCOL_MISMATCH`
   (`broker/broker.ts:555-561`).
2. Su cliente rechaza nuestro `health_ok` (exige `version === 3`, `endpoint === "local"`,
   contrato `remoteAccess`; `broker/spawn.ts:99-115`) y nuestro `registered`
   (`broker/registration.ts:135-154`).
3. Nosotros no comprobamos su versión en el registro, pero su frame `register` y sus
   tipos de mensaje (`delivery_accepted`, `message_received`...) no coinciden con los
   nuestros; y su cliente exige formas exactas, así que «casi v3» falla cerrado.
4. Los directorios de estado son distintos (ya deliberadamente): sin puente, cada broker
   solo ve sus sesiones.

## 5. Vías de integración

### (a) Nuestra extensión habla su protocolo (participar en su broker)

**Qué es**: `gentle-intercom` añade un cliente v3 (módulo aparte) que se conecta además al
broker de dataforxyz (`~/.pi/agent/intercom/broker.sock`), registra la sesión y traduce
mensajes en ambos sentidos. Nuestras sesiones aparecen en su roster y viceversa.

- **Pros**: cubre de una vez a todos sus adaptadores (Codex, Claude Code, OpenCode); no
  se toca su código; conservamos nuestro broker, niveles de peer, wake y federación.
  El framing del lado nuestro ya es idéntico.
- **Contras**: hay que implementar el handshake y las formas estrictas de v3 (health con
  `endpoint`/`remoteAccess`, `register` exacto, `registered` exacto), el flujo de
  `delivery_accepted`/`delivered`, y mapear campos que ellos no tienen (`noWake`,
  `supersedes`, niveles de peer). Sus mensajes entrantes tendrían que pasar por nuestras
  compuertas (peer `read` por defecto → sin wake salvo configurar `write`). Doble roster
  y riesgo de dos identidades por sesión. Si además se quiere ctliz (v4), otro protocolo.
- **Coste**: medio-alto (300–600 líneas de cliente + tests; más el mapeo de semántica).

### (b) Que ellos entren por nuestro broker / CLI

**Qué es**: hacer que los adaptadores de dataforxyz se conecten a nuestro broker.
- **Pros**: nuestro broker sería el único hub; aplicarían nuestras reglas.
- **Contras**: **alto coste**: su cliente verifica `health_ok` (v3, `endpoint`,
  `remoteAccess`) y `registered` exacto; su broker y cliente esperan tipos de mensaje
  v3 (`delivery_accepted`, `message_received`, `ask_deferred`...) y formas exactas. Sería
  implementar el servidor v3 dentro de nuestro broker (o una fachada) y además convencer
  sus adaptadores de mirar en nuestro directorio (`intercom/` ≠ `gentle-intercom/`).
- **Coste**: alto.

### (c) Puente mínimo entre brokers

**Qué es**: un proceso suelto que abre un cliente v1 contra nuestro broker y un cliente
v3 contra el suyo y traduce. Opciones de dirección: una sesión «gateway» registrada en
ambos, o una sesión proxy por sesión ajena.
- **Pros**: no toca el interior de la extensión; se prueba y se retira por separado; el
  trabajo de v3 es el mismo que en (a) pero concentrado en un módulo.
- **Contras**: hay que resolver el direccionamiento (el gateway necesita saber a quién
  va; el proxy por sesión multiplica conexiones) y el ciclo de vida del proceso (nuestro
  broker se auto-arranca; el puente no). Una sesión gateway no aparece como session ID
  «real» para sus peers.
- **Coste**: medio (similar a (a) pero aislado).

### (d) Solo coexistencia

**Qué es**: nada. Cada broker en su directorio (`paths.ts:52-62` ya lo previó).
- **Pros**: coste cero, riesgo cero.
- **Contras**: sin interoperabilidad con Codex/Claude/OpenCode/Grok/AGY.

## 6. Recomendación

**Recomiendo (a) acotado, precedido de (c) como paso de validación.**

1. **Primero un cliente v3 mínimo** (o un puente de prueba) contra el broker de
   dataforxyz: `health` → `health_ok` (aceptando `endpoint`/`remoteAccess`),
   `register` con las claves exactas, recibir `message`, `send`, `list`. Eso valida el
   protocolo real con una sesión real de Codex/Claude sin tocar `index.ts`.
   Coste: 1–2 sesiones de trabajo.
2. **Si funciona, integrarlo en `gentle-intercom`** como conexión secundaria opcional
   (config `agentIntercom: true`), con los mensajes entrantes pasando por nuestras
   compuertas (`peerLevels` → `read` por defecto) y con el mapeo explícito de lo que no
   tiene equivalente (`noWake`/`supersedes` se pierden en su lado → declararlo).
3. **No** recomiendo (b) de entrada: es el mayor coste y nos obliga a emular su
   servidor v3 entero.
4. **No** hace falta decidir ahora (d) ni el fork de ctliz; pero si Ricardo quiere
   Grok/AGY, el cliente v4 es otro protocolo (scope routing) — no un ajuste de v3.

**Antes de codificar hay dos decisiones que no son mías**:

- **Licencia**: implementar el protocolo desde la especificación/observación sin copiar
  código de upstream evita el choque `AGPL-3.0-only` vs `AGPL-3.0-or-later`; si se
  copiase código de su cliente, hay que reconciliar licencias.
- **Alcance**: ¿basta dataforxyz (Pi/Codex/Claude/OpenCode, v3), o también el fork ctliz
  (Grok/AGY, v4)? Son dos clientes distintos.

## 7. Preguntas abiertas

- ¿Qué host es el objetivo inmediato? (Codex y Claude Code ya están en uso en el equipo;
  OpenCode/Grok/AGY pueden no serlo.)
- ¿Se acepta una sesión «proxy» en su roster (nombre del puente) o se quiere que cada
  sesión de `gentle-intercom` aparezca con su nombre real?
- ¿Se quiere que los mensajes cross-harness respeten `peerLevels` de nuestro lado (por
  defecto `read`, sin wake) o se pide una excepción de nivel para ellos?

## 8. Referencias de lo leído

**`dataforxyz/agent-intercom-pi` @ `62ba698`** (rutas relativas a su raíz):
- `README.md:7`, `:11-14`, `:19`, `:46-57`, `:74`, `:110-132`
- `README.md:543`, `:545`, `:547`, `:549`, `:553-566`, `:569`, `:617`
- `broker/paths.ts:8-9`, `:40-42`
- `broker/framing.ts:4-19`
- `broker/broker.ts:555-561`
- `broker/spawn.ts:99-115`
- `broker/client.ts:451`
- `broker/registration.ts:65-101`, `:115-132`, `:135-154`
- `LICENSE_TRANSITION.md:1-12`; `package.json:2-3`

**`ctliz/agent-intercom-pi` @ `752d411`**:
- `README.md:7`, `:16-17`, `:92-101`, `:128-130`, `:720`
- `broker/paths.ts:9`

**`gentle-intercom` @ `4afbc7f`** (árbol actual con el movimiento a `src/` en staging):
- `README.md:13`, `:25-31`, `:56`, `:124`
- `src/broker/paths.ts:9-10`, `:28-48`, `:52-62`
- `src/broker/capabilities.ts:19`, `:68`
- `src/broker/wake.ts:79`
- `src/broker/peer-levels.ts:29`
- `src/broker/framing.ts`
- `src/broker/broker.ts:516-520`, `:615-618`
- `src/federated-transport.ts:5-10`, `:339`, `:360-369`
- `package.json:31`

## 9. Dirección confirmada por Ricardo (2026-12-22)

> «La idea es poder adoptar esa intercomunicación con otros agentes pero sin tener que depender de
> esas extensiones, vamos, poder integrar esas funcionalidades en nuestra propia extensión.»

**Lo que cambia respecto a §6**: no es implementar su protocolo v3/v4 para hablar con sus
adaptadores, sino que **nuestro broker y nuestro protocolo v1 son el hub**, y nosotros ponemos
los adaptadores que hagan de puente para los otros hosts — igual que ellos ponen los suyos.

- **Sin dependencia de su familia**: ni `@dataforxyz/agent-intercom-*` ni `@ctliz/...`; tampoco
  su broker. Nuestra extensión conserva `peerLevels`, `wake`, capacidades y federación.
- **Qué hace falta tal cual**:
  1. **`gentle-intercom-mcp`** (servidor MCP stdio, en nuestro repo) para los hosts que hablan
     MCP: Claude Code y Codex (`dataforxyz` los empaqueta así), y Grok Build / AGY (ctliz los
     empaqueta como MCP, `ctliz/README.md:92-101`). Expone las acciones de `intercom`
     (`send`/`ask`/`reply`/`pending`/`status`/`list`) y se conecta a **nuestro** broker con
     nuestro protocolo v1, registrándose como sesión del host.
  2. **OpenCode**: su adaptador es un plugin nativo de OpenCode, no MCP
     (`agent-intercom-opencode/README.md:16,36`); sería un plugin propio análogo.
  3. **Wakeable workers** (lo que su `cci`/`claude-intercom-worker`/`codex` hacen): es la parte
     grande. Sin worker, un cliente MCP solo ve mensajes cuando el agente llama a
     `intercom_pending` (`agent-intercom-claude/README.md:52-57`); un worker que arranque
     `claude -p` / `codex` al llegar un mensaje es otra pieza y otro trabajo.
- **Mapa de coste orientativo**:
  - MCP server mínimo (connect + register + send/receive + pending): ~300–500 líneas + tests.
  - Worker/wakeable por host: del orden del adaptador de Claude (9.442 líneas TS no-test en
    `agent-intercom-claude`), aunque un mínimo es bastante menos.
  - Plugin de OpenCode: aparte.
- **Sin v3/v4**: nuestro lado habla v1. Quien ya tenga su familia instalada seguirá en su isla
  (coexistencia, §5(d)) — la interdependencia no se busca.
- **Decisión abierta**: empezar por el MCP (Claude Code + Codex) o por la compatibilidad v3;
  y qué hosts entran primero.

## 10. ¿Mejoran v3 y v4 a nuestro v1?

**No son una escalera**: los dos salen del mismo `pi-intercom` y son ramas paralelas (nosotros v1,
dataforxyz v3, ctliz v4). Ninguno es superconjunto del otro.

**Lo que v3 tiene y nosotros no (candidatos a portar a nuestro protocolo):**

- **Ask con espera corta y diferido**: `defer_ask` + `ask_control_result` + `ask_cancelled` con
  `AskCancellationReason` (`types.ts:139-144`). Esperan 30 s (`README.md:294`, `:432`) y el ask
  pasa a diferido (10 min, sobrevive reinicio del broker, `README.md:585`). Nosotros esperamos
  hasta 10 min (`README.md:387`). → **mejora real de UX** (no bloquear al agente).
- **Validación estricta de frames** (`isExactPlainDataRecord`, `broker/registration.ts:65-101`,
  `:115-132`, `:135-154`) y catálogo explícito de códigos (`DeliveryFailureCode`,
  `BrokerErrorCode`, `types.ts:112-137`). Nosotros tenemos `E_*` y límites (rate limit, `MAX_*`)
  pero no validación de forma exacta → **endurecimiento**.
- **Acceso remoto con principals/enrollment/revoke** (`broker/access-registry.ts`,
  `access_control` en `types.ts:146-163`) — modelo distinto al nuestro (federación por
  companion). No es superior, es otra frontera.
- **Control estructurado boss/team** (`control.ts`, `boss-team-scope.ts`, `team.ts`) —
  orquestación de flota; nosotros tenemos `contact_supervisor`/pi-subagents.

**v4**: su estrella es el **scope routing** (`AGENT_INTERCOM_SCOPE_ID`). **Nosotros ya tenemos
scope en v1** (`GENTLE_INTERCOM_SCOPE_ID`, `/intercom-pool`; `README.md:639-641`;
`src/broker/broker.ts:199-215`, `:711-713`). La única diferencia: v4 permite cruzar scope con
session ID exacto; nuestro broker busca por `scopedSessionKey(scopeId, …)` y filtra por scope
también por id (`src/broker/broker.ts:1505-1523`, `:800`) → aislamiento más estricto. Es política,
no mejora.

**Lo que nuestro v1 tiene y ellos no**: `peerLevels`, `wake` (tres compuertas), capacidades
negociadas, `noWake`, `supersedes`/`retryOf`, `lateReplyTo`, bus de extensiones, federación por
companion, provenance y `sha256` de adjuntos.

**Conclusión**: no migrar a v3/v4 (sería perder lo nuestro o reimplementarlo). Si se adoptan ideas,
portarlas a nuestro protocolo (v2 si cambia el cable); el candidato claro es el **ask diferido**.
