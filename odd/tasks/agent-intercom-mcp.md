# gentle-intercom-mcp

Estado: **fusionado** en `chore/src-estructura` @ `a323c0a` (desde `lab/agent-intercom-mcp` @ `3dc55d0`).

## Qué es

Un servidor MCP por stdio (`src/mcp.ts`, lanzador `src/mcp.mjs`, bin `gentle-intercom-mcp`)
para que hosts que hablan MCP (Claude Code, Codex, OpenCode, Grok Build, AGY) entren en
`gentle-intercom` **sin depender de extensiones ajenas**: habla nuestro protocolo
`pi-intercom` v1 con nuestro broker por el socket local, usando el mismo `IntercomClient`
que la extensión y el CLI.

Herramientas: `intercom_list`, `intercom_status`, `intercom_send`, `intercom_ask`,
`intercom_reply`, `intercom_pending`.

Identidad: `--name` o `GENTLE_INTERCOM_MCP_NAME` (por defecto `mcp-<pid>`),
`GENTLE_INTERCOM_MCP_MODEL` (por defecto `mcp-client`), cwd/pid del proceso.

## Limitaciones v0

- **Sin wake**: un cliente MCP no recibe turnos por su cuenta. Los mensajes entrantes se
  encolan y el modelo los lee con `intercom_pending` (que vacía la cola; `peek: true`
  no la vacía). Despertar la sesión del host es otra pieza (worker).
- `intercom_ask` espera `timeoutMs` (30 s por defecto) y si no hay respuesta deja el ask
  abierto; la respuesta aparecerá luego en `intercom_pending`.
- Sin adjuntos en v0.

## Guía de instalación

`docs/mcp-install.md` (en) y `docs/mcp-install_es-ES.md` (es): comando, variables,
declaración por host y resultados verificados en vivo (2026-12-22).

## Pruebas

- `src/mcp.test.ts` — 17 tests con cliente falso (MCP handshake, tools, cola, reply, ask).
- Verificado en vivo (2026-12-22, ricardoPC), sin suscripción en los hosts:
  - `@modelcontextprotocol/sdk` cliente: `initialize`, 6 herramientas, `intercom_list`
    devolvió el roster real.
  - Claude Code 2.1.356: `claude mcp list` → ✔ Connected.
  - Codex CLI 0.179.0: `codex mcp list` → `enabled` (sin health check).
  - OpenCode CLI 1.19.6: `opencode mcp list` → ✓ connected.
  - Turno real con modelo: OpenCode + llama-swap local (`bonsai2.5-PQ2-148k-V`) llamó a
    `gentle-intercom_intercom_list` y `intercom_send` entregó a una sesión Pi viva.
- Sesiones: dirigir por el `name` completo (incluye la descripción, p. ej.
  `/LABY: Laboratorio`) o por id; el alias corto da «Session not found».
- `intercom_send` puede devolver «not delivered … Receiver did not confirm receipt within
  5000ms» con el receptor ocupado; el broker entregó igualmente (acuse tardío).

## Siguiente

- Worker wakeable si se quiere que un mensaje despierte la sesión del host.
- `defer_ask` (el ask con espera corta de v3): pospuesto para la siguiente release.
