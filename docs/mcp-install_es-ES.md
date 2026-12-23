---
okf_version: "0.2"
type: Guide
title: Instalar gentle-intercom-mcp en un host
description: "Cómo conectar Claude Code, Codex, OpenCode (y hosts con MCP como Grok Build / AGY) a gentle-intercom mediante el servidor MCP, sin instalar ninguna otra extensión de intercom."
tags: [mcp, install, guide, intercom, lab]
status: current
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-23T11:00:00+01:00"
sources:
  - "gentle-intercom main @ a323c0a (fusionado desde lab/agent-intercom-mcp)"
  - "Claude Code MCP docs (claude mcp add -- npx <pkg>)"
  - "openai/codex codex-rs/cli/src/mcp_cmd.rs (codex mcp add ... -- <COMMAND>)"
  - "opencode.ai/docs/mcp-servers (muestra mcp.servers.<name>; la CLI 1.19.6 escribe mcp.<name>)"
  - "Verificado en vivo 2026-12-22: cliente @modelcontextprotocol/sdk, Claude Code 2.1.356, Codex CLI 0.179.0, OpenCode CLI 1.19.6"
  - "registro npm 2026-12-23: gentle-intercom latest 0.20.9; bins gentle-intercom y gentle-intercom-mcp"
  - "docs.grok.com/build/features/mcp-servers (grok mcp add ... -- cmd; ~/.grok/config.toml)"
  - "antigravity.google/docs/mcp/ (agy mcp add --type stdio NAME -- cmd; ~/.gemini/config/mcp_config.json)"
---

# Instalar `gentle-intercom-mcp` en un host

> English: [mcp-install.md](./mcp-install.md)

## 1. Qué es

Un servidor MCP por stdio que permite a un host que no es Pi usar el canal de
`gentle-intercom`. Habla **nuestro** protocolo de broker (`pi-intercom` v1) por
el socket local, con el mismo `IntercomClient` de la extensión Pi y del CLI — no
se instala ni se requiere ningún otro paquete de intercom.

Herramientas expuestas: `intercom_list`, `intercom_status`, `intercom_send`,
`intercom_ask`, `intercom_reply`, `intercom_pending`.

## 2. Configuración genérica de host (cualquier host MCP)

El paquete está publicado en npm (lee la versión actual con
`npm view gentle-intercom version`). Instalarlo globalmente deja los dos bins en
el PATH, `gentle-intercom` y `gentle-intercom-mcp`. Fija la versión que hayas
verificado; una etiqueta que se mueve no dice nada:

```bash
npm view gentle-intercom version          # p. ej. 0.20.9
npm install -g gentle-intercom@<version>
```

O ejecútalo desde un clon; el servidor arranca a través de su dependencia `tsx`:

```bash
git clone https://github.com/IAI-00-IAI/gentle-intercom.git ~/gentle-intercom
cd ~/gentle-intercom && npm install
```

Todo host MCP que ejecute servidores stdio usa los mismos tres campos — comando, args, entorno:

```json
{
  "mcpServers": {
    "gentle-intercom": {
      "command": "node",
      "args": ["/home/ricardo/gentle-intercom/src/mcp.mjs", "--name", "my-host-worker"],
      "env": {
        "PI_CODING_AGENT_DIR": "/home/ricardo/.gentle-shell/agent"
      }
    }
  }
}
```

Con la instalación por npm la misma entrada es `"command": "gentle-intercom-mcp"` y
`"args": ["--name", "my-host-worker"]`. Las secciones siguientes dan la forma de
declaración propia de cada host (Claude Code, Codex, OpenCode, Grok Build, AGY).

El punto de entrada es `src/mcp.mjs` del paquete (también el bin
`gentle-intercom-mcp` cuando el paquete está instalado):

```bash
node <paquete>/src/mcp.mjs --name <nombre-sesion>
```

Opciones y entorno:

| Qué | Por defecto | Notas |
|---|---|---|
| `--name <n>` o `GENTLE_INTERCOM_MCP_NAME` | `mcp-<pid>` | Nombre visible en `intercom_list` |
| `GENTLE_INTERCOM_MCP_MODEL` | `mcp-client` | Cadena de modelo en el roster |
| `PI_CODING_AGENT_DIR` | `~/.gentle-shell/agent` | **Debe coincidir con el agent dir de las sesiones Pi**; ver §7 |

Prueba de humo (una línea entra, una línea sale):

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}' \
  | node src/mcp.mjs --name doc-smoke
```

Esperado: `{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"gentle-intercom-mcp","version":"0.1.0"}}}`.
Si esto falla, nada de lo que sigue va a funcionar.

Ejemplos de uso de las herramientas desde un host y receta para probar el canal de extremo a extremo: [usage-examples_es-ES.md](usage-examples_es-ES.md).

## 3. Claude Code

CLI (verificado en vivo con Claude Code 2.1.356, 2026-12-22 — el **nombre va primero** y un `-e` por variable; las opciones se comen lo que tienen detrás como `--env`, así que el nombre va antes):

```bash
claude mcp add gentle-intercom \
  -e PI_CODING_AGENT_DIR="$HOME/.gentle-shell/agent" \
  -- node /ruta/a/gentle-intercom/src/mcp.mjs --name claude-worker
```

`--transport stdio` se acepta pero no hace falta (stdio es lo de por defecto). Con npm 12 los scripts de instalación se saltan: ejecuta `node node_modules/@anthropic-ai/claude-code/install.cjs` una vez si `claude` dice que falta el binario nativo.

O `.mcp.json` en el proyecto:

```json
{
  "mcpServers": {
    "gentle-intercom": {
      "command": "node",
      "args": ["/ruta/a/gentle-intercom/src/mcp.mjs", "--name", "claude-worker"],
      "env": { "PI_CODING_AGENT_DIR": "/home/ricardo/.gentle-shell/agent" }
    }
  }
}
```

Comprobar: `claude mcp list` comprueba la salud del servidor e imprime `✔ Connected` — eso funciona sin iniciar sesión. En la sesión, `/mcp`.

## 4. Codex

CLI (`codex mcp add <NAME> -- <COMMAND>...`, con `--env KEY=VALUE`; verificado en vivo con codex-cli 0.179.0, 2026-12-22):

```bash
codex mcp add gentle-intercom \
  --env PI_CODING_AGENT_DIR="$HOME/.gentle-shell/agent" \
  -- node /ruta/a/gentle-intercom/src/mcp.mjs --name codex-worker
```

La entrada queda en `~/.codex/config.toml`:

```toml
[mcp_servers.gentle-intercom]
command = "node"
args = ["/ruta/a/gentle-intercom/src/mcp.mjs", "--name", "codex-worker"]
env = { PI_CODING_AGENT_DIR = "/home/ricardo/.gentle-shell/agent" }
```

Comprobar: `codex mcp list` (muestra la entrada como `enabled`; a diferencia de Claude Code y OpenCode no hace comprobación de salud del proceso).

## 5. OpenCode

CLI (`opencode mcp add <name> [--env KEY=VALUE] -- <command>...`; verificado en vivo con opencode CLI 1.19.6, 2026-12-22):

```bash
opencode mcp add gentle-intercom \
  --env PI_CODING_AGENT_DIR="$HOME/.gentle-shell/agent" \
  -- node /ruta/a/gentle-intercom/src/mcp.mjs --name opencode-worker
```

Ese comando escribe esto en `~/.config/opencode/opencode.jsonc` — fíjate en `mcp.<name>`, **no** `mcp.servers.<name>` (parte de la documentación aún muestra el anidado antiguo; la CLI 1.19.6 y la app de escritorio 2.6.7 leen la forma plana):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "gentle-intercom": {
      "type": "local",
      "command": ["node", "/ruta/a/gentle-intercom/src/mcp.mjs", "--name", "opencode-worker"],
      "environment": { "PI_CODING_AGENT_DIR": "/home/ricardo/.gentle-shell/agent" }
    }
  }
}
```

Comprobar: `opencode mcp list` muestra `✓ gentle-intercom connected`.

`disabled: true` lo deja configurado sin conectar (no existe el campo `enabled`).

## 6. Grok Build y AGY (Antigravity)

Los dos hosts declaran servidores MCP locales por sí mismos (su documentación,
consultada el 2026-12-22).

**Grok Build** (`grok mcp add <nombre> -- <comando...>`):

```bash
grok mcp add gentle-intercom -- node /ruta/a/gentle-intercom/src/mcp.mjs --name grok-worker
```

`grok mcp add` no documenta `--env`; el entorno se pone en la configuración que
escribe (`~/.grok/config.toml`, o `.grok/config.toml` del proyecto con
`--scope project`):

```toml
[mcp_servers.gentle-intercom]
command = "node"
args = ["/ruta/a/gentle-intercom/src/mcp.mjs", "--name", "grok-worker"]
env = { PI_CODING_AGENT_DIR = "/home/ricardo/.gentle-shell/agent" }
```

Comprobar: `grok mcp list`; `grok mcp doctor gentle-intercom` lo diagnostica.

**AGY** (`agy mcp add --type stdio <nombre> -- <comando...>`, entorno con `-e/--env`):

```bash
agy mcp add --type stdio -e PI_CODING_AGENT_DIR="$HOME/.gentle-shell/agent" \
  gentle-intercom -- node /ruta/a/gentle-intercom/src/mcp.mjs --name agy-worker
```

Su configuración es `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "gentle-intercom": {
      "command": "node",
      "args": ["/ruta/a/gentle-intercom/src/mcp.mjs", "--name", "agy-worker"],
      "env": { "PI_CODING_AGENT_DIR": "/home/ricardo/.gentle-shell/agent" }
    }
  }
}
```

Comprobar: `agy mcp list`.

## 7. Lo que suele fallar: el directorio del broker

`getAgentDirPath()` usa `PI_CODING_AGENT_DIR` si está definido; si no,
`~/.gentle-shell/agent`; el broker vive en `<agentDir>/gentle-intercom`.
Si un shell o un host MCP no hereda esa variable, el servidor arranca **otro
broker** en su propio directorio: conecta bien, no lista a nadie, y las sesiones
Pi tampoco lo ven. Pon `PI_CODING_AGENT_DIR` en la configuración MCP del host con
el mismo valor que tiene la sesión Pi (en gentle-shell es
`~/.gentle-shell/agent`).

## 8. Cómo se comporta (y lo que no hace)

- **Sin wake.** Un cliente MCP no se interrumpe: los mensajes entrantes se
  encolan en el servidor y el modelo los lee con `intercom_pending` (que vacía
  la cola; `peek: true` la conserva). Pide al agente del host que llame a
  `intercom_pending` al empezar sus turnos si quieres que vea los mensajes.
- `intercom_ask` espera hasta `timeoutMs` (30 s por defecto); si no llega
  respuesta el ask queda abierto y la respuesta aparece en `intercom_pending`.
- `intercom_reply` necesita el `replyTo` de un mensaje ya visto por
  `intercom_pending`.
- Sin adjuntos en esta versión.
- El servidor arranca el broker si no está corriendo, igual que la extensión.

## 9. Verificado en vivo (2026-12-22)

Con las CLI instaladas y sin suscripción de pago en el host (el registro y la
comprobación de salud no necesitan cuenta de modelo):

| Host / cliente | Versión | Comando | Resultado |
|---|---|---|---|
| Cliente oficial del SDK de MCP (`@modelcontextprotocol/sdk`) | última, 2026-12-22 | `initialize`, `listTools`, `callTool intercom_list` | `serverInfo` `gentle-intercom-mcp 0.1.0`; 6 herramientas; `intercom_list` devolvió el roster real |
| Claude Code | 2.1.356 | `claude mcp add gentle-intercom -e … -- node …/mcp.mjs` y `claude mcp list` | `✔ Connected` |
| Codex CLI | 0.179.0 | `codex mcp add gentle-intercom --env … -- node …/mcp.mjs` y `codex mcp list` | entrada `enabled` (sin comprobación de salud) |
| OpenCode CLI | 1.19.6 | `opencode mcp add gentle-intercom --env … -- node …/mcp.mjs` y `opencode mcp list` | `✓ gentle-intercom connected` |

Los cinco instaladores de `/mnt/ricardoHP/Descargas/agentes` (`claude-desktop`,
`chatgpt`, `grok-bot`, `opencode-desktop`, `Antigravity.tar.gz`) son aplicaciones
de escritorio que necesitan cuenta del fabricante para conversar; para la
comprobación a nivel de CLI las CLI vienen de npm (`opencode-ai`,
`@openai/codex`, `@anthropic-ai/claude-code`). El turno real con un modelo (que
el modelo del host llame a las herramientas) sigue sin verificar hasta que haya
un proveedor configurado.

### Turno real con modelo (OpenCode + llama-swap local, 2026-12-22)

Proveedor: `llamaswap` (`@ai-sdk/openai-compatible`) en
`http://192.168.2.11:8092/v1`, modelo `bonsai2.5-PQ2-148k-V`, configurado en
`opencode.jsonc` bajo `provider.llamaswap` con `options.baseURL` y
`models["bonsai2.5-PQ2-148k-V"]`.

- `opencode run --model llamaswap/bonsai2.5-PQ2-148k-V "Call the intercom_list
  tool…"` → el modelo llamó a `gentle-intercom_intercom_list` (OpenCode nombra
  las herramientas MCP como `<servidor>_<herramienta>`), recibió el roster real
  y listó las sesiones. La llamada y la salida están en los eventos de
  `--format json`.
- `intercom_send` desde la misma sesión entregó un mensaje a una sesión Pi viva
  (el broker lo entregó y la sesión Pi lo recibió). Dos cosas a saber:
  - Dirigir una sesión por su `name` **completo** (los nombres incluyen la
    descripción, p. ej. `/LABY: Laboratorio`) o por id de sesión; el alias corto
    no basta.
  - El resultado MCP dijo `Not delivered … Receiver did not confirm receipt
    within 5000ms` mientras el receptor estaba ocupado en una llamada de
    herramienta; el broker ya había entregado y el mensaje llegó segundos
    después. Es la ventana de acuse del envío del núcleo, no un fallo del MCP —
    ante "not delivered" con ese motivo, está entregado con acuse tardío.
