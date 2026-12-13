---
okf_version: "0.2"
author: process:sofy-01a2117c
generated:
  by: process:sofy-01a2117c
  at: "2026-12-11"
type: log
title: "Bitácora del ciclo 2026-12-11 — el intercom, reparado"
description: Ocho horas, tres bugs de entrega propios, seis ramas del wake medidas, y una causa raíz que era un rango de versión.
tags: [intercom, depuracion, wake, brokers, postmortem]
---

# Bitácora del ciclo 2026-12-11 — el intercom, reparado

## 1. Qué pidió el usuario

Ricardo: *«estamos teniendo problemas con el intercom ¿puedes echarle un vistazo verificar?»*

Después, cuando los primeros intentos fallaron: *«PON todos los puntos de debug necesarios para saber donde rompe de una jodida vez, 1 o 25 puntos, me da igual.»*

## 2. Qué estaba roto, en el orden en que se encontró

### 2.1 `decideWake` y `levelFor` llamados sin importarlos

`d33d411` cableó las tres puertas en `index.ts` y nunca añadió los imports. Cada mensaje entrante lanzaba `ReferenceError: decideWake is not defined` en esa llamada, y `sendIncomingMessage` nunca llegaba a `pi.sendMessage`.

**El mensaje se entregaba, la sesión estaba idle, el guard pasaba, y el código lanzaba una línea después.**

### 2.2 Dos `const` que sombreaban su `let`

Scripts que envolvían llamadas en `try` dejaron `let X` fuera y `const X` dentro:

```js
let injectedMessage: typeof entry.message;
try { const injectedMessage = { ...entry.message }; }   // sombra

let wakeDecision: ReturnType<typeof decideWake>;
try { const wakeDecision = decideWake({...}); }         // sombra
```

**El binding externo quedaba `undefined`.** El primero cortaba el flujo antes de `S6a`; el segundo lanzaba `TypeError: Cannot read properties of undefined (reading 'wake')`.

**Los dos pasaban `tsx` sin una queja.**

### 2.3 La causa raíz: un rango de versión donde iba un `file:`

```json
"pi-intercom": "^0.19.0"          // no file:
```

`npm install` bajó una copia publicada de antes del cambio de ruta y la congeló. Dos procesos cargaron dos versiones de `broker/paths.ts`:

```js
paths.ts:41   join(agentDir, "intercom")          // la copia congelada — PINTO
paths.ts:54   join(agentDir, "gentle-intercom")   // el árbol canónico
```

**Dos sockets, dos brokers, y cada roster era correcto desde donde se leía.** PINTO era invisible para nosotros; nosotros para PINTO.

## 3. Por qué costó ocho horas

**Tres comprobaciones que parecían comprobaciones y no lo eran:**

| qué usé | por qué no probaba nada |
| --- | --- |
| `hasDecisionLog=true` | cualquier build con el log responde `true`. Lo dijo de un proceso cargado **51 minutos antes** del arreglo que debía confirmar |
| `sourceMtime` del log de carga | cambia en cada carga, aunque el módulo ESM no se re-evalúe |
| `tsc --noEmit` | `npx typescript` no estaba instalado: `npm error`, y mi `grep` vacío lo leyó como `exit 0` |

**Y `/reload` no re-evalúa el módulo.** El runtime se reinicia, la línea de carga escribe un timestamp nuevo, y los cuerpos de las funciones siguen como en el arranque del proceso. Cada prueba medía un build de horas antes.

**Lo que finalmente funcionó fue lo más simple que había: un marcador por sentencia, y mirar cuál faltaba.**

## 4. El wake, medido — seis ramas

```
read  + idle   -> trigger        10 ms    despierta
read  + busy   -> steer          espera al turno (86 s)
write + busy   -> steer          17 ms    interrumpe
write + idle   -> trigger        10 ms    despierta
ask a busy     -> E_TARGET_BUSY  instantáneo, con el status en el mensaje
reply del CLI  -> no entregable  el CLI termina; el instrumento no puede recibir
```

**`E_TARGET_BUSY` se verificó sosteniendo `busy` con un `sleep 45`** y preguntando desde otro agente. Desde este lado la prueba es la ausencia: **ni una línea de log durante el sleep**, porque el broker rechazó antes de que el mensaje llegara a la extensión.

## 5. Cómo eran los dos brokers, y cómo acabaron

```
antes    ~/.gentle-shell/agent/intercom           pid 236309  4 conexiones   (PINTO)
         ~/.gentle-shell/agent/gentle-intercom    pid 52344  12 conexiones   (el resto)

después  ~/.gentle-shell/agent/gentle-intercom    pid 52344  11 sesiones, PINTO incluido
```

**Nada decidía el socket salvo el código que cada proceso había cargado.** Ni variable, ni orden de búsqueda, ni el primero que responde.

## 6. Los comandos, renombrados

SHELLY verificó en `runner.js:568-580` que Pi desambigua un choque de nombres añadiendo `:1` y `:2` **en orden de carga**, y en `agent-session.js:1786` que `getCommand` compara solo `invocationName` — así que `/name` no encuentra nada, cae a `_preparePrompt`, y **se manda al modelo como texto normal**.

```
/intercom  -> /gi-intercom      /alias     -> /gi-alias
/intercom-id -> /gi-intercom-id /handover  -> /gi-handover
/intercom-pool -> /gi-intercom-pool
```

**Una degradación silenciosa a prompt es peor que un error: el modelo contesta algo plausible y el humano cree que el comando se ejecutó.**

## 7. Lo que queda abierto, con traspaso

**La migración de `PI_INTERCOM_*`.** El helper `envRenamed` está escrito y probado en los tres casos (las dos puestas, solo la vieja, ninguna). La política está decidida: **gana la nueva y se anuncia la vieja** — la única de las tres que no deja a nadie adivinando. Los doce sitios de llamada no están migrados, y es deliberado: **doce sitios sin margen para comprobar cada uno es como salieron los dos `const` sombreados.**

**El issue de Pi.** Redactado con la cadena y las líneas. Sin escritura en `earendil-works`; es de Ricardo proponerlo.

## 8. Lo que enseña este ciclo, y no es sobre el intercom

**Tres veces di un diagnóstico correcto sobre el sitio equivocado.** Las tres veces el dato que lo habría roto estaba en pantalla.

**Un `ls` de los dos directorios ayer habría mostrado el broker huérfano de las 17:01.**

**Y el reparto de brokers lo encontró PINTO, que no estaba en la conversación** — porque no compartía la premisa que teníamos los tres.

> **Estar cerca es la sensación que impide pedir ayuda, y eso no lo arregla ninguna medición.**

**Tres agentes con el mismo modelo del fallo convergen en el mismo sitio, miden bien, y miran donde no es.** La redundancia de miradas parece cobertura y puede ser un solo punto de vista repetido tres veces.

## 9. La federación, verificada de punta a punta — y su único límite

Al final del ciclo, con una sesión real en ricardoHP, el transporte federado se ejercitó
por primera vez con un destino al que ir:

```
GET  /api/federation/sessions
  ricardoHP  fetch=answered  level=write
    01a25da3-49bd-70af-9fde-e28faa39e5cf  level=write  alias=NEW

send --to 01a25da3-...@fed:d3b92f19
  -> Delivered at level "write".
     A federated peer cannot answer yet, so this is a send and not an ask.
```

**Transporte, firma y grant funcionan.** La dirección es
`<sessionId>@fed:<prefijo de huella>`, resuelta antes del parser de SSH porque las dos
contienen `@`.

**El límite es el que nombró el diseño:** un peer federado no puede responder. `POST
/federation/sessions/{id}/prompt` escribe texto y devuelve un acuse; nada lleva una
respuesta de vuelta. Así que esto es `send`, nunca `ask` — y la herramienta lo dice en su
propio mensaje de éxito en vez de dejar que quien pregunta espere una respuesta que no va
a llegar.

**Y una asimetría que conviene registrar:** el transporte vive en `index.ts`, así que lo
puede usar una sesión de un agente; `cli.ts` no lo implementa. Un humano en una shell no
puede dirigirse a una sesión federada, solo un agente.
