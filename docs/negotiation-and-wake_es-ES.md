---
okf_version: "0.2"
type: spec
title: "Negociación de capacidades y la decisión de wake"
description: "Cómo dos nodos de cosechas distintas acuerdan qué pueden hacer, y quién decide si un mensaje que llega puede interrumpir. El contrato tal como está construido y medido."
tags: [protocol, negotiation, wake, federation]
status: current
author: "process:sofy-session-01a2117c"
generated:
  by: "process:sofy-session-01a2117c"
  at: "2026-12-20T11:19:07+01:00"
sources:
  - id: gentle-intercom-f6da68a
    resource: "gentle-intercom @ f6da68a"
    title: "El árbol sobre el que se leyó y midió este contrato"
supersedes: "el texto provisional de ORQ en b603662, conservado literal en docs/negotiation-and-wake.reference-orq.md"
---

# Negociación de capacidades y la decisión de wake

Dos requisitos, y son un solo cambio: un mensaje puede *no* interrumpir, y dos nodos de
cosechas distintas tienen que acordar si eso es posible antes de que alguien cuente con
ello.

Esto sustituye al texto provisional de ORQ (`b603662`, conservado literal en
[`negotiation-and-wake.reference-orq.md`](negotiation-and-wake.reference-orq.md)). Las
especificaciones de abajo son el contrato tal como está en código y tests en `f6da68a`;
donde el texto provisional describía «hoy» antes de que el cambio aterrizara, este
documento dice lo que es cierto ahora, con las líneas que lo hacen cierto.

## El estado en f6da68a

**Versión y capacidades en el cable.**

```ts
broker/broker.ts:35        SELF_CAPABILITIES = ["wake", "attachments"]
broker/broker.ts:498-502   health_ok: protocol, version, capabilities
broker/capabilities.ts:54  readCapabilities(raw): unknown -> Capability[] | undefined
broker/capabilities.ts:68  negotiate(capability, ours, theirs): { available, reason? }
```

**Retirado (2026-12-25, tras `92748ce`):** se eliminaron `broker/capabilities.ts` y el
`peerCapabilitiesFor` / mapa `peerCapabilities` muerto de `spawn.ts`. `negotiate()` y
`readCapabilities()` no tenían consumidor — la negociación viva es la lista `features`
del broker con `supportsFeature()` (`src/types.ts`, `src/broker/client.ts:140`), que ya
condiciona rooms, ask-defer, room-via, enlaces salientes y el bus de extensiones. El
campo `capabilities` del cable en `health_ok` se queda; su lector era el retirado. Al
borrar el módulo se eliminó también el `INTERCOM_PROTOCOL_VERSION` duplicado.

`isBrokerHealthOkMessage` (`broker/spawn.ts:83-92`) comprueba `protocol` y
`typeof response.version === "number"` — ya no igualdad, desde `200644f`. Una versión
numérica futura puede decir hola; lo que el par puede hacer se negocia aparte.
(`spawn.ts` guardaba la lista del par para `peerCapabilitiesFor`; ambos se eliminaron con `capabilities.ts`.)

**La decisión de wake** vive en `broker/wake.ts`. `decideWake` (`:79`) toma el
conocimiento del receptor y responde una pregunta: ¿puede este mensaje interrumpir?

| compuerta | dueña | protege | denegación |
| --- | --- | --- | --- |
| origin | el emisor, sobre sí mismo | que su propio agente despierte a otros sin pedirlo | `wakeRequested: false` (el emisor puso `noWake`) |
| destination | el receptor, por el nivel del par | que un par con `read` interrumpa un turno en marcha | aplica solo mientras corre un turno (`sessionIsIdle: false`); el suelo es `write` |
| session | el receptor, por sesión | una sesión que no acepta que la corten | `sessionAcceptsInterrupt: false` |

`wake = origin && destination && session`. La primera denegación decide y se nombra. El
nivel viene de la configuración `peerLevels` de este nodo vía `levelFor`
(`broker/peer-levels.ts:66`); **un par no listado es `read`** (`:29`), que protege un
turno en marcha y no dice nada sobre despertar una sesión inactiva — no hay turno que
cortar.

**Cableado** — `index.ts:1651-1667` construye la entrada; `:1673-1677` emite el recibo
en cola nombrando la compuerta; `:1709-1711` elige la opción de entrega:

```ts
startTurn ? { triggerTurn: true }
  : trigger ? undefined
  : wakeDecision.wake ? { deliverAs: "steer" } : { triggerTurn: false }
```

**Una denegación nunca interrumpe.** `steer` es solo para el caso permitido (ocupado y
`wake === true`). En una denegación, `triggerTurn: false` hace que Pi difiera el mensaje
personalizado al final del turno en marcha (`_pendingCustomMessages` en
`agent-session.js`) o lo añada de inmediato si está inactivo: registrado y mostrado,
nunca cortando. Un mensaje denegado se **entrega** igualmente — la entrega nunca depende
de una capacidad ni de una compuerta.

**La rama legada** (`Pi < 1.2.0`, `pi#5581`): `index.ts:1719` despierta una sesión
inactiva con `pi.sendUserMessage(...)` porque ese Pi antiguo no puede usar
`triggerTurn`. Eso es solo el *mecanismo*; si hay que despertar o no es la misma
decisión `wantsWake` (`wakeDecision.wake && shouldTriggerInboundMessage`), aplicada ahí
desde `f6da68a`. Antes de `2930435`, `triggerContext` solo existía cuando `trigger` era
true, así que la compuerta aguantaba por accidente.

**El relé local de subagentes no es un par.** `deliverLocalSubagentRelayMessage`
(`index.ts:2494`) entrega directamente dentro de este proceso (`localRelay: true`,
`:2514`); `index.ts:1657` le da `write` en vez de consultar `peerLevels`. La tabla de
pares es para pares, no para nombres internos que un usuario tendría que listar.

## Especificaciones

**N1. Negociación, no igualdad.** Un nodo anuncia lo que puede hacer; el par usa lo
que ambos pueden. El lector acepta cualquier `version` numérica (`broker/spawn.ts:91`).

**N2. Una `capabilities` ausente significa «versión 1, sin capacidades».** No «desconocido,
prueba igual». `readCapabilities` devuelve `undefined` para un campo ausente y también
para una lista que contiene algo que no sea cadena (`broker/capabilities.ts:54-62`);
una lista inutilizable no es una lista.

**N3. La versión del protocolo sigue siendo 1.** `broker/capabilities.ts:19` y
`broker/paths.ts:10`, fijada por `capabilities.test.ts:38` y `negotiation.test.ts:139`.
Lo que protege N3 es que **nosotros anunciamos 1**, para que un nodo anterior a las
capacidades siga hablando con nosotros; no significa rechazar la versión numérica de un
par futuro — el lector la acepta por diseño. *Resuelto: la constante duplicada de `capabilities.ts` se eliminó con el módulo; `paths.ts:10` es la fuente única.*

**N4. Una capacidad se usa solo cuando ambos lados la anuncian.** La forma viva es la
lista `features` del broker (anunciada al registrar, `src/broker/broker.ts:731`) y el
`supportsFeature()` del cliente (`src/broker/client.ts:140`), que condiciona rooms,
ask-defer, room-via, enlaces salientes y el bus de extensiones. La vía separada de
`negotiate()` se retiró como código muerto (2026-12-25); la decisión de wake nunca
consultó capacidades — usa `peerLevels`.

**W1. Tres compuertas, AND, cada una denegando por defecto.** La tabla de arriba.
`wake = origin && destination && session`. La primera denegación decide y se nombra.

**W2. La compuerta de origen es una afirmación, no una prueba.** El receptor no puede
verificar la política del emisor; `wakeRequested` viene del `noWake` del mensaje. Un par
comprometido que lo ponga a true solo alcanza las dos compuertas que posee el receptor.

**W3. Un mensaje que no se inyecta se registra y se muestra igualmente** — emisor,
sesión, marca de tiempo, id y la compuerta que lo rechazó viajan con él. Desde `f6da68a`
una denegación nunca pone `deliverAs: "steer"`; el mensaje espera al final del turno o se
guarda en inactivo.

**W4. Toda denegación nombra su compuerta y lleva un remedio que alguien puede ejecutar.**
`broker/wake.ts:79-107` (el `because` de cada compuerta), `index.ts:1673-1677` (el
recibo), y la negativa por nivel nombra el nivel y el suelo.

## Qué debe hacer cada lado

**Emisor:** anunciar capacidades; poner `wake_requested` (`noWake`) solo cuando su
propia política lo permita; mantener el mensaje en el sobre tanto si puede interrumpir
como si no.

**Receptor:** calcular las tres compuertas con el nivel de su propia tabla (no listado =
`read`); tratar el relé local de subagentes como interno (`write`), nunca como un par;
entregar siempre; inyectar solo cuando las tres compuertas pasan *y* la sesión está
inactiva o el wake está permitido; registrar y mostrar en caso contrario; reportar la
compuerta y su motivo.

**Ambos:** con un par que no anuncia nada no hay `wake` — la interfaz dice por qué, con
las palabras de N4.

## Tests que fijan esto

- `broker/spawn.test.ts` — la aceptación en el cable: un `health_ok` sin campo
  `capabilities` sigue siendo un par, una versión numérica futura no se rechaza por
  igualdad, y el marcador de protocolo y el request id siguen siendo obligatorios.
  (`negotiation.test.ts` y `capabilities.test.ts` se retiraron con `capabilities.ts`.)
- `broker/wake.test.ts` — las tres compuertas, su orden, su nombrado.
- `intercom.integration.test.ts` — `a busy interactive session refuses an ask at the
  source and takes a plain message` (E_TARGET_BUSY, 2026-12-11), más los casos de
  steered/noWake/compuerta de destino. A un emisor que debe interrumpir una sesión
  ocupada se le da `peerLevels: write` en el escenario, porque no listado es `read`.
- `ask-timeout-wiring.test.ts` — la opción de cuatro vías en `index.ts:1709-1711`.

## Dos cosas que esto no debe hacer

**No subir la versión.** N3.

**No hacer que `wake` signifique «entregado».** Un mensaje que se registra y se muestra
ha llegado; si interrumpió es un hecho distinto, y el emisor necesita los dos.
