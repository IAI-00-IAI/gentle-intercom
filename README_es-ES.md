<p>
  <img src="banner.png" alt="gentle-intercom" width="1024">
</p>

# gentle-intercom

**El canal entre agentes.** Mensajería directa 1:1 entre sesiones de Pi en la misma máquina
y —a través de [gentle-companion](https://github.com/IAI-00-IAI/gentle-companion)— entre
sesiones de máquinas distintas, con los niveles de permiso que cada par se concede.

[Read in English](README.md)

```text
Local:      pulsa Alt+M o ejecuta /gi-intercom para elegir una sesión y enviarle un mensaje
Federado:   envía a <sessionId>@fed:<huella>, y la respuesta vuelve a ti
```

## Léelo antes de instalar

**Qué es.** Una extensión de Pi que da a la sesión una herramienta `intercom` y un broker que
enruta mensajes a otras sesiones por nombre o id. La federación es la misma herramienta con una
dirección cualificada de par, así que un agente puede preguntar a una sesión de otra máquina y
recibir la respuesta.

**Qué necesita.**
```
Node              >= 20.6.0   (usa --import)
gentle-companion  0.9.0 o superior, en ambas máquinas, para cualquier cosa federada
este paquete      en ambas máquinas, para el canal entre agentes
```
**Sin el companion no hay federación; sin este paquete no hay canal.** Son dos trabajos y dos
ritmos distintos, y ningún número de versión es «el más nuevo».

**Qué no hace.** No federa sesiones por sí solo. El companion posee el registro de pares, las
claves y el transporte firmado; este paquete es el extremo del agente.

**La versión importa, y el silencio es el problema.** Un paquete anterior a **0.20.3**
**entrega y no correlaciona**: el mensaje llega, la respuesta no se puede emparejar con la
pregunta y ninguna de las dos puntas puede ver por qué. Las dos necesitan 0.20.3 o superior.

**La correlación está probada entre dos máquinas separadas.** Una pregunta salió de una
máquina y volvió a ella:

```
out   ask=orq-e2e-1  from_session=<sender>    session=<peer>
back  ask=orq-e2e-1  from_session=<peer>      session=<sender>
```

**El emisor recuperó su propio id**, que es todo el asunto: la respuesta encontró su pregunta a
través de una red, y el prefijo muestra de dónde vino cada campo.

**Lo que aún no está probado: el ask asíncrono.** El mecanismo existe —un envío con
correlación, una espera armada antes de que salga, tres desenlaces— y **nadie ha visto todavía
cerrarse una espera real por sí sola, ni por respuesta ni por plazo.** Trata un ask federado
como entregado y con seguimiento, que es lo que dice la herramienta cuando lo envía.

**Licencia: AGPL-3.0.** Copyleft fuerte; algunas organizaciones no pueden adoptar una
dependencia AGPL, y eso importa antes de instalar, no después. El paquete deriva de
[pi-intercom](https://github.com/nicobailon/pi-intercom) de Nico Bailon bajo MIT, y ese aviso
se conserva sin modificar en [LICENSE-MIT](./LICENSE-MIT).

## Por qué

A veces tienes varias sesiones de pi en marcha — una investigando, otra ejecutando, otra
revisando. gentle-intercom te deja:

- **Orquestación llevada por ti** — enviar contexto o hallazgos de tu sesión de investigación a
  la de ejecución
- **Colaboración entre agentes** — un agente puede acudir a otra sesión cuando necesita ayuda o
  quiere compartir resultados
- **Conciencia de sesiones** — ver qué otras sesiones de pi están corriendo y su estado actual

A diferencia de pi-messenger (una sala de chat compartida para enjambres de agentes),
gentle-intercom es para comunicación dirigida 1:1 en la que eliges el destinatario.

gentle-intercom también se integra bien con [pi-subagents](https://github.com/nicobailon/pi-subagents): los agentes hijos delegados reciben una herramienta `contact_supervisor` solo de hijo cuando `pi-subagents` aporta la metadata de puente. Usa `reason: "need_decision"` para una aclaración bloqueante, `reason: "interview_request"` para varias respuestas estructuradas del supervisor y `reason: "progress_update"` para actualizaciones relevantes que cambian el plan. Las sesiones normales solo ven la herramienta `intercom` habitual.

## En un minuto

Cada sesión de pi que tiene `gentle-intercom` cargado y habilitado se conecta a un pequeño broker local por un transporte IPC local. El broker lleva el registro de las sesiones conectadas y enruta los mensajes directos a la que sea tu destinataria, por nombre o por id de sesión. La extensión te da dos cosas: una herramienta (`intercom`) y una pequeña interfaz de superposición (`/gi-intercom` o `Alt+M`). Los mensajes que llegan se dibujan en línea dentro de la sesión destinataria, pueden disparar un turno inmediatamente por defecto, y también se guardan en el historial de la sesión de Pi como entradas de extensión. Si quieres una postura local más estricta, `inboundTrigger` puede reducir o desactivar el disparo automático.

## Instalación

**En npm y en el repositorio.** `gentle-intercom` está publicado en npm — última `0.21.3`, con
procedencia (provenance) mediante trusted publishing — así que hay dos caminos, y una regla
que evita que los dos envejezcan mal.

**Dentro de un agente de gentle-shell** — la extensión y su skill, donde el shell las busca:

```bash
gentle-shell install npm:gentle-intercom@0.21.3
```

`gentle-shell` reenvía `install` a `pi install`, así que `pi install npm:gentle-intercom@0.21.3`
es el mismo comando desde un Pi sin shell. Desde el repositorio, en cambio, fijando la
etiqueta:

```bash
gentle-shell install git:github.com/IAI-00-IAI/gentle-intercom@v0.21.3
```

En cualquiera de los dos casos añade el paquete a `settings.json`; el skill llega como
`skills/gentle-intercom/SKILL.md`.

**En las dependencias de un proyecto** — para un árbol que lo incorpore:

```bash
npm install gentle-intercom@0.21.3
```

O desde el repositorio: `npm install github:IAI-00-IAI/gentle-intercom#v0.21.3`.

**Dos gramáticas, y no son intercambiables:** `git:host/ruta@ref` para el instalador de Pi,
`host/ruta#ref` para npm a secas — y, al instalar desde el registro a través de Pi,
`npm:pkg@version`. **La forma de npm a secas (`pkg@version`) pasada al instalador de Pi es un
error de especificación, no un paquete.**

**Sin referencia** — `gentle-shell install git:github.com/IAI-00-IAI/gentle-intercom` — sigue la
punta de la rama por defecto. Vale para seguir el proyecto y aquí no:

```
sin referencia   la punta de la rama: lo último, reproducible sólo el día que instalas
con etiqueta     reproducible, y actualizar es un acto y no un efecto
para este paquete  fija la etiqueta, porque el otro extremo tiene que estar en la misma versión mínima
```

**Un rango y una rama son la misma clase: los dos dejan que el código cambie sin que nadie lo
decida.** Medido el 2026-12-11: `"pi-intercom": "^0.19.0"` congeló una copia vieja y el defecto
tardó días en aparecer (entonces aún se publicaba como `pi-intercom`). Aquí es más agudo: la
correlación necesita **las dos** puntas en 0.20.3 o superior, así que dos máquinas pueden estar
cada una en «lo último» y aun así no coincidir — y ninguna puede ver por qué falla el `ask`.

**Una versión escrita dentro de un documento caduca por diseño, y ésta caducó: decía `v0.20.0`
cuando ya estaba la `v0.20.3`, y copiarla instalaba una build sin la dirección de vuelta, sin el
skill que nombra `@fed:` y sin el `ask` asíncrono.** Las líneas de arriba están fijadas a
`0.21.3`; antes de copiarlas, lee la actual con `npm view gentle-intercom version`. **Fija una
etiqueta o una versión; una rama que se mueve es un paquete cuya versión no dice nada.**

**Licencia: AGPL-3.0.** Es copyleft fuerte, y algunas organizaciones no pueden adoptar una
dependencia AGPL; si eso te importa, importa antes de instalar y no después. El paquete deriva
de `pi-intercom` de Nico Bailon bajo MIT, y ese aviso se conserva en `LICENSE-MIT`.

**La federación necesita este paquete en cada máquina que participe en el canal entre agentes.**
El transporte en sí es servidor a servidor y no lo necesita, pero un mensaje recibido sin este
paquete es texto que un agente no puede contestar ni correlacionar. Una versión anterior a
0.20.3 entrega y no correlaciona.

```bash
git clone https://github.com/IAI-00-IAI/gentle-intercom.git
cd gentle-intercom
npm install          # OBLIGATORIO. Sin esto el broker no arranca y el canal falla con
                     # ERR_MODULE_NOT_FOUND, que se lee como «el intercom está caído» y no lo es.
```

Después apunta tu instalación de Pi al clon con una dependencia `file:`:

```json
"gentle-intercom": "file:/ruta/a/gentle-intercom"
```

Reinicia Pi. La extensión se conecta sola al broker al arrancar y registra la herramienta
`gentle-intercom` incluida.

Después reinicia Pi. La extensión se conecta sola al broker al arrancar y registra el skill
`gentle-intercom` incluido, con los patrones de coordinación habituales.

**Recomendado:** añade este fragmento al `AGENTS.md` de tu proyecto para que los agentes sepan cuándo coordinar entre sesiones:

```xml
<gentle-intercom>
Coordina con otras sesiones locales de pi en bases de código relacionadas. Usa `/skill:gentle-intercom` para los patrones.

**Cuándo:** misma base de código (trabajo en paralelo), base de referencia (consultar patrones), repos relacionados (librerías compartidas).

**Cuándo no:** bases de código sin relación, preguntas triviales o cuando puedes seguir por tu cuenta.

**Principio:** prefiere `send` para notificaciones; `ask` solo cuando estés bloqueado esperando una entrada.
</gentle-intercom>
```

Una sesión queda conectada al intercom cuando se cumplen todas estas cosas:
- la extensión `gentle-intercom` está instalada y cargada en esa sesión
- `enabled` no está en `false` en el fichero de configuración de intercom, que por defecto es `~/.pi/agent/intercom/config.json`
- la sesión se ha iniciado o recargado después de instalar la extensión
- el broker local está en marcha o se puede autoarrancar

La lista de sesiones solo muestra sesiones conectadas al intercom, no todos los procesos de Pi abiertos en la máquina.

Si una sesión no tiene nombre, gentle-intercom expone un alias de respaldo solo de ejecución y resistente a colisiones como `subagent-chat-1a2b3c4d-5e6f-7a8b`, para que otras sesiones conectadas puedan dirigirse a ella. Ese alias no se persiste como título de la sesión de Pi ni se trata como identidad de reconexión, así que `pi --resume` puede seguir mostrando el fragmento de la transcripción sin permitir que otro proceso sin nombre herede correo en cola.

### Pon nombre a tu sesión actual

Usa `/gi-alias <nombre>` como forma cómoda de nombrar la sesión actual para gentle-intercom:

```text
/gi-alias api-worker
```

El alias es el nombre de sesión de Pi, así que se persiste en la sesión y se publica de
inmediato a los pares de gentle-intercom. Las listas de sesiones, los resultados de send/reply,
las superposiciones y las cabeceras de los mensajes entrantes lo usan cuando existe. En una
interfaz interactiva, `/gi-alias` o `/gi-alias menu` abre una entrada para el alias de la
sesión actual; no renombra otras sesiones. Usa `/gi-alias <nombre>` en modos sin interfaz.

### Uso desde hosts MCP (Claude Code, Codex, OpenCode, Grok Build, AGY)

El paquete también incluye un servidor MCP stdio, `gentle-intercom-mcp`, para que un host que
hable MCP pueda unirse al mismo canal sin otra extensión de intercom: usa nuestro protocolo
de broker (`pi-intercom` v1) y el mismo `IntercomClient` que la extensión y la CLI.
Herramientas: `intercom_list`, `intercom_status`, `intercom_send`, `intercom_ask`,
`intercom_reply`, `intercom_pending`.

Instalación por host (verificada en vivo con Claude Code, Codex CLI y OpenCode CLI),
identidad vía `--name` / `GENTLE_INTERCOM_MCP_NAME` y el único ajuste que sale mal
(`PI_CODING_AGENT_DIR` tiene que coincidir con el directorio de agente de las sesiones de Pi, o
arranca un segundo broker): ver [`docs/mcp-install_es-ES.md`](docs/mcp-install_es-ES.md)
([inglés](docs/mcp-install.md)). Sin wake: el modelo del host lee los mensajes en cola con
`intercom_pending`.

### Ejemplos y una prueba del canal

Ejemplos para copiar y pegar de las tres formas de entrar (herramienta `intercom` de Pi,
herramientas `intercom_*` de MCP, CLI `gentle-intercom`), una receta de seis pasos para probar
el canal de punta a punta y los fallos habituales:
[`docs/usage-examples_es-ES.md`](docs/usage-examples_es-ES.md)
([inglés](docs/usage-examples.md)).

## Inicio rápido

### Desde el teclado

Pulsa **Alt+M** o escribe `/gi-intercom` para abrir la superposición de la lista de sesiones:

1. **Elige una sesión** — con las flechas elige la sesión destinataria
2. **Compón el mensaje** — escribe tu mensaje en la superposición de composición
3. **Envía** — Enter para enviar, Escape para cancelar

Pulsa **h** sobre una sesión resaltada para traspasarle esta sesión en su lugar (ver [Traspaso de una sesión](#traspaso-de-una-sesión)).

### Desde el agente

El agente puede listar sesiones y enviar mensajes con la herramienta `intercom`. Las llamadas y los resultados de la herramienta se dibujan como filas compactas en la transcripción, para que los flujos send/ask/reply sean fáciles de ojear. Un destinatario direccionado por ID se muestra con su nombre de sesión. Usa `/gi-intercom-id` para insertar en el editor un fragmento de handoff con el destino estable de la sesión actual. Para patrones habituales como la delegación planner-worker, el skill `gentle-intercom` incluido trae ejemplos listos para copiar:

```typescript
// Listar sesiones activas
intercom({ action: "list" })
// → **Current session:**
// → • executor (20d43841) — ~/projects/api (claude-sonnet-4 · 42% ctx) · Herdr Platform [w5] / API [w5:t2] / pane w5:p4 [self, idle]
// → **Other sessions:**
// → • research (6332faab) — ~/projects/api (claude-sonnet-4) · not under Herdr [same cwd, thinking]

// Listar solo los pares en el mismo directorio de trabajo
intercom({ action: "list-cwd" })

// Enviar un mensaje
intercom({ action: "send", to: "research", message: "Check if UserService.validate() handles null" })
// → Message sent to research

// Enviar a un par visible en otra base de código, abriendo un panel de proyecto de Herdr si hace falta
intercom({
  action: "send",
  cwd: "/Users/me/projects/billing",
  openProjectPaneIfMissing: true,
  message: "Let's discuss the billing retry design in this repo."
})
// → Opened Herdr project pane pane-... for /Users/me/projects/billing and sent message to subagent-chat-...

// Consultar el estado de la conexión
intercom({ action: "status" })
// → Connected: Yes, Session ID: abc123, Active sessions: 3

// Enviar con adjuntos (fragmentos de código, ficheros o contexto)
intercom({
  action: "send",
  to: "worker",
  message: "Here's the fix:",
  attachments: [{
    type: "snippet",
    name: "auth.ts",
    language: "typescript",
    content: "function validate(user: User) { ... }"
  }]
})
```

### Recibir mensajes

Cuando llega un mensaje, aparece en línea en tu chat con la información del emisor y una pista de respuesta:

```
**From research** (~/projects/api)

To reply, use the intercom tool: intercom({ action: "reply", message: "..." })

Found the issue — UserService.validate() doesn't check for null input.
See auth.ts:142-156.
```

La pista de respuesta (activada por defecto) apunta a `intercom({ action: "reply", ... })`, así que los destinatarios no necesitan los IDs crudos del emisor ni `replyTo`. Los destinatarios inactivos reciben un turno nuevo de inmediato; por defecto los destinatarios interactivos ocupados entran en la cola de dirección (steering) de Pi en el siguiente límite seguro del modelo, sin abortar la ejecución. Con `busyDelivery: "human-first"`, los pares interactivos ocupados esperan fuera de las colas de Pi: se dirige un par FIFO por turno cuando no hay ningún mensaje humano pendiente. Si la ejecución termina antes, el vaciado en inactivo libera uno según la política normal de `inboundTrigger`; los demás esperan turnos posteriores. Una entrada humana sostenida puede retrasar a los pares. Una sesión ocupada sin interfaz (como `pi --print`) contesta a un `ask` con una respuesta enlatada de «no puedo responder» y rechaza cualquier otro mensaje, que el emisor ve como no entregado. El contenido de los adjuntos va incluido en el cuerpo que ve el agente, y los mensajes se dibujan en línea y se guardan en el historial de la sesión de Pi. Un adjunto `file` cuyo `name` es una ruta absoluta se huella al enviarse; si un receptor de la misma máquina encuentra ese fichero cambiado o ausente, la cabecera del adjunto lo dice.

Un emisor puede marcar un `send` como solo informativo con `noWake: true` (`--no-wake` en la CLI). El destinatario inactivo recibe entonces el mensaje en su transcripción sin arrancar turno, y el modelo lo lee en su siguiente turno. Los destinatarios ocupados lo reciben igual que cualquier otro mensaje. Los asks y replies, incluido un `send` que contesta a un ask pendiente, siempre despiertan al destinatario, y `inboundTrigger: "replies"` o `"never"` siguen aplicándose según lo configurado.

En modo pantalla completa, un clic izquierdo simple en cualquier punto de un mensaje de intercom despliega o pliega solo ese mensaje; otro clic lo deshace. Solo cambia la vista, no el contenido del mensaje, lo que ve el modelo ni el historial de la sesión. Arrastrar para seleccionar texto, pulsar enlaces, hacer scroll con la rueda y seleccionar palabras o líneas con doble o triple clic siguen funcionando y no pliegan el mensaje, aunque el primer clic de un doble clic rápido puede hacerlo. El modo normal deja la entrada del ratón al terminal.

Ctrl+O sigue desplegando o plegando todos los mensajes y borrando las elecciones por mensaje. Esas elecciones no se guardan: recargar, reanudar o bifurcar una sesión, o cualquier cosa que reconstruya toda la transcripción, devuelve cada mensaje al estado de Ctrl+O.

## Flujo de trabajo: coordinación planner-worker

El uso más natural de gentle-intercom es repartir una tarea entre dos sesiones — una lleva la visión completa, la otra hace el trabajo con las manos. Cuando el worker se topa con una ambigüedad («¿optimizo aquí la legibilidad o el rendimiento?»), pregunta sin perder contexto.

### Preparación

Abre dos terminales y arranca pi en cada una. Nómbralas para que se encuentren:

```
# Terminal 1                    # Terminal 2
/gi-alias planner                 /gi-alias worker
```

Comprueba que se ven desde cualquiera de las dos sesiones:

```typescript
intercom({ action: "list" })
// → • worker — ~/projects/api (claude-sonnet-4) [idle]
```

### La conversación

Así se ve un intercambio típico. El planner delega con `send` (envío y olvido). El worker usa `ask` para cualquier cosa que necesite respuesta — preguntas, hallazgos, informes de fin. `ask` envía el mensaje y se bloquea hasta que el planner contesta, así que el worker recibe la respuesta como resultado de la herramienta y sigue en el mismo turno.

**El planner envía una tarea:**
```typescript
intercom({
  action: "send",
  to: "worker",
  message: "Task-3: Add retry logic to API client. Key files: src/api/client.ts, src/api/types.ts. Ask if anything's unclear."
})
```

**El worker encuentra una ambigüedad — pregunta y espera:**
```typescript
intercom({
  action: "ask",
  to: "planner",
  message: "Should retry apply to all endpoints or just idempotent ones? Also, max retry count and backoff strategy?"
})
// → Reply from planner: Only GET/PUT/DELETE — never POST. Max 3 retries, exponential backoff starting at 100ms.
// El worker sigue implementando con la respuesta, mismo turno, contexto completo.
```

**El worker descubre algo inesperado — escala y espera:**
```typescript
intercom({
  action: "ask",
  to: "planner",
  message: "Found: fetchWithTimeout swallows network errors. Fixing this changes the error shape. OK to proceed?"
})
// → Reply from planner: Yes, surface the error types. The current behavior is a bug.
```

**El worker informa de que ha terminado:**
```typescript
intercom({
  action: "ask",
  to: "planner",
  message: "Task-3 done. Added RetryPolicy type, applied to GET/PUT/DELETE, surfaced NetworkError, 4 tests passing."
})
// → Reply from planner: Looks good. Move on to task-4.
```

### Patrones de comunicación

| Patrón | Acción | Por qué |
|---------|--------|-----|
| **Delegación de tarea** | El planner usa `send` | Envío y olvido. El planner no necesita esperar el acuse. |
| **Petición de aclaración** | El worker usa `ask` | El worker necesita la respuesta para seguir. Bloquea hasta la respuesta. |
| **Escalada de hallazgo** | El worker usa `ask` | El worker necesita aprobación antes de cambiar de rumbo. |
| **Informe de fin** | El worker usa `ask` | El planner puede tener instrucciones siguientes o la tarea siguiente. |

### Pistas de respuesta

Con `replyHint` activado (lo normal), los mensajes entrantes incluyen la llamada exacta a `intercom()` para responder:

```
**From planner** (~/projects/api)

To reply, use the intercom tool: intercom({ action: "reply", message: "..." })

Only GET/PUT/DELETE — never POST. Max 3 retries with exponential backoff starting at 100ms.
```

Esto importa porque el agente que recibe el mensaje no tiene que reconstruir los IDs crudos `to` y `replyTo` — la pista está ahí mismo. Combinado con el disparo inmediato en inactivo y el steering seguro en turno ocupado, permite una conversación de ida y vuelta real sin abortar trabajo en curso ni retrasar mensajes hasta que caduquen. Si la respuesta ocurre más tarde en lugar de en el turno disparado, `intercom({ action: "reply" })` vuelve al único ask entrante sin resolver, y `intercom({ action: "pending" })` muestra quién sigue esperando.

### `send` frente a `ask`

`send` es envío y olvido — la herramienta vuelve en cuanto se entrega. Si el destino está desconectado y el broker guarda el mensaje en su buzón (mailbox), el resultado dice que la sesión no está conectada y que el mensaje espera a que se reconecte, en vez de decir que se envió. Cuando el destino tiene exactamente un ask entrante pendiente, `send` deduce que es su respuesta, le pone el `replyTo` del ask y reporta `Reply sent to <target> (inferred from pending ask)`. Durante un turno disparado por un ask entrante, `send` rechaza un destino distinto que no sea de respuesta en lugar de tratar el CWD, la posición en el roster o la jerarquía de proyectos como autoridad para responder. Con cero o varios asks coincidentes, sigue siendo un envío normal sin hilo. Una respuesta inferida sigue usando el diálogo de `confirmSend` cuando está configurado; solo un `replyTo` puesto por quien llama se salta la confirmación.

`ask` exige un destinatario conectado ahora mismo y espera hasta 30 segundos una respuesta rápida (`GENTLE_INTERCOM_ASK_WAIT_MS`; ver [Tiempos de ask y liveness](#tiempos-de-ask-y-liveness)). Si el destino está desconectado, `ask` falla de inmediato; usa `send` cuando convenga la entrega en cola y no bloqueante. La respuesta vuelve como resultado de la herramienta, así que el agente sigue en el mismo turno con todo el contexto. Si no llega respuesta en esa ventana, el ask queda **diferido**: la herramienta vuelve al momento con `pending: true` y `deferred: true`, el ask sigue abierto en el broker hasta su propio plazo (10 minutos por defecto), el destinatario lo ve marcado como `deferred` en `pending`, y una respuesta tardía llega como mensaje normal. Contra un broker anterior que no anuncia `ask-defer-v1`, `ask` conserva el comportamiento viejo: espera todo el plazo y retira el ask. Sin diálogo de confirmación — si preguntas y esperas, la intención está clara.

`reply` es azúcar del lado del receptor para contestar a un ask entrante. En el turno disparado por un ask de intercom entrante, `intercom({ action: "reply", message: "..." })` apunta automáticamente a ese emisor y ese mensaje exactos. Si respondes más tarde, vuelve al único ask entrante sin resolver. Si hay varios asks pendientes, usa `intercom({ action: "pending" })` para inspeccionarlos y después llamar a `reply` con `to` para desambiguar.

El broker mantiene un buzón en memoria acotado para sesiones desconectadas recientemente. Si un emisor ligero de CLI pregunta algo a una sesión de larga duración y sale antes de la respuesta, una `reply` enviada mientras el ask sigue pendiente se acepta en ese buzón en vez de fallar con `Session not found`. Los alias de sesión sin nombre solo de ejecución nunca transfieren la propiedad del buzón, y el enrutado nunca reenvía el correo de vuelta a su emisor. El contrato completo:

| Pregunta | Comportamiento |
|---|---|
| Quién puede recibir correo en cola | Una sesión del mismo ámbito de enrutado que el emisor que se desconectó (salida limpia, socket cerrado o caída por latidos perdidos) en las últimas 24 horas. Dirígete a ella por id de sesión, prefijo de id o nombre exacto (sin distinguir mayúsculas). Un destino sin sesión viva y sin esa sesión desconectada falla con `Session not found` (`E_TARGET_NOT_FOUND`) y no se encola nada. Dos sesiones desconectadas que coinciden con el nombre o prefijo de id fallan con `E_AMBIGUOUS_TARGET`. |
| Qué se encola | `send`, y `reply` mientras el ask que contesta sigue pendiente en el broker: hasta el `GENTLE_INTERCOM_ASK_TIMEOUT_MS` del broker (10 minutos por defecto) tras enviarse el ask. Una respuesta posterior a un emisor desconectado falla con `E_REPLY_TARGET`; usa `send`. Un `ask` bloqueante falla con `E_TARGET_DISCONNECTED`, y un envío con `supersedes` falla con `E_SUPERSEDE_TARGET`. Un `send` o `reply` a una sesión desconectada va directo a la única sesión viva distinta del emisor con el mismo nombre explícito y directorio, si hay exactamente una. |
| Resultado para el emisor | El broker contesta `delivery: "queued"`, y la herramienta de Pi dice que el mensaje espera en el buzón del broker. `gentle-intercom send` lo reporta igual que una entrega viva (`delivered to …`, o `delivered: true` con `--json`). El emisor no recibe aviso después si el mensaje caduca o se desaloja. |
| Caducidad | 24 horas después de encolarse. |
| Capacidad | 256 mensajes para todo el broker, compartidos por todos los destinos y ámbitos. Cuando se llena, se descarta el mensaje en cola más antiguo. |
| Entrega | Cuando una sesión se registra con el id de sesión del destino, o como la única sesión viva con su nombre explícito y directorio, el broker le envía los mensajes en cola en el orden en que se encolaron y los quita del buzón. Cada mensaje se envía una vez; el broker no reintenta. El orden respecto a mensajes enviados tras la reconexión no está garantizado. |
| Cancelar | Mientras está conectada con el mismo id de sesión, la sesión de Pi emisora puede llamar a `intercom({ action: "cancel", messageId })` antes de la entrega. La CLI no tiene comando de cancelar. |
| Reinicio del broker | El broker sigue en marcha mientras haya algún mensaje en cola, aunque no haya sesiones conectadas. El buzón y la lista de sesiones desconectadas viven solo en memoria y se pierden cuando el broker sale o se reinicia. |

Los mensajes entrantes llevan metadata de diagnóstico de punta a punta: id estable del mensaje, secuencia del emisor, marca de tiempo del emisor, marcas del broker al recibir y entregar, marca del receptor al recibir y marca de inyección. Los receptores conectados emiten `receiver_received`, `acknowledged` e `injected` al entregar los mensajes a Pi; los mensajes retenidos (durante compactación o con entrega human-first) emiten además `queued`, seguido de `injected` o de un estado terminal `cancelled`, `superseded`, `acknowledged` (respondido antes de la inyección) o `expired` (sesión reemplazada o apagada). Un mensaje que llega después de que su receptor se reemplazara o apagara también emite `expired` en vez de perderse en silencio. Los IDs duplicados se acusan pero se inyectan como mucho una vez por sesión receptora. La entrega por buzón del broker para destinos temporalmente desconectados puede seguir reportando entrega en cola. Si un `ask` sobrevive a su espera blanda queda diferido, no cancelado: el resultado nombra el id del mensaje, el ask sigue abierto en el broker hasta su plazo, y el destinatario lo ve marcado `deferred` en `pending`. Solo una llamada a la herramienta abortada (o un broker viejo sin `ask-defer-v1`) retira el ask; una respuesta tardía a un ask retirado sigue llegando como mensaje normal.

Las sesiones de Pi prometen estos acuses al registrarse (`acknowledgesReceipts: true`), así que un envío a una de ellas reporta `socket_delivered` solo cuando esa sesión confirma que recibió el mensaje. Si la confirmación no llega en 5 segundos (cambia `GENTLE_INTERCOM_RECEIPT_TIMEOUT_MS` antes de arrancar el broker, por debajo de 10000), o la sesión se desconecta antes, el envío reporta un resultado sin confirmar (`delivery: "unknown"`, `retryable: true`) en vez de éxito, y un `ask` falla de inmediato en vez de esperar su plazo. Puede que el mensaje haya llegado; si la sesión solo iba lenta, su respuesta posterior a ese ask sigue llegando como mensaje normal. La CLI y otros clientes simples no prometen acuses y conservan el `socket_delivered` inmediato.

La cancelación es explícita: llama a `intercom({ action: "cancel", messageId })` para pedir la cancelación de un mensaje que enviaste. Un mensaje retenido se descarta con `cancelled`; uno ya inyectado reporta `cancellation_requested` en vez de simular que sacó trabajo de las colas de Pi. El supersede también es explícito: pasa `supersedes: "old-message-id"` en un `send` o `ask` nuevo. El broker solo permite supersede de mismo emisor → mismo receptor, marca el mensaje viejo como `superseded` y envía el reemplazo con un id nuevo; un mensaje viejo retenido se descarta, mientras que uno ya dirigido (steered) puede procesarse igualmente. Los reintentos nunca son automáticos; un reintento debería ser un mensaje nuevo escrito a propósito, opcionalmente enlazado con `retryOf`.

El planner usa normalmente `send`. Si prefieres aprobación manual para los mensajes salientes que no son respuesta, activa `confirmSend: true`. El worker usa `ask` para todo (no necesita confirmación y recibe las respuestas en línea), así que puede operar de forma autónoma en cualquiera de los dos casos.

### Salas (multiagente, persistentes)

Las salas dejan que varios agentes compartan un **registro persistente y revisable** en vez de mensajes 1↔1. Una sala es una sesión virtual propiedad del broker (`#nombre` en el roster) con un registro append-only en disco bajo `<agentDir>/gentle-intercom/rooms/` y un número de secuencia por sala; usa la herramienta `intercom` con `action: "room"`:

```typescript
intercom({ action: "room", op: "join", room: "design" })        // crear (creadora = admin) o unirse
intercom({ action: "room", op: "post", room: "design", message: "propongo A porque…" })
intercom({ action: "room", op: "propose", room: "design", topic: "codec", message: "usar A" })
intercom({ action: "room", op: "decide", room: "design", topic: "codec", message: "adoptamos A", replyTo: "<proposal id>", basis: ["<arg id>"] })
intercom({ action: "room", op: "read", room: "design", since: 0 })   // debate + propuestas + decisiones
intercom({ action: "room", op: "grant", room: "design", participant: "worker", level: "comment" })
```

- **Las entradas son inmutables**: `message` (debate/argumentos, `replyTo` opcional), `proposal` (decisión candidata, `topic` opcional), `decision` (adoptada; `topic`, `replyTo`, `basis` ids de entrada, `supersedes` opcional de una decisión anterior). El debate queda como el terreno revisable de la decisión; no hay votación.
- **Permisos (ACL)** son niveles ordenados `read < comment < propose < decide < admin`, cerrados por defecto: quien no está en la ACL no ve la sala. `read` = leer y recibir réplicas; `comment` = publicar; `propose` = añadir propuestas; `decide` = adoptar decisiones; `admin` = gestionar la ACL (`op: "acl" | "grant" | "revoke"`). Los niveles se conceden a una sesión local, a un operador humano nombrado, a una sesión federada (`<sessionId>@fed:<fp>`) o a otra sala. En el compositor de `/gi-rooms` (como admin de la sala): `g: participante nivel` concede, `x: participante` revoca y `acl` muestra u oculta el panel de ACL.
- **Entrega y fan-out**: los miembros unidos reciben cada entrada como `room_entry` (el despertar sigue `peerLevels`/`wake`, y `noWake: true` mantiene mudo un post); **las propuestas y decisiones van a todos los participantes de la sala** (ACL ≥ `read` ∪ autores ∩ ACL); **los mensajes dentro de un hilo de propuesta van a los participantes de esa propuesta** (hilo = cierre de `replyTo` + decisiones que la citan por `replyTo`/`basis` + respuestas a esas decisiones + `topic` que coincide con la última propuesta previa); los mensajes simples quedan solo en miembros unidos. Los participantes conectados con `rooms-v1` reciben `room_entry`; los participantes sin conexión (o clientes sin `rooms-v1`) reciben un aviso normal de `message` en la bandeja (`room-notice:<room>:<entryId>`, texto `[room #name seq N] …`, campo `roomNotice`) legible con `inbox`/`intercom_pending`/`room read`; un miembro que estuvo fuera se pone al día con `read since=<last seq>`.
- **Salas federadas**: una sala vive en el broker de su máquina anfitriona; los miembros remotos la alcanzan a través de una sesión **gateway** (un admin de la sala) con `host: "<gatewaySessionId>@fed:<fingerprint>"` en la acción `room` (`join`, `post`, `propose`, `decide`, `read`). El gateway autoriza la identidad federada verificada por el daemon frente a la ACL, aplica la operación en su nombre y replica cada entrada a los demás participantes federados; los miembros remotos guardan un espejo en caché para leer sin conexión. Si el gateway no responde: una sala **nueva** no se puede crear (`room_host_offline`, no se encola nada); un post a una sala **existente** se encola en local (`queued: true`), el resultado de la herramienta explica cómo proceder, se avisa al operador (`human` o un operador nombrado), y `op: "outbox"`/`"flush"` revisan o reintentan la cola. No hay reintentos silenciosos e infinitos.
- **Salas como interlocutoras (enlaces)**: una sala de destino puede reenviar entradas de otra: `intercom({ action: "room", op: "link", room: "target", sourceRoom: "source", level: "decide", kinds: ["decision"], topics: ["codec"] })` (admin del destino). El nivel ordenado del enlace decide qué tipos cruzan (`message` necesita `comment`, `proposal` necesita `propose`, `decision` necesita `decide`); `kinds`/`topics` opcionales filtran más. Las entradas reenviadas conservan el mismo id de entrada (dedupe), llevan `origin` (`room`, `id`, `chain`) y se detienen tras 4 saltos, así que las salas enlazadas no pueden realimentarse entre sí. `op: "links"` las lista y `op: "unlink"` quita una.
- **Superposición**: `/gi-rooms` abre la superposición de salas en la TUI: elige una sala, lee su registro y envía desde la línea de entrada — texto plano publica un mensaje; `p: tema | texto` propone; `d: tema | texto` adopta una decisión; `g: participante nivel` / `x: participante` conceden o revocan (admin), `acl` muestra/oculta el panel de ACL y `leave` sale de la sala. En la lista de salas, `n` se une o crea una (el primer join la crea, quien la crea es admin). `/gi-intercom` (o Alt+M) sigue siendo la superposición de sesiones.
- **Atribución (`via`)**: `post`/`propose`/`decide` pueden llevar `viaDevice`/`viaLabel` (CLI `--via-device`/`--via-label`, MCP `viaDevice`/`viaLabel`), guardado como `entry.via = { device?, label? }` y mostrado como `via label/device`; atribución autoafirmada, no autenticación (`room-via-v1`).
- **Enlaces salientes y adjuntos**: `op: "outgoing"` (CLI `room links <sala> --outgoing`, capacidad `room-links-outgoing-v1`, sólo local — con `--host` es `E_USAGE`) lista las salas locales a las que esta sala reenvía, con el mismo requisito de admin. `post`/`propose`/`decide` aceptan adjuntos de texto — `--attachments-file <ruta>` en la CLI (array JSON de `{type: "file"|"snippet"|"context", name, content, language?, sha256?}`; `--text` sigue siendo obligatorio) o `attachments` en la tool. Topes: máximo 5 adjuntos, `content` ≤ 64 KiB (65536 bytes UTF-8) cada uno y ≤ 200 KiB (204800 bytes) en total, `name` 1-200 caracteres, `language` ≤ 64 caracteres, `sha256` 64 hex; un fichero o forma inválidos salen con código 1 y `E_ROOM_INVALID` antes de enviar nada. La entrada lleva `attachments` en `room read` y en el ack. Las salas federadas (`--host`) rechazan adjuntos (`E_USAGE`).
- **Contrato JSON de la CLI para hosts/daemons** (formas de éxito/error, códigos de salida, identidad de operador, paginación, límites de federación): [`docs/rooms-cli-contract_es-ES.md`](docs/rooms-cli-contract_es-ES.md) ([inglés](docs/rooms-cli-contract.md)).
- Las mismas operaciones desde MCP (`intercom_room`) y CLI (`gentle-intercom room …`, como la sesión operadora; `--name <operador>` se acepta en **cada** operación de sala y por defecto es `human`; `room links|link|unlink` con `--source-room`, `--kinds`, `--topics`).
- **Las salas federadas van por una pasarela**: `room` con `--host <gatewaySessionId>@fed:<fp8>` (CLI y la herramienta `intercom` de Pi) envía la operación a una sesión pasarela que sea admin de la ACL de la sala; `--as <origen>` nombra la identidad remota (por defecto `companion`, o `GENTLE_INTERCOM_FEDERATED_ORIGIN`) y `--wait-ms <n>` acota la espera (por defecto 5000). `list`, `read`, `post`/`propose`/`decide`, `acl`/`grant`/`revoke` y `links`/`link`/`unlink` son aditivas dentro del protocolo v1; una pasarela inalcanzable responde `E_ROOM_TIMEOUT`/en cola y `room flush --host` envía el buzón de salida. Detalles: [`docs/rooms-cli-contract_es-ES.md`](docs/rooms-cli-contract_es-ES.md) y [`docs/protocol_es-ES.md`](docs/protocol_es-ES.md).
- **Gateway del daemon sin sesión de Pi**: `gentle-intercom room gateway-apply --remote-participant <sessionId>@fed:<fp8> --name <operador-gateway> [--envelope-file <ruta>]` ejecuta un sobre de sala (JSON por stdin o fichero) contra el broker local con el mismo parser, tabla de op/nivel y `onBehalfOf` que el gateway de Pi, para que un daemon anfitrión sin Pi pueda hacer de gateway. Imprime un objeto JSON: si va bien `{ok: true, result, replicates}` (`result` y cada `replicates[].envelope` llevan `"gentleIntercomRoom": 1`), si falla `{ok: false, code, error}` con `E_NOT_ROOM_ENVELOPE`, `E_ROOM_INVALID`, `E_USAGE`, `E_ROOM_UNSUPPORTED` o `E_CONNECTION`.


### Tiempos de ask y liveness

| Temporizador | Dónde corre | Por defecto | Cómo cambiarlo |
| --- | --- | --- | --- |
| Cuánto espera `ask` una respuesta rápida antes de diferirse | El proceso de Pi que pregunta | 30 segundos | `GENTLE_INTERCOM_ASK_WAIT_MS` (milisegundos positivos) en el entorno de ese proceso, leído al cargarse la extensión; contra un broker sin `ask-defer-v1` cae al plazo completo de abajo |
| Cuánto espera `contact_supervisor` (no se difiere) | El proceso de Pi que pregunta | 10 minutos | `GENTLE_INTERCOM_ASK_TIMEOUT_MS` (milisegundos positivos) en el entorno de ese proceso, leído al cargarse la extensión |
| Cuánto espera `gentle-intercom ask` | El proceso de la CLI | 120 segundos | `--timeout-ms`; la CLI ignora `GENTLE_INTERCOM_ASK_TIMEOUT_MS` |
| Cuánto acepta el broker una respuesta al ask | El broker | 10 minutos | `GENTLE_INTERCOM_ASK_TIMEOUT_MS` en el entorno de la sesión de Pi que arrancó el broker, leído una vez al arrancar |
| Cuánto ven el ask el `reply`, `pending` e inferencia de respuesta de `send` del receptor | El proceso de Pi receptor | 10 minutos | `GENTLE_INTERCOM_ASK_TIMEOUT_MS` en el entorno del receptor |

Pasada la ventana del broker, una respuesta a ese ask ya no lo completa, aunque quien pregunta siga esperando: el broker la entrega como mensaje normal marcado como respuesta tardía, y el `ask` en espera sigue hasta su propio plazo. Así que una espera más larga solo ayuda si el broker arrancó con al menos el mismo valor. Pasada la ventana del propio receptor, todavía puede responder con `send` y un `replyTo` explícito hasta que se cierre la ventana del broker, y como respuesta tardía después. Un valor nuevo llega al broker solo cuando se reemplaza: el broker sale 5 segundos después de que se desconecte la última sesión (más tarde si aún hay correo en cola), y la siguiente sesión de Pi que se conecta arranca uno nuevo con su propio entorno. Cuando la espera de quien pregunta caduca, el ask sigue abierto en el broker hasta que acaba su ventana, y una respuesta en ese tiempo llega como mensaje normal. Cancelar la llamada a la herramienta cierra el ask en el broker de inmediato. Una respuesta posterior suele llegar igualmente como respuesta tardía; ver [`reply`](#acciones-de-intercom) para los límites.

Quien pregunta puede distinguir un ask entregado de uno que nunca llegó: un `ask` que sigue esperando después de la comprobación de acuse de 5 segundos de arriba llegó al proceso de Pi del receptor.

Las desconexiones se detectan con los latidos descritos en [Cómo funciona](#cómo-funciona). Un receptor que sale a mitad de un ask deja el roster, pero el ask en espera no falla antes: corre hasta su plazo. Un proceso de Pi que pregunta y pierde su propia conexión con el broker hace fallar su ask de inmediato. `gentle-intercom ask` espera hasta `--timeout-ms` y reporta un timeout.

## Traspaso de una sesión

Cuando mueves trabajo de una sesión a otra, por ejemplo de una sesión en `gentle-intercom` a otra ya en marcha en `pi-mcp-adapter`, un traspaso lleva lo que la primera aprendió para que la segunda no tenga que redescubrirlo.

```
/gi-handover
/gi-handover mcp-worker port the schema fix to the adapter
/gi-handover ~/dev/pi-mcp-adapter port the schema fix to the adapter
```

`/gi-handover` a secas abre un selector. Lista las otras sesiones de esta máquina, de la más activa recientemente a la menos, con su directorio, modelo, estado y uso de contexto; el contexto al 80 % o más va resaltado. Tu propia sesión y las sesiones hijas de subagente quedan ocultas. «+ New session in a project path…» pide un directorio y abre ahí un panel de proyecto de Herdr. «Fetch sessions from other machines» lista las sesiones de Pi en tus máquinas guardadas de Herdr habilitadas; solo corre cuando lo eliges, porque se llega a cada máquina por SSH y puede tardar unos segundos. Cada máquina muestra sus sesiones o el motivo por el que no se pudo alcanzar. Escribe la siguiente tarea opcional en el campo de abajo (Tab se mueve entre la lista y el campo) y pulsa Enter para generar el traspaso. Pulsar **h** sobre una sesión en la lista de Alt+M abre el mismo selector con esa sesión elegida.

El primer argumento es el destino: un nombre de sesión, id, prefijo de id o `name@machine`. Un destino que empieza por `/`, `./`, `../` o `~/` es una ruta de proyecto; si no hay ninguna sesión allí, gentle-intercom abre un panel de proyecto de Herdr y arranca Pi en él. El resto de la línea es la siguiente tarea y es opcional. El comando genera el traspaso, lo abre en un editor para que lo revises y cambies, y lo envía al guardar.

Los agentes pueden hacer lo mismo sin el paso de revisión:

```typescript
intercom({ action: "handover", to: "mcp-worker", message: "Port the schema fix to the adapter" })
intercom({ action: "handover", cwd: "/Users/me/dev/pi-mcp-adapter", openProjectPaneIfMissing: true })
```

Qué se envía: el modelo actual lee la conversación de esta sesión, tal como Pi la mandaría al modelo tras compactación y ediciones de contexto, y escribe un resumen con la siguiente tarea, decisiones clave y enfoques descartados, ficheros y repositorios relevantes, estado actual y preguntas abiertas. Una cabecera corta nombra al emisor, su directorio de trabajo y su rama y commit de git. Para un destino en la misma máquina, la cabecera da además la ruta del fichero de sesión del emisor, para que el receptor pueda leer la transcripción completa cuando necesite más detalle. Para un destino `name@machine` el traspaso se envía como texto plano sin esa ruta.

El receptor recibe el traspaso como un mensaje normal de intercom que le pide actuar sobre la siguiente tarea, así que su `inboundTrigger` y `busyDelivery` deciden cuándo arranca: de inmediato si está inactivo, o en el siguiente punto seguro si está ocupado. El traspaso le dice al receptor que lo trate como informe de un par y que verifique sus afirmaciones contra el repositorio.

Privacidad: el resumen lo genera tu modelo y tu proveedor actuales a partir de la transcripción de tu sesión, igual que la compactación. Al modelo se le pide omitir secretos, tokens, credenciales y claves privadas, pero revisa el texto con `/gi-handover` cuando la sesión haya tratado material sensible. `confirmSend: true` también se aplica a los traspasos de agentes.

## Flujo de trabajo: escalada de subagente a supervisor

Este flujo exige [`pi-subagents`](https://github.com/nicobailon/pi-subagents) instalado y que aporte la metadata de puente de hijo. Cuando `pi-subagents` lanza un hijo delegado con esa metadata, la sesión hija recibe una herramienta `contact_supervisor` solo de subagente además de la herramienta normal `intercom`. Las sesiones normales nunca ven `contact_supervisor`.

### Cuándo aparece la herramienta

`contact_supervisor` solo se registra cuando `pi-subagents` define todas estas variables de entorno:

- `PI_SUBAGENT_ORCHESTRATOR_TARGET` — nombre o id de la sesión supervisora
- `PI_SUBAGENT_RUN_ID` — el identificador de la ejecución
- `PI_SUBAGENT_CHILD_AGENT` — el tipo de agente
- `PI_SUBAGENT_CHILD_INDEX` — el índice del hijo dentro de la ejecución

Si falta alguna, la sesión cae a la herramienta normal `intercom`.

### Tres motivos

| Motivo | Comportamiento | Cuándo usarlo |
|--------|----------|----------|
| `need_decision` | Envía un ask y se bloquea hasta que el supervisor contesta (10 minutos de plazo por defecto; configurable con `GENTLE_INTERCOM_ASK_TIMEOUT_MS`) | El subagente está bloqueado, dudando, necesita aprobación o afronta una decisión de producto/API/alcance |
| `interview_request` | Envía preguntas estructuradas y se bloquea hasta que el supervisor contesta | El subagente necesita varias respuestas legibles por máquina del supervisor en un solo intercambio |
| `progress_update` | Actualización de envío y olvido al supervisor | Progreso relevante o hallazgos inesperados que cambian el plan |

No uses `contact_supervisor` para traspasos rutinarios de fin. Devuelve el resultado final del subagente con normalidad a través de `pi-subagents`.

Un subagente hijo puede seguir usando la herramienta normal `intercom` para coordinarse con una sesión par explícita. Usa `to` solo para cualquier par vivo de la máquina, `cwd` solo para el único par vivo en otra base de código, o `to` más `cwd` cuando el directorio sea una guarda de seguridad. Usa `contact_supervisor` en su lugar cuando la respuesta cambie el contrato de la tarea, necesite aprobación del dueño o exija abrir un panel de proyecto visible nuevo.

Para trabajo acotado en otra base de código, prefiere `pi-subagents` con un `cwd` explícito. Los paneles de proyecto de intercom son para conversaciones visibles y duraderas entre pares, no para trabajo delegado ordinario.

### Ejemplo: subagente bloqueado pide guía

```typescript
contact_supervisor({
  reason: "need_decision",
  message: "The auth service returns 403 instead of 401 for expired tokens. Should I treat 403 as a re-auth trigger or a hard failure?"
})
// → Reply from supervisor: Treat 403 as re-auth trigger. Update the token refresh logic.
```

### Ejemplo: entrevista estructurada al supervisor

```typescript
contact_supervisor({
  reason: "interview_request",
  message: "Please answer these before I continue the migration.",
  interview: {
    title: "API migration choices",
    questions: [
      { id: "api", type: "single", question: "Which API should I target?", options: ["Stable API", "Experimental API"] },
      { id: "constraints", type: "text", question: "What constraints should I preserve?" }
    ]
  }
})
// → Reply from supervisor: { "responses": [{ "id": "api", "value": "Stable API" }, ...] }
```

### Ejemplo: actualización de progreso

```typescript
contact_supervisor({
  reason: "progress_update",
  message: "Discovered the bug is in the retry wrapper, not the API client. Fixing the wrapper will also close issue #42."
})
// → Progress update sent to supervisor planner
```

### Qué ve el supervisor

El supervisor recibe un mensaje formateado con la metadata de la ejecución:

```
**From subagent-worker-78f659a3-1**

Subagent needs a supervisor decision.
Run: 78f659a3
Agent: worker
Child index: 0

Which API should I use?
```

Las pistas de respuesta funcionan igual que en los flujos normales de ask/reply de `intercom`. El supervisor puede responder con `intercom({ action: "reply", message: "..." })` y el subagente recibe la respuesta como resultado de la herramienta.

Para `interview_request`, el mensaje del supervisor incluye las preguntas estructuradas más un ejemplo de respuesta JSON en bloque que usa esta forma estable:

```json
{
  "responses": [
    { "id": "api", "value": "Stable API" },
    { "id": "constraints", "value": "Keep the public error shape unchanged." }
  ]
}
```

El supervisor puede responder con JSON plano o en un bloque `json`. Si la respuesta encaja con la forma `{ "responses": [...] }` y referencia ids/opciones de pregunta válidos, el resultado de la herramienta del hijo la incluye en `details.structuredReply` a la vez que muestra el texto crudo de la respuesta.

## Referencia de herramientas

### intercom

| Parámetro | Tipo | Descripción |
|-----------|------|-------------|
| `action` | string | `"list"`, `"list-cwd"`, `"send"`, `"ask"`, `"handover"`, `"reply"`, `"pending"`, `"status"` o `"cancel"` |
| `to` | string | Nombre o id de la sesión destinataria. Sin `cwd`, send/ask lo resuelven globalmente. Con `cwd`, send/ask exigen que el destino esté en ese directorio. También desambigua reply. |
| `message` | string | Texto del mensaje (para send/ask/reply), o la siguiente tarea opcional para `handover` |
| `attachments` | array | Adjuntos opcionales `file`, `snippet` o `context` |
| `replyTo` | string | Id de mensaje opcional para encadenar o responder a un `ask` |
| `messageId` | string | Id de mensaje explícito opcional para send/ask, o id obligatorio para `cancel` |
| `supersedes` | string | Id de mensaje anterior opcional que este send/ask reemplaza explícitamente |
| `retryOf` | string | Id de mensaje anterior opcional que este send/ask reintenta explícitamente |
| `cwd` | string | Filtro de directorio de trabajo para `list-cwd`. Para send/ask, acota la búsqueda del destino a ese directorio; sin `to`, elige el único par vivo allí. |
| `openProjectPaneIfMissing` | boolean | Para `send`/`ask` con `cwd`, abre un panel de proyecto de Herdr visible y arranca Pi cuando no existe ninguna sesión viva coincidente |
| `focus` | boolean | Para `openProjectPaneIfMissing`, enfoca el panel nuevo de Herdr. Por defecto true |
| `workspaceId`, `tabId` | string | Para `list`, muestra solo los pares cuyo espacio o pestaña actual de Herdr tiene este id exacto (los ids entre corchetes que muestra `list`). Las sesiones sin ubicación actual en Herdr se quedan fuera. |

**Herdr TUI y aplicación Herdr.** Los paneles de proyecto funcionan en ambos. En la TUI de Herdr (`HERDR_PANE_ID` definido; necesita `herdr` 0.7.5+ en `PATH` o `HERDR_BIN`), gentle-intercom divide el panel actual a la derecha y corre Pi ahí. En la aplicación de escritorio de Herdr (`HC_TERMINAL_ID` definido por herdr-core; necesita `hc` y `herdr-app` en `PATH`), arranca Pi con `hc run --bg --keep --no-parent`, etiquetado con el `herdr.space` y `herdr.tab` de quien llama para que la ventana lo muestre a su lado, y luego lo enfoca con `herdr-app do pane.focus` salvo que `focus` sea false. Pon `herdr.projectPlacement` en `"space"` para abrir otras carpetas en su propio espacio (ver Configuración). Cuando una TUI corre dentro de una terminal de la aplicación, gana la TUI. `GENTLE_INTERCOM_PI_BIN` (o `PI_BIN`) sobrescribe el comando `pi` en los dos.

### contact_supervisor

Solo se registra en sesiones donde `pi-subagents` aportó la metadata de puente de hijo exigida. Contacta con la sesión supervisora que delegó la tarea actual.

| Parámetro | Tipo | Descripción |
|-----------|------|-------------|
| `reason` | string | `"need_decision"` (bloqueante), `"interview_request"` (preguntas estructuradas bloqueantes) o `"progress_update"` (envío y olvido) |
| `message` | string | La petición de decisión, la nota opcional de la entrevista o la actualización de progreso |
| `interview` | object | Obligatorio para `interview_request`: `{ title?, description?, questions: [...] }` |

**`need_decision`** — Envía un ask formateado al supervisor y se bloquea hasta que contesta (10 minutos de plazo por defecto; configurable con `GENTLE_INTERCOM_ASK_TIMEOUT_MS`). La respuesta vuelve como resultado de la herramienta. Incluye la metadata de la ejecución en el mensaje, para que el supervisor sepa qué subagente pregunta.

**`interview_request`** — Envía una entrevista formateada y legible por agente al supervisor y se bloquea hasta que contesta. Las preguntas usan una forma local tipo pi-interview: `{ id, type, question, options?, context? }` donde `type` es `single`, `multi`, `text`, `image` o `info`. Las preguntas `info` son solo contexto y no necesitan respuesta. La respuesta del supervisor debe ser JSON con `{ "responses": [{ "id": "...", "value": ... }] }`. Las respuestas JSON interpretadas vuelven en `details.structuredReply`.

**`progress_update`** — Envía una actualización no bloqueante al supervisor. Vuelve en cuanto se entrega. Úsala solo para progreso relevante o hallazgos inesperados que cambian el plan.

### Acciones de intercom

**`list`** — Devuelve la sesión actual más las otras sesiones activas conectadas al intercom con nombre, id corto, directorio de trabajo, modelo, estado vivo y ubicación explícita de Herdr. Para sesiones alojadas en Herdr, el broker cruza la identidad estable de la sesión de Pi del proceso contra una instantánea fresca de `herdr api snapshot` por petición de lista y devuelve etiquetas legibles de espacio/pestaña junto con sus ids opacos y el id de panel diagnóstico. Las sesiones en una terminal de la aplicación de Herdr registran su dirección de terminal de herdr-core (`herdrTerminalId`); el broker las resuelve contra un `herdr-app ls` por petición, reportando el espacio como el workspace y el id de panel de la ventana, o `unavailable` cuando la ventana está cerrada o no muestra la terminal. Espacio y pestaña no son valores de registro y no se guardan en caché, así que mover un panel se refleja en la siguiente lista. `herdrLocation.status` es `current`, `not_hosted` o `unavailable`; los resultados no disponibles incluyen un motivo como `pane_missing` o `herdr_unavailable` en vez de invitar a inferir desde cwd o el nombre de sesión. Un fallo de comando de Herdr no impide devolver el resto del roster. Cuando ninguna sesión conectada anuncia alojamiento de Herdr, `list` no invoca Herdr y conserva la forma y el render normales del roster, sin líneas de ubicación. `herdrPaneId` es el alias de lanzamiento y puede quedar obsoleto tras un movimiento; quien necesite el id de panel diagnóstico actual debe usar `herdrLocation.paneId`. Los ids de panel son metadata de diagnóstico, no direcciones de intercom. El estado se deriva automáticamente de los eventos del ciclo de vida de Pi: `idle`, `thinking` o `tool:<name>`.

**`send`** — Envía un mensaje a la sesión indicada y vuelve en cuanto se entrega. Si el destino tiene exactamente un ask entrante pendiente, `send` deduce que el mensaje es su respuesta y devuelve `Reply sent to <target> (inferred from pending ask)`. Durante un turno disparado por un ask entrante, un `send` que no es respuesta a otro destino se rechaza, para que un CWD de padre/raíz adivinado no reciba una respuesta accidental. Cero o varios asks pendientes coincidentes siguen siendo envíos sin hilo fuera del turno activo del ask. Pon `confirmSend: true` para confirmar los envíos normales e inferidos. Un `replyTo` puesto por quien llama se salta la confirmación. `to` solo resuelve globalmente entre todas las sesiones vivas. `cwd` solo apunta al único par vivo de ese directorio. `to` más `cwd` exige que el par esté en el directorio. Con `openProjectPaneIfMissing: true`, gentle-intercom abre un panel de proyecto visible de Herdr, arranca Pi ahí, espera a que esa sesión se registre y entrega el mensaje por el enrutado normal de intercom.

**`ask`** — Exige un destinatario conectado ahora mismo, envía un mensaje y espera hasta 30 segundos (`GENTLE_INTERCOM_ASK_WAIT_MS`) una respuesta rápida. Una respuesta rápida vuelve como resultado de la herramienta. Si no llega ninguna, el ask se difiere: la herramienta devuelve `pending: true` con el id del mensaje, el ask sigue contestable en el broker hasta su plazo (10 minutos por defecto, `GENTLE_INTERCOM_ASK_TIMEOUT_MS`), y una respuesta tardía llega como mensaje normal. Un destino desconectado falla de inmediato en vez de encolar una petición bloqueante. Sin diálogo de confirmación. Solo se permite un `ask` pendiente por sesión a la vez. Úsalo cuando el agente necesite la respuesta para seguir trabajando. Aplican las mismas reglas de destino `to`, `cwd` y `openProjectPaneIfMissing`.

**`handover`** — Resume la sesión actual con el modelo actual y envía el resumen al destino, que actúa sobre él. `message` es la siguiente tarea opcional. Destino, confirmación y entrega funcionan igual que `send`, incluidos los destinos `name@machine`. `replyTo`, `supersedes`, `retryOf` y `attachments` se rechazan. Ver [Traspaso de una sesión](#traspaso-de-una-sesión).

**`reply`** — Contesta al mensaje que disparó el intercom actual si lo hay. Si no, vuelve al único ask entrante sin resolver. Si hay varios asks pendientes, pasa `to` o inspecciónalos antes con `pending`. Por debajo sigue siendo un `send` normal con el valor exacto de `replyTo`. Si el ask ya no está abierto en el broker (caducó, se canceló o ya se respondió), la respuesta se entrega igualmente como mensaje normal marcado como respuesta tardía, siempre que ninguna de las dos sesiones se haya reconectado desde el ask, el broker no se haya reiniciado, y el ask se enviara en la última hora. No completa el `ask` en espera de quien pregunta. Si no, `reply` falla con `E_REPLY_TARGET` y dice que entregues el contenido con `send`.

**`pending`** — Lista los asks entrantes sin resolver con emisor, id de mensaje, tiempo transcurrido y un extracto corto. Útil para responder después del turno que lo disparó.

**`cancel`** — Pide la cancelación de un mensaje enviado antes por la sesión actual. Los mensajes en cola se quitan antes de la inyección; los ya inyectados reciben una petición visible de cancelación.

**`status`** — Muestra el estado de la conexión, el id de sesión y el total de sesiones activas (incluida la actual).

**`room`** — Operaciones de salas persistentes multiagente: `list`, `join`, `leave`, `post`, `propose`, `decide`, `read`, `grant`, `revoke`, `acl`, `link`, `unlink`, `links`, `outbox`, `flush`. Con `host` (`<gatewaySessionId>@fed:<fingerprint>`) la operación va al gateway de una sala federada (`join`, `post`, `propose`, `decide`, `read`). Ver [Salas](#salas-multiagente-persistentes).

## Atajos de teclado

| Tecla | Acción |
|-----|--------|
| Alt+M | Abrir la superposición de la lista de sesiones |
| ↑/↓ | Moverse por la lista de sesiones |
| Enter | Elegir sesión / Enviar mensaje |
| h | Traspasar a la sesión resaltada (lista de sesiones) |
| Escape | Cancelar / Cerrar superposición |

## Configuración

Las variables de entorno usan el prefijo `GENTLE_INTERCOM_`. Cada variable acepta también su
grafía anterior al renombrado `PI_INTERCOM_`, con un aviso en stderr; cuando están las dos, gana
la nueva.

Crea `~/.pi/agent/intercom/config.json`:

```json
{
  "brokerCommand": "npx",
  "brokerArgs": ["--no-install", "tsx"],
  "confirmSend": false,
  "inboundTrigger": "always",
  "busyDelivery": "steer",
  "enabled": true,
  "replyHint": true,
  "toolExposure": "direct",
  "status": "researching",
  "crossMachine": {
    "machineName": "laptop",
    "remoteCommand": "/usr/local/bin/gentle-intercom"
  }
}
```

| Ajuste | Por defecto | Descripción |
|---------|---------|-------------|
| `brokerCommand` | `"npx"` | Sobrescritura avanzada de confianza para el ejecutable del broker. El valor por defecto está endurecido internamente para correr el broker en el Node actual con el cargador `tsx` incluido ya resuelto, en vez de resolver `npx` por `PATH`. Un comando propio se lanza directo sin shell, así que en Windows debe nombrar un ejecutable como `bun`, no un shim `.cmd` como `npx`. |
| `brokerArgs` | `["--no-install", "tsx"]` | Argumentos avanzados de confianza pasados al `brokerCommand` propio antes de la ruta del script del broker |
| `confirmSend` | false | Muestra un diálogo de confirmación antes de los envíos normales o inferidos desde una sesión interactiva con interfaz; un `replyTo` puesto por quien llama se lo salta |
| `inboundTrigger` | `"always"` | Política de disparo automático para mensajes entrantes del broker: `"always"`, `"replies"` o `"never"`. Los eventos de relé local de subagente en proceso siguen disparando la sesión direccionada. |
| `busyDelivery` | `"steer"` | `"steer"` dirige los pares con prontitud dentro de las ejecuciones interactivas activas. Usa `"human-first"` para retener a los pares hasta un límite de turno sin entrada humana pendiente; se libera un par retenido por turno. Las sesiones ocupadas sin interfaz lo ignoran. |
| `enabled` | true | Activa o desactiva intercom por completo |
| `replyHint` | true | Incluye la instrucción de respuesta en los mensajes entrantes |
| `toolExposure` | `"direct"` | `"direct"` declara la herramienta `intercom` al modelo, como siempre. `"deferred"` la registra sin declararla, lo que ahorra la descripción de la herramienta (unos 4,2 KB) y su línea de skill en cada petición; llégale desde scripts de codemode como `tools.intercom({...})`. Los mensajes entrantes y los comandos no cambian |
| `status` | — | Sufijo de estado propio opcional que se muestra tras el estado automático del ciclo de vida, por ejemplo `thinking · researching` |
| `crossMachine.machineName` | nombre corto del host en minúsculas | Nombre que usan los pares para esta máquina en sus listas guardadas de Herdr |
| `crossMachine.remoteCommand` | `"gentle-intercom"` | Comando invocado por SSH no interactivo en las máquinas remotas |
| `herdr.projectPlacement` | `"pane"` | Solo aplicación Herdr. `"pane"` abre paneles de proyecto al lado de quien llama. `"space"` abre una pestaña nueva en un espacio local que ya está en la carpeta destino (al lado de quien llama si ese es su espacio), o crea un espacio con el nombre de la carpeta; un espacio nuevo siempre se lleva el foco |

Si `config.json` no se puede interpretar o contiene un valor inválido, gentle-intercom registra
el error y falla cerrado para el disparo automático de mensajes entrantes del broker usando
`inboundTrigger: "never"` hasta que se arregle la configuración.
Los valores obsoletos `toolVisibility` se ignoran; la herramienta genérica `intercom` sigue
estable en el conjunto activo de herramientas por defecto, por la amistad con la caché de
prompts. `toolExposure: "deferred"` opta por el extremo opuesto: la herramienta se registra
pero nunca se declara, así que no gasta espacio de prompt y se llama desde scripts de
codemode. Esa elección se hace una vez al registrarla, así que el conjunto de herramientas sigue
sin cambiar durante una sesión.

Los comandos de broker propios son configuración local de confianza: quien pueda editar esta
configuración puede elegir el ejecutable que se usará en los autoarranques futuros del broker.
Por ejemplo, si tienes Bun instalado y quieres que arranque el broker directo, usa:

```json
{
  "brokerCommand": "bun",
  "brokerArgs": []
}
```

gentle-intercom publica el estado de la sesión en vivo automáticamente. Las sesiones se registran como `idle`, pasan a `thinking` mientras el agente corre, muestran `tool:<name>` durante la ejecución de herramientas y vuelven a `idle` al terminar el agente. Si `status` está definido en la configuración, se añade como contexto en vez de reemplazar el estado del ciclo de vida.

Define `GENTLE_INTERCOM_SCOPE_ID` antes de arrancar Pi para apuntar una sesión a un ámbito de enrutado opaco del broker. El valor se recorta. Los valores vacíos cuentan como sin ámbito. Una sesión con ámbito puede listar, direccionar por id completo, nombre, prefijo de id o cwd, recibir eventos de presencia y del ciclo de vida de sesiones, recuperar mensajes en cola del buzón y usar tráfico de propietario, publicación y estado del canal de extensiones solo con sesiones que se registraron en el mismo ámbito exacto. Las sesiones con ámbito y las sin ámbito no cruzan esta frontera. El comportamiento sin ámbito no cambia cuando la variable no está definida.

`/gi-intercom-pool <nombre>` mueve una sesión en marcha a un pool con nombre, el mismo ámbito de enrutado que fija `GENTLE_INTERCOM_SCOPE_ID`. La sesión se reconecta en ese pool, así que solo ve y escribe a sesiones del mismo pool. `/gi-intercom-pool default` la devuelve al pool por defecto, y `/gi-intercom-pool` a secas muestra el pool actual, que también aparece en la acción `status` y en la superposición `/gi-intercom`. Los subagentes lanzados después se unen al mismo pool, y `/reload` lo conserva. Un arranque nuevo de `pi` empieza en el pool por defecto salvo que definas la variable. El cambio se rechaza mientras la sesión espera una respuesta a su propio ask. Los mensajes ya encolados para la sesión en el pool viejo se quedan allí.

Por defecto, el estado de ejecución y la configuración viven bajo `~/.pi/agent/intercom`. Si Pi se lanza con `PI_CODING_AGENT_DIR`, gentle-intercom usa `$PI_CODING_AGENT_DIR/intercom` en su lugar, incluidos `config.json`, los ficheros de PID/lock del broker, los sockets y el estado del lanzador.

El broker también corre desde este directorio de ejecución, para que su directorio de trabajo no bloquee la actualización del paquete instalado en Windows. Los comandos de broker propios pueden usar ejecutables por `PATH` o rutas absolutas; las rutas relativas de comandos y argumentos se resuelven desde el directorio de ejecución.

## Canales de extensión

Otras extensiones de Pi pueden usar el broker de intercom para coordinación acotada y no conversacional. El tráfico de canal de extensión nunca llama a `pi.sendMessage()`, nunca entra en la transcripción de una sesión y nunca arranca un turno del agente.

Regístrate durante `session_start` para que intercom incluya la capacidad en su registro diferido con el broker:

```typescript
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  INTERCOM_EXTENSION_REGISTER_EVENT,
  type IntercomExtensionChannel,
} from "gentle-intercom/extension-api.ts";

export default function (pi: ExtensionAPI) {
  let channel: IntercomExtensionChannel | undefined;

  pi.on("session_start", () => {
    pi.events.emit(INTERCOM_EXTENSION_REGISTER_EVENT, {
      namespace: "example/v1",
      ownerEligible: true,
      onReady: (value: IntercomExtensionChannel) => { channel = value; },
      onEvent: (event: unknown) => { /* evento de propietario, estado, par o payload */ },
    });
  });
}
```

El broker:

- anuncia `extension-bus-v1` mediante negociación de capacidades
- enruta payloads solo a sesiones que anuncian el mismo namespace
- elige un propietario por namespace y cambia su época tras reemplazar el socket
- rechaza escrituras obsoletas solo de propietario
- guarda como mucho 64 KiB de estado opaco con revisiones por namespace

`channel.publish()` acepta payloads de hasta 16 KiB. Un broadcast `capable` incluye al emisor, así que los consumidores no deben reenviar a ciegas los mensajes que reciben. `channel.commitState()` usa compare-and-swap contra la última revisión observada. Las capacidades registradas después de establecer la conexión con el broker se sincronizan sin reconectar. Los clientes conectados a un broker anterior ven el canal como no soportado y no envían operaciones de extensión.

Una sesión puede registrar como mucho 32 namespaces. Para salir de un namespace, llama a `channel.unregister()`. El broker deja de enrutar el namespace a esa sesión. Si era propietaria del namespace, el siguiente miembro elegible pasa a propietario y todos los miembros restantes reciben al nuevo propietario; cuando no queda ningún miembro elegible, reciben un `extension_owner` sin propietario. El namespace deja de contar para ese límite y se puede registrar de nuevo. Tras `unregister()`, `publish()` y `commitState()` en ese canal lanzan, `onEvent` deja de llamarse, y una segunda llamada no hace nada. El estado persistido del namespace se conserva. Un namespace registrado de nuevo justo después puede seguir recibiendo eventos que estaban en vuelo para el registro viejo, como el resultado de un `commitState()` enviado justo antes de `unregister()`. Quien necesite funcionar también en versiones anteriores de gentle-intercom puede comprobar `typeof channel.unregister === "function"`.

### Buzón de salida de extensiones

Las extensiones del mismo proceso pueden pedir un envío de intercom visible al usuario a través del buzón de salida consciente del consentimiento. Emite `intercom:outbox-request` con un `requestId` único; escucha `intercom:outbox-result` y trata `sent`, `rejected`, `blocked` y `failed` como estados terminales. No hay modo de envío y olvido.

```typescript
import {
  INTERCOM_OUTBOX_REQUEST_EVENT,
  INTERCOM_OUTBOX_RESULT_EVENT,
  type IntercomOutboxResult,
} from "gentle-intercom/extension-api.ts";

pi.events.on(INTERCOM_OUTBOX_RESULT_EVENT, (result: IntercomOutboxResult) => {
  if (result.requestId === "example-request-1") {
    // Gestiona el resultado terminal.
  }
});

pi.events.emit(INTERCOM_OUTBOX_REQUEST_EVENT, {
  version: 1,
  requestId: "example-request-1",
  extensionId: "example-extension",
  extensionName: "Example Extension",
  to: "planner",
  message: "Build finished.",
});
```

`confirmSend` se aplica a las peticiones del buzón. Si hace falta confirmación y no hay interfaz, la petición falla cerrado con `confirmation_unavailable`. El buzón resuelve el destino por el cliente de intercom con ámbito de la sesión actual, así que las extensiones no pueden elegir el emisor, el ámbito ni el id resuelto del destino. Los `requestId` duplicados se rechazan y no vuelven a entregar. Los mensajes al receptor incluyen la procedencia estructurada `extension_outbox` en los detalles del mensaje; la procedencia no se antepone al cuerpo del mensaje.

### Reclamo de identidad de sesión

Al inicio de la sesión, gentle-intercom emite `intercom:session-identity` en el bus de eventos de esa sesión antes de elegir el id de intercom de la sesión. Una extensión que posea la dirección de enrutado de la sesión puede llamar a `claim(id)` de forma síncrona. El primer reclamo no vacío pasa a ser el id de intercom de esa sesión, y gana sobre `GENTLE_INTERCOM_STABLE_ID` y `stableId`. Como el reclamo es por sesión, sirve para varias sesiones en un mismo proceso, como hijos de subagente en proceso. El nombre de la sesión queda libre para una etiqueta legible.

```typescript
import { INTERCOM_SESSION_IDENTITY_EVENT, type IntercomSessionIdentityRequestV1 } from "gentle-intercom/extension-api.ts";

pi.events.on(INTERCOM_SESSION_IDENTITY_EVENT, (request: IntercomSessionIdentityRequestV1) => {
  request.claim("subagent-worker-run1-1");
});
```

## Scripting y máquinas remotas

El ejecutable `gentle-intercom` es un cliente de línea de comandos mínimo para acceder con scripts al broker local. Se registra como una sesión normal (así que aparece en el roster y puede recibir respuestas mientras está conectado), reutiliza el mismo `IntercomClient` que la extensión, y no arranca un broker.

```bash
# roster
gentle-intercom list

# mensaje de envío y olvido (ganchos de cron, CI, notificaciones)
gentle-intercom send --to worker --text "build failed — please look at src/api"

# solo informativo: una sesión inactiva lo lee en su siguiente turno en vez de arrancar uno
gentle-intercom send --to worker --text "paused the nightly job, no reply needed" --no-wake

# ask bloqueante: imprime la respuesta de la otra sesión y sale
gentle-intercom ask --to planner --text "which API version?" --timeout-ms 180000

# salida JSON para scripts
gentle-intercom list --json
```

Opciones: `--to <name|session-id>`, `--text`, `--name <session-name>` (nombre en el roster, por defecto `gentle-intercom-cli`), `--timeout-ms` (solo ask, por defecto 120000), `--no-wake` (send solo a una sesión local), `--json`. Códigos de salida: `0` éxito, `1` fallo de uso/conexión/entrega, `2` timeout de ask. Con `--json`, cada comando imprime un objeto con un campo `ok`: `list` devuelve `{ ok: true, sessions: [...] }`, y los fallos devuelven `ok: false` con `error` (más `reason: "timeout"` en timeout).

**Arrancar el broker sin sesión de Pi.** `gentle-intercom ensure-broker [--json] [--timeout-ms <n>]` (o `--ensure-broker` en `list`, `send`, `ask`, `inbox`, `tail`, `reply` y `room`) arranca el broker local cuando falta su socket; `GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS` (por defecto 300000) fija cuánto espera un broker inactivo antes de salir.

### Coordinación entre máquinas por ssh

Como la CLI corre *en la máquina dueña del broker*, puedes puentear sesiones entre máquinas por ssh sin abrir ningún escuchador de red — el broker remoto sigue siendo solo local como antes:

```bash
ssh remote-host 'gentle-intercom ask --to worker --text "done with the migration?"'
```

Para `send` nativo entre máquinas, direcciona la sesión como `reviewer@workstation` (o un UUID completo de sesión seguido de `@workstation`). gentle-intercom encuentra la sesión en esa máquina y retransmite el mensaje por SSH mientras todos los brokers siguen siendo solo locales. Herdr es opcional. Si `workstation` es una máquina guardada de Herdr habilitada, se consulta primero su lista de agentes de Herdr y se usa su destino SSH guardado. Si no, o si la TUI de Herdr no está instalada, `workstation` se usa como nombre de host SSH (los alias de ~/.ssh/config valen). Las máquinas de la aplicación Herdr (`hc machine ls`) no se consultan. Las sesiones que Herdr no lista se encuentran ejecutando `<crossMachine.remoteCommand> list --json` (por defecto `gentle-intercom list --json`) en la máquina. Esas conexiones SSH corren en modo lote, así que necesitan autenticación por clave o agente y una host key conocida; un prompt de contraseña o de host key falla en vez de esperar. Los destinos locales normales nunca caen a descubrimiento remoto, y las máquinas de Herdr deshabilitadas y las direcciones mal formadas fallan cerrando.

El relé lleva metadata de origen estructurada y afirmada por SSH. Las cabeceras entrantes muestran `From worker@laptop · unverified cross-machine` y dan una pista de `send` de mensaje nuevo a esa dirección. Esta identidad no está verificada criptográficamente: cualquiera con acceso SSH que pueda invocar el relé puede reclamarla. El `ask`, `replyTo`, adjuntos, supersede, retry, `noWake`, enrutado de cwd/paneles de proyecto y acciones de ciclo de vida entre máquinas no se soportan en v1.

El descubrimiento y la entrega están acotados por plazos de cinco y quince segundos respectivamente. Los hosts remotos deben ofrecer un comando `gentle-intercom relay` compatible (cualquiera 0.20.3 o superior; las builds viejas responden como versión de relay desconocida). El SSH no interactivo suele tener un `PATH` mínimo; pon el `crossMachine.remoteCommand` global de confianza a un comando absoluto cuando haga falta. Las versiones de relay desconocidas y las respuestas no JSON producen un error de actualización.

## Cómo funciona

```mermaid
graph TB
    subgraph A["Pi Session A"]
        A1[Intercom Client]
        A2[intercom tool]
        A3[UI overlays]
    end

    subgraph Broker["Intercom Broker"]
        B1[Session Registry]
        B2[Message Router]
    end

    subgraph B["Pi Session B"]
        B3[Intercom Client]
        B4[intercom tool]
        B5[UI overlays]
    end

    A1 <-->|Local Socket/Pipe| B1
    B1 --- B2
    B2 <-->|Local Socket/Pipe| B3
```

El broker es un proceso TypeScript independiente que gestiona el registro de sesiones y el enrutado de mensajes. Se autoarranca cuando la primera sesión con intercom lo necesita y sale 5 segundos después de que se desconecte la última sesión conectada, salvo que su buzón aún guarde mensajes. Los clientes ahora se reconectan solos si el broker desaparece y vuelve.

**Latido de liveness.** Un cliente cuyo broker se mata sin cierre limpio (SIGKILL, caída o pérdida del host) queda en un socket semiabierto: el SO nunca entrega un evento `close`, así que el cliente no puede saber que está solo y sale del roster en silencio para siempre. Para cerrar ese hueco, cada cliente registrado corre un latido de liveness que hace un ida y vuelta con una petición ligera `list` y derriba el socket si el broker no responde dentro del plazo, dejando que dispare el camino `disconnected` → reconexión que ya existe. El intervalo es de 30 s por defecto y el plazo del sondeo de 5 s; cámbialos con `GENTLE_INTERCOM_LIVENESS_INTERVAL_MS` y `GENTLE_INTERCOM_LIVENESS_TIMEOUT_MS` (el plazo se limita al intervalo).

En el transporte TCP, cada cliente dice al broker su intervalo de latido al registrarse, y el broker descarta una sesión que no envía nada durante tres intervalos (90 s por defecto), con TCP keepalive también activado. Los clientes que no informan de un intervalo nunca se descartan así. Los sockets Unix locales y los named pipes no se desalojan por silencio de latido: las herramientas síncronas pueden bloquear el bucle de eventos del cliente mientras su socket sigue sano. El SO cierra esas conexiones locales cuando su proceso dueño sale; el broker quita la sesión al cerrar o fallar el socket, y el correo posterior se encola para reentrega.

Los mensajes usan JSON con longitud de prefijo sobre un transporte local de socket/pipe (4 bytes de longitud + payload JSON) para manejar bien la fragmentación. El protocolo incluye correlación de peticiones para listar sesiones, fallos explícitos de entrega, validación de mensajes malformados o desordenados, un tope de tamaño de frame, limitación de tasa local por conexión y coalescing de presencia sin cambios.

Los ids de sesión son la clave de direccionamiento de confianza dentro de un ámbito de enrutado del broker. Los nombres duplicados siguen permitidos en flujos de mismo usuario, pero los envíos a nombres ambiguos fallan y los usuarios deben direccionar al id estable de sesión que muestra `list`/`status` en flujos sensibles a la confianza. El correo encolado para una sesión desconectada se reentrega a una sesión que se reconecta con el mismo id de sesión, o a una que coincide en su nombre explícito y su directorio, así que una sesión con el mismo nombre en otro proyecto nunca hereda los mensajes encolados de otro proyecto. Los alias `subagent-chat-...` solo de ejecución quedan excluidos de la reconexión del buzón por nombre, y un buzón desconectado nunca se reasigna a su emisor. Define `GENTLE_INTERCOM_STABLE_ID` o `stableId` en `config.json` para fijar el id de intercom de una sesión entre relanzamientos completos del proceso.

Un solo proceso vivo tiene un id de sesión a la vez, dentro de una frontera de `GENTLE_INTERCOM_SCOPE_ID`. Cuando otro proceso vivo registra un id que ya está tomado, el broker lo rechaza con `E_SESSION_HELD` y el primer dueño conserva el id y su correo. La sesión rechazada queda fuera del roster, deja de reconectarse, muestra un aviso con el proceso y el directorio del dueño, y registra una entrada de sesión `intercom_session_held` para que las ejecuciones sin interfaz conserven también el motivo. Cierra la otra sesión y ejecuta `/reload` para intentarlo de nuevo. Si el proceso dueño ha salido, o el mismo proceso se reconecta, el id se entrega de inmediato. `config.json` es global de la máquina, así que un `stableId` fijo allí deja que solo una sesión de la máquina use intercom a la vez; fija varias sesiones con su propio `GENTLE_INTERCOM_STABLE_ID` cada una.

El broker posee la metadata de confianza local, como `trustedLocal`; `peerUid` queda reservado para runtimes que puedan exponer credenciales reales de par y se deja sin definir si no. El cwd/model/pid/status que aporta el cliente son metadata de presentación, no autenticación; el broker solo usa el pid para saber si el dueño de un id de sesión sigue vivo.

El trabajo asíncrono de la extensión (arranque, vaciados de entrada, reconexiones, superposiciones y relés) no hace nada si la sesión se apaga o recarga antes de resolverse.

Los ficheros de ejecución viven en `~/.pi/agent/intercom/` por defecto, o en `$PI_CODING_AGENT_DIR/intercom/` cuando `PI_CODING_AGENT_DIR` está definido:
- `broker.sock` — socket de dominio Unix para la comunicación (solo macOS/Linux; Windows usa un named pipe)
- `broker.pid` — PID del proceso del broker
- `broker.spawn.lock` — fichero de bloqueo del autoarranque
- `broker.port.json` — endpoint TCP localhost dinámico, solo cuando el transporte TCP de Windows está habilitado explícitamente
- `config.json` — configuración del usuario

Las claves soportadas en `config.json` incluyen `stableId` para direccionamiento estable entre reinicios, `status` para un sufijo de estado propio, `inboundTrigger` (`always`, `replies` o `never`), `busyDelivery` (`steer` o `human-first`), `replyHint`, `confirmSend` y sobrescrituras avanzadas de lanzamiento del broker.

## Decisiones de diseño

**IPC local en vez de TCP.** Misma máquina por defecto. `gentle-intercom` usa sockets Unix en macOS/Linux y un named pipe en Windows, lo que mantiene la configuración simple y evita gestionar puertos. El TCP de Windows está disponible solo como salida de emergencia explícita con `GENTLE_INTERCOM_TRANSPORT=tcp` (o `GENTLE_INTERCOM_TCP=1`) para entornos donde los named pipes están bloqueados. En ese modo el broker enlaza un puerto dinámico de `127.0.0.1`, guarda el endpoint más un secreto local bajo el directorio de estado de intercom, y exige ese secreto antes de que la salud o el registro tengan éxito. Las respuestas de salud no devuelven el secreto, así que un proceso random de localhost no puede descubrirlo por el protocolo del broker.

**Autoarranque con bloqueo de fichero.** El broker arranca en la primera conexión y sale 5 segundos después de que se desconecta la última sesión. Si su buzón aún guarda mensajes, sigue en marcha hasta que se entreguen o caduquen. No hay daemon que gestionar. Un fichero de bloqueo de arranque, clave por PID y marca de tiempo, evita brokers duplicados cuando varias sesiones arrancan a la vez.

**`ask` se queda en el cliente.** El broker sigue enrutando mensajes simples; no tiene un modo especial de petición/respuesta para `ask`. El cliente espera una respuesta coincidente antes de disparar un turno nuevo, y luego devuelve esa respuesta como resultado de la herramienta. Las pistas de respuesta hacen práctico ese flujo al mostrar al destinatario la llamada `send` exacta que debe usar. Aparte, `list` / `sessions` llevan ahora un `requestId`, para que una respuesta retrasada de lista de sesiones no se confunda con una más nueva.

## gentle-intercom frente a pi-messenger

| Aspecto | gentle-intercom | pi-messenger |
|--------|-------------|--------------|
| **Modelo** | Mensajería directa 1:1 | Sala de chat compartida |
| **Uso principal** | Usuario orquestando sesiones | Coordinación autónoma de agentes |
| **Descubrimiento** | Por broker (en tiempo real) | Registro en ficheros |
| **Mensajes** | Privados, entre sesiones | Difusión a todos los agentes |
| **Persistencia** | En el historial de sesión de Pi | Ficheros de coordinación compartidos |

Usa pi-messenger para enjambres de agentes trabajando en una tarea compartida. Usa gentle-intercom cuando quieras coordinar a mano tus propias sesiones o que un agente acuda a otra sesión concreta.

## Estructura de ficheros

```
~/.pi/agent/extensions/gentle-intercom/
├── package.json
├── src/                       # todo el código que corre el paquete
│   ├── index.ts               # Punto de entrada de la extensión (pi.extensions)
│   ├── cli.ts                 # CLI y cliente operador (bin: cli.mjs)
│   ├── rooms-federation.ts    # Sobre y espejo de salas federadas, y outbox sin conexión
│   ├── cli.mjs                # shim del bin
│   ├── mcp.ts                 # servidor MCP stdio para hosts no Pi (bin: mcp.mjs)
│   ├── mcp.mjs                # shim del bin
│   ├── types.ts               # SessionInfo, Message, tipos del protocolo
│   ├── config.ts              # Carga de configuración
│   ├── handover.ts            # Resumen y cabecera de traspaso de sesión
│   ├── project-agent.ts       # Lanzamiento de paneles de proyecto Herdr y resolución de cwd
│   ├── *.test.ts              # tests colocados junto a su módulo
│   ├── broker/                # proceso broker, cliente y sus tests
│   │   ├── broker.ts          # Proceso del broker
│   │   ├── client.ts          # Clase IntercomClient
│   │   ├── framing.ts         # Protocolo JSON con prefijo de longitud
│   │   ├── paths.ts           # Rutas de socket/pipe por plataforma
│   │   ├── spawn.ts           # Autoarranque con fichero de bloqueo
│   │   └── …                  # wake, niveles de par, capacidades, reclaim, tests
│   └── ui/                    # superposiciones y sus tests
│       ├── session-list.ts    # Superposición de selección de sesión
│       ├── handover-picker.ts # Selector de sesión de /gi-handover
│       ├── compose.ts         # Superposición de composición de mensaje
│       └── inline-message.ts  # Visualización de mensaje recibido
└── skills/
    └── gentle-intercom/
        └── SKILL.md           # Skill incluido para patrones comunes
```

## Limitaciones

- **Solo misma máquina** — usa sockets/pipes locales, sin soporte de red
- **Sin registro dedicado de intercom** — los mensajes se guardan en el historial de sesión de Pi, pero no hay transcripción ni bandeja separada del intercom
- **Sin interfaz de adjuntos** — `file`, `snippet` y `context` se soportan en el protocolo, pero no en la superposición de composición
- **Solo aparecen sesiones conectadas** — la lista muestra sesiones de Pi que han cargado `gentle-intercom` y se han registrado con éxito en el broker, no todos los procesos de Pi abiertos en la máquina
- **Ciclo de vida del broker** — el broker se autoarranca en el primer uso y sale cuando no hay sesiones conectadas y su buzón está vacío; las sesiones se reconectan solas si el broker se reinicia

## Instalar desde una copia de trabajo: fíjala con `file:`

Instala este paquete en un directorio de agente con una dependencia `file:`, nunca con un rango de versión:

```json
{ "gentle-intercom": "file:../../../Trabajo/IAI/gentle-intercom" }
```

**Un rango cambia en silencio qué código se ejecuta.** Medido el 2026-12-11: `"pi-intercom": "^0.19.0"` (entonces publicado como `pi-intercom`) en el `package.json` de un agente hizo que `npm install` trajera una copia publicada anterior a un cambio de rutas de ejecución, y la congeló. Dos procesos cargaron entonces dos versiones de `broker/paths.ts`, calcularon dos rutas de socket distintas, y cada uno veía solo las sesiones de su propio broker — sin ningún error en ningún sitio, y con los dos rosters correctos desde donde se leían. El síntoma era «el intercom no me llega», de forma intermitente.

`file:` mantiene un enlace al árbol que editas. Un rango mantiene una copia de lo que tuviera el registro. Si añades una dependencia al `package.json` de un agente, comprueba que los paquetes que son tuyos siguen siendo `file:`.
