# Deferred asks (`ask-defer-v1`)

Estado: implementado en `chore/src-estructura` (2026-12-22), tras la dirección de Ricardo de
integrar el `defer_ask` de v3 en gentle-intercom.

## Specs

- S1 — Un `ask` espera una ventana corta (`GENTLE_INTERCOM_ASK_WAIT_MS`, 30 s por defecto) a
  una respuesta; si no llega, **no** se retira la pregunta: se pide al broker que la difiera y
  la herramienta devuelve `pending: true`, `deferred: true`, `waitTimedOut: true`, `messageId`.
- S2 — La pregunta diferida sigue respondible hasta el plazo del broker
  (`GENTLE_INTERCOM_ASK_TIMEOUT_MS`, 10 min); una respuesta tardía llega como mensaje normal.
- S3 — Una arista diferida no bloquea una pregunta inversa (`E_MUTUAL_ASK` solo cuenta aristas
  `blocking`).
- S4 — El receptor ve la pregunta marcada `deferred` en `pending` (aviso `ask_deferred`).
- S5 — Es aditivo dentro de v1, con puerta por capacidad en ambos sentidos: el cliente solo
  envía `defer_ask` si el broker anuncia `ask-defer-v1`; el broker solo manda `ask_deferred` a
  clientes que lo anunciaron en `register`. Contra un broker antiguo se mantiene la espera
  larga y la retirada de la pregunta. Un abort explícito sigue cancelando.
- S6 — `contact_supervisor` y la CLI conservan su comportamiento (espera bloqueante / 120 s y
  cancelación); el `intercom_ask` del servidor MCP difiere la arista al agotar su espera.
- S7 — Documentado en README (en/es), `skills/gentle-intercom/SKILL.md` y
  `docs/protocol.md` + `_es-ES.md` §7.

## Implementación

- `src/types.ts`: `ASK_DEFER_FEATURE = "ask-defer-v1"`, `defer_ask` (cliente),
  `ask_control_result` y `ask_deferred` (broker), `features` en `register`.
- `src/config.ts`: `getAskWaitMs()` y `DEFAULT_ASK_WAIT_MS = 30_000`.
- `src/broker/broker.ts`: `AskEdge.state`, handler `defer_ask`, aviso `ask_deferred` con
  puerta, `ask-defer-v1` en `registered.features`.
- `src/broker/client.ts`: `features` en `register`, `deferAsk()` con `requestId` y timeout de
  2 s, manejo de `ask_control_result` y `ask_deferred`.
- `src/index.ts`: espera suave (`AskWaitElapsedError`), defer en el catch de `ask`, marcador
  `deferred` en `pending`, evento `ask_deferred` → `replyTracker.markDeferred`.
- `src/reply-tracker.ts`: `deferredAt` y `markDeferred()`.
- `src/mcp.ts`: `intercom_ask` llama a `deferAsk` al agotar su espera.

## Pruebas

- `src/config.test.ts`, `src/reply-tracker.test.ts`, `src/broker/client.test.ts` (unidades).
- `src/ask-timeout-wiring.test.ts` (estructural: la espera suave no cancela; el abort sí; tres
  números y nombres distintos).
- `src/intercom.integration.test.ts`: pregunta diferida y respondible con aviso al receptor;
  arista diferida permite pregunta inversa y la respuesta la cierra; cliente antiguo no recibe
  `ask_deferred`.
- `src/mcp.test.ts`: `intercom_ask` difiere al agotar la espera.

## Límites conocidos

- Las aristas de pregunta (también las diferidas) viven en memoria: un reinicio del broker las
  pierde (igual que antes del cambio).
- `contact_supervisor` no difiere; sigue bloqueando hasta 10 min.
