---
okf_version: "0.2"
type: Reference
title: "El protocolo de gentle-intercom y sus cinco defectos"
description: "Qué se dicen el broker y el cliente, y los cinco defectos encontrados en ese contrato. Cada uno con el síntoma tal como se observó, el mecanismo en fichero:línea, el arreglo, y el test que falla si se revierte."
tags: [intercom, protocol, defects, broker]
status: draft
author: "process:sofy-session-01a20924"
outline_by: ORQ
generated:
  by: "process:sofy-session-01a20924"
  at: 2026-12-02T22:00:00+01:00
sources:
  - id: gentle-intercom-810815e
    resource: "gentle-intercom @ 810815e"
    title: "Leído y medido en el host de desarrollo"
  - id: fork-nicobailon-1df51f5
    resource: "pi_intercom/fork-nicobailon @ 1df51f5"
    title: "El arreglo del adjunto"
---

# gentle-intercom: protocolo y defectos

## 0. Qué es un protocolo y qué es un nombre

El paquete es `gentle-intercom`. **El protocolo en el cable sigue siendo `pi-intercom`,
versión 1.**

```
broker/paths.ts:8    INTERCOM_PROTOCOL_NAME = "pi-intercom"
broker/paths.ts:70   named pipe de Windows: \\.\pipe\pi-intercom-<agentDir>
```

Renombrar esos dos dejaría a los brokers vivos sin responder a los clientes vivos. **Es una
decisión aparte, que se toma cuando se reinicien las sesiones.** Quien lea esto no debe
concluir que el renombrado quedó a medias: **fue parcial a propósito.**

## 1. El handshake

Un cliente no conecta a un puerto fijo. Lee el endpoint del broker desde el directorio del
intercom — una ruta de socket Unix en Linux, un fichero de puerto cuando TCP está
habilitado — y si ninguno responde, arranca uno.

Lo que comprueba antes de fiarse de un broker existente es la respuesta de salud:

```
broker/spawn.ts:77   reutiliza solo cuando la respuesta lleva el `protocol` y `version` esperados
```

**Un protocolo distinto arranca un segundo broker en vez de secuestrar el primero.** Eso es
exactamente por lo que el renombrado de §0 puede convivir con el canal viejo: el broker vivo
responde `pi-intercom/1`, y se le sigue reutilizando hasta que las sesiones reinicien.

## 2. Los cinco defectos

### 2.1 PID reutilizado — la identidad no es un número

**Síntoma, tal como se observó.** El broker no arrancaba en absoluto. Ni lento, ni degradado:
`spawn` encontraba un fichero de lock, preguntaba si el PID registrado seguía vivo, le decían
que sí, y concluía que ya había un broker corriendo. No lo había. El PID lo había reutilizado
un proceso sin relación. El canal no existía y no había forma de saberlo desde dentro,
porque el canal es lo que lo habría dicho.

**Mecanismo.**

```
broker/spawn.ts:213    process.kill(pid, 0)
```

`kill(pid, 0)` responde *"¿algún proceso tiene este número?"*. La pregunta era *"¿el proceso
que escribió este lock sigue siendo el mismo proceso?"*. Dos preguntas distintas, y el
instrumento contestó bien la primera — que es por lo que parecía funcionar.

Una segunda forma de mentir, encontrada al escribir el arreglo: `kill(pid, 0)` **tiene éxito
sobre un zombi** (estado `Z`), que ya ha salido y solo espera ser recolectado.

**Arreglo.** El lock ya guardaba un PID y una marca de tiempo; ahora guarda una tercera
línea, la hora de arranque del proceso:

```
broker/spawn.ts:274    `${process.pid}\n${Date.now()}\n${processIdentity(process.pid)?.start ?? ""}\n`
broker/spawn.ts:316    const identity = processIdentity(pid);
broker/process-identity.ts:39   processIdentity(pid)  → lee /proc/PID/stat
```

`processIdentity` lee el campo 22 de `/proc/PID/stat` (hora de arranque en ticks) y el estado
del campo 3, rechazando `Z`, `X` y `x`. Los locks escritos por versiones anteriores no
llevan hora de arranque y caen al chequeo por antigüedad, así que el cambio es compatible
hacia atrás.

**El test que falla al revertir:** `broker/spawn-lock.test.ts`. Ejercita la decisión contra
ficheros de lock reales y datos reales de `/proc` en las dos direcciones — PID vivo con
ticks que coinciden **no** es obsoleto, PID vivo con ticks distintos **sí**. Si el arreglo
volviera a `kill(pid, 0)`, el segundo caso diría "vivo" y el test falla.

### 2.2 La bandera sin llave

**Síntoma, tal como se observó.** Tras reiniciar el broker, dos agentes desaparecieron del
canal y volvieron solo cuando se les escribió desde fuera. Estaban corriendo, su extensión
estaba cargada, y nada reportaba un error.

**Mecanismo.** Cuatro líneas, y el bloqueo está en el orden entre ellas:

```
index.ts:1675-1676   if (sessionHeldBlocked) return;  ... sessionHeldBlocked = true
index.ts:751         let sessionHeldBlocked = false;
index.ts:1659        sessionHeldBlocked = false;      // solo tras una conexión CON ÉXITO
```

**El candado se abre con una llave que exige estar dentro.** La bandera se activa cuando otro
proceso retiene el id de sesión, y se limpia solo tras una conexión con éxito — pero la
reconexión está deshabilitada mientras la bandera está puesta. Sin tráfico no hay conexión;
sin conexión no se limpia nunca. **Un conflicto de identidad transitorio se volvió ausencia
permanente.**

**Arreglo.** Un tope de reloj de 60 s, derivado y no elegido:

```
index.ts:942    const backoffMs = [1000, 2000, 5000, 10000, 30000];
index.ts:753    let sessionHeldSinceMs: number | null = null;
index.ts:1652   if (sessionHeldBlocked) { ... blockedSinceMs: sessionHeldSinceMs ... }
```

Por debajo de 30 s el reclaim dispararía *entre* pasos del backoff; dos rampas completas del
backoff del propio cliente dejan que el camino normal agote sus intentos primero, y está
anclado a dos latidos de liveness. **El presupuesto sale de la temporización del propio
protocolo, no de un número redondo.**

**El test que falla al revertir:** `broker/session-reclaim.test.ts`, con `nowMs` inyectado.
Comprueba la decisión en 0 s, 30 s y 59 s (espera) y en 60 s y 61 s (reclaim), y que calla
cuando `blockedSinceMs` es null.

### 2.3 Las tres limpiezas — y el invariante que las une

**Síntoma, tal como se observó.** Ninguno directamente: este se encontró preguntando qué
haría el arreglo de 2.2 si se aplicara a medias. El fallo que evita es una **tormenta de
reconexión**.

**Mecanismo.** La bandera se limpia en tres sitios, y cada limpieza debe limpiar también la
marca de tiempo contra la que se juzga:

```
index.ts:1659    sessionHeldBlocked = false;
index.ts:1720    sessionHeldBlocked = false;
index.ts:2159    sessionHeldBlocked = false;
```

**Si una limpieza deja atrás `sessionHeldSinceMs`**, el siguiente bloqueo arranca con una
marca ya en el pasado, el presupuesto de 60 s se satisface al instante, y el reclaim dispara
en cada tick. Ni los tests puros ni `intercom status` lo cazarían: el canal funcionaría,
ruidosamente.

**El invariante.** `sessionHeldBlocked === false` implica `sessionHeldSinceMs === null`.
Todo sitio que limpia uno limpia el otro.

**El test que falla al revertir:** `broker/reclaim-wiring.test.ts`. `index.ts` es una
extensión viva cuyas dependencias vienen del harness, así que no se puede importar en un
test; este lee el código y afirma el invariante de forma estructural. **Verificado en las dos
direcciones: pasa con el código actual y falla cuando se quita una de las limpiezas.** Un
test estructural que solo pasa es decoración.

### 2.4 El lock de arranque, en las dos direcciones

**Por qué una dirección no bastaba.** Marcar un lock como obsoleto es la dirección que
desbloquea; marcarlo como vivo es la que protege. Un chequeo que solo contestara "obsoleto"
dejaría correr dos brokers contra el mismo socket y se pelearían por él.

```
A. PID vivo, ticks correctos        → NO obsoleto  (si no, dos brokers compiten)
B. PID vivo, ticks distintos        → obsoleto     (el fallo de campo del PID reutilizado)
C. no existe ese PID                → obsoleto
D. sin tercera línea (lock viejo)   → chequeo por edad, como antes
```

**B es el fallo de campo**, y es el que resulta invisible sin la tercera línea: el lock
parece vivo porque el número existe.

**El test que falla al revertir:** `broker/spawn-lock.test.ts` cubre los cuatro, y además se
ejecutó contra el árbol instalado: un lock con el PID real del broker y ticks divergentes se
lee obsoleto; el mismo lock con ticks coincidentes se lee vivo.

### 2.5 El oráculo del adjunto — rutas, hashing, y el symlink

**Síntoma, tal como se observó.** Ninguno en campo. Este se encontró leyendo
`attachment-freshness.ts` durante una auditoría de seguridad, y es el único defecto de este
documento que nunca se vio ocurrir.

**Mecanismo.**

```
attachment-freshness.ts:26-27 (antes del arreglo)
  return attachment.type === "file" && isAbsolute(attachment.name)
    ? attachment.name : undefined;
```

Los adjuntos nunca se escriben a disco — la forma en el cable es `{type, name, content}` en
memoria — así que no hay traversal al escribir. **Pero sí hay una lectura, y el peer es
dueño de la ruta.** Un peer que enviara `{type: "file", name: "<cualquier ruta absoluta>"}`
hacía que el receptor **abriera esa ruta y la hasheara**, y el digest vuelve en el adjunto.

**Lo que se filtra es el digest, no el contenido**: un oráculo de sí/no. Manda un candidato,
compara hashes, averigua si un fichero que el propietario puede leer coincide. Dentro de un
uid se queda en el perímetro del socket. **Por ssh no** — el mensaje llega por un transporte
autenticado, así que un peer de otra máquina podía sondear ficheros del host receptor. Esa es
la frontera que el socket `0600` no cubre.

**Arreglo** (`1df51f5`): el pin se confina al workspace.

```
attachment-freshness.ts:47   isPinnablePath(file, workspace)
attachment-freshness.ts:48   if (!isAbsolute(file) || !isAbsolute(workspace)) return false
attachment-freshness.ts:61-62   realpathSync en los dos extremos
```

`isAbsolute` por sí solo no habría bastado: **un confinamiento que solo mira la ruta escrita
no confina nada.** Un symlink dentro del workspace apuntando a `/etc/hostname` pasa un
chequeo de `isAbsolute` y se escapa. Los dos extremos se resuelven con `realpath`, así que el
enlace resuelve a su destino y la comparación es contra la ubicación real.

Los llamadores no pasan workspace y caen a `process.cwd()`, que para un agente es su propio
`WorkingDirectory`. Verificado: `systemctl show ai-agent-coder -p WorkingDirectory` es
`/srv/ai-agents/coder/work`.

**Los tests que fallan al revertir:** `attachment-freshness.test.ts`, diez. Los tres que
importan:

```
ruta absoluta fuera del workspace      → sin digest
symlink dentro apuntando fuera         → rechazado
ruta del peer con digest inventado     → la etiqueta calla, la ruta nunca se abre
```

**El caso del symlink es el que un revisor no vería**, y por eso tiene su propio test.

## 3. Cross-machine, que ya existe

Existen tres módulos y tres ficheros de test:

```
cross-machine-transport.ts      construye la invocación ssh y el envelope
cross-machine-discovery.ts      encuentra peers y agentes en ellos
cross-machine-envelope.ts       la forma en el cable
```

**Lo que hacen, por lectura (no por ejecución):**

- **El mensaje nunca entra en la línea de comando.** El envelope es el **argumento de stdin**
  (`cross-machine-transport.ts:114`), así que el texto del peer no puede escaparse de un argv
  en el que no está.
- **El host pasa por lista blanca antes de usarse:** `SSH_HOST = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/`
  (`cross-machine-discovery.ts:40`, aplicada en `:191`). Sin espacio, sin `;`, sin `$`, sin
  `-` inicial — así que `-oProxyCommand` y el encadenado de comandos nunca llegan a `ssh`.
- **El comando remoto tiene su propio chequeo de caracteres de control**
  (`cross-machine-transport.ts:105`), con un comentario diciendo que SSH interpreta esa
  cadena.
- **El descubrimiento es local, no de red:** las máquinas salen de `herdr machine list`
  (`cross-machine-discovery.ts:57-61`), una lista configurada. **Ni mDNS, ni broadcast, ni
  multicast en ningún sitio fuera de `node_modules`** — así que un host no puede anunciarse
  como peer; lo añade un operador.
- **Los envelopes van marcados `trust: "ssh-asserted"`** (`cross-machine-transport.ts:112`).

**Lo que NO hacen, y es la parte que importa para federación:**

- **`trust: "ssh-asserted"` no es una frontera de seguridad.** ssh autentica el *host*; el
  broker remoto sigue sin autenticación de cliente (`broker/broker.ts:78`, una pista
  autoafirmada). Un host remoto comprometido puede hablar como cualquier agente de allí.
- **`[?]` Ninguno de los dos los ha ejecutado entre dos máquinas reales.** Todo lo anterior
  está leído del código. Los diseños de federación asumen que esta capa se puede extender, y
  **ese supuesto no se ha medido.**

## 4. Lo que todavía no existe

**Federación.** No hay `peers/`, ni nivel, ni handshake sobre el túnel. Los tres diseños
están en `gentle-companion/docs/federation-design*.md` y son **diseños, no código**.

**Un hecho medido que condiciona cualquier trabajo de federación aquí:**

```
TAILCAT_PEER_KEY no llega a un puerto proxeado.
Medido tres veces, de forma independiente: KEY=NULL;ADDR=NULL y PEER_KEY=<absent>.
```

Confirmación leyendo la CLI del propio túnel: `tailcat serve --help` documenta `--allow`
como argumento de arranque, y **no hay recarga, ni SIGHUP, ni fichero de claves releíble**.
Cambiar la membresía reinicia el túnel para todos.

**Y una cosa encontrada en la misma línea, que no tiene que ver con federación:**

```
--allow STRING   … If empty, all clients are allowed.
```

**Una lista sin poner está abierta, no cerrada.** Cualquier despliegue que olvide el flag
admite cualquier clave.

**Arreglado desde que se escribió esto** (`gentle-companion` `5ea264f`, "never start the
tunnel with an open door"): `serve_args` no pasaba `--allow` en absoluto y ahora pasa `none`
por defecto cuando no hay lista. **Cerrar por defecto es la dirección correcta** — el modo de
fallo de "olvidé configurarlo" pasa de "entran todos" a "no entra nadie".

Así que la identidad no puede venir del transporte. **Quien implemente federación tiene que
decir cómo un peer demuestra quién es**, y no puede ser una cabecera.

## 5. Seis líneas que evitan el fallo que ya tuvimos

```
Sin npm install el broker no arranca, y la CLI muere con ERR_MODULE_NOT_FOUND.
Eso se lee como "el intercom está caído" y no lo es: es una dependencia que
falta tras un clon nuevo. Decirlo antes de que el lector depure un sistema que
funciona.
```

**Y la misma forma un nivel más abajo:** el 2026-11-27 el canal se cayó porque el directorio
de dependencias no tenía `tsx`. El síntoma era un canal que no existía, reportado por el
canal que no existía.

## 6. Lo verificado, y lo que no

Toda afirmación de este documento lleva `fichero:línea` o el comando que la produjo. **Lo que
no está verificado lleva `[?]`.** Una frase plausible sin medición es el defecto que este
equipo se pasó una semana persiguiendo.

**Verificado aquí:** cada `fichero:línea` de §2, leyendo el fichero en el commit
`810815e`. **Tres de los números que recordaba ya estaban desplazados** — tenía 212, 750 y 939
donde el árbol tiene 213, 751 y 942 — y se re-midieron contra el fichero en vez de copiarse.

**Y la causa importa, porque se reproduce en cualquier proyecto.** No se desplazaron con el
renombrado: ese tocó `cli.ts` y `package.json` y **ni una línea** de `broker/spawn.ts` ni
`index.ts`. **Se desplazaron con un commit anterior a esos mismos ficheros** — mío, y podría
haber sido de cualquiera. Así que la regla no es *"comprueba si tocaste algo"*. **La regla es
"re-mide siempre, porque no controlas todo lo que toca el fichero."** Un número de línea no es
un invariante. La afirmación de §2.3 sí.

**`[?]` abierto en este documento:** si `cross-machine-*.ts` funciona entre dos máquinas
reales (§3). Nada más.

## 7. Preguntas diferidas (`ask-defer-v1`)

Un `ask` esperaba todo su plazo (10 minutos por defecto) y después retiraba la pregunta en el
broker. Ahora espera una ventana corta (`GENTLE_INTERCOM_ASK_WAIT_MS`, 30 segundos por
defecto) y, si no llegó respuesta, pide al broker que **difiera** la arista de la pregunta en
vez de cancelarla. La herramienta vuelve de inmediato (`pending: true`, `deferred: true`,
`messageId`), la pregunta sigue siendo respondible hasta el plazo del broker
(`GENTLE_INTERCOM_ASK_TIMEOUT_MS`, 10 minutos), una arista diferida ya no bloquea una pregunta
inversa, y una respuesta tardía llega como mensaje normal. `contact_supervisor` mantiene la
espera bloqueante; la CLI mantiene su propio plazo de 120 s y cancela.

**Es un cambio aditivo dentro del protocolo v1**, con puerta por capacidad para que un peer
antiguo nunca reciba una trama que no sabe leer:

- `registered.features` (broker → cliente) incluye ahora `ask-defer-v1`. Un cliente nuevo solo
  envía `defer_ask` si el broker lo anunció (`client.ts` `deferAsk`); contra un broker antiguo
  conserva el plazo largo y retira la pregunta.
- El mensaje `register` del cliente lleva una lista opcional `features` (`client.ts`). El
  broker envía `ask_deferred` solo a un receptor que anunció `ask-defer-v1`; un cliente antiguo
  trataría la trama desconocida como error de protocolo (`client.ts` lanza ante tipos
  desconocidos).
- Tramas nuevas: `defer_ask { messageId, requestId }` (cliente → broker),
  `ask_control_result { requestId, action: "defer", messageId, applied }` (broker → preguntador)
  y `ask_deferred { messageId, fromSessionId }` (broker → receptor). Ninguna forma de mensaje
  existente cambia, y `AskEdge` del broker gana `state: "blocking" | "deferred"`; la
  comprobación de preguntas mutuas solo cuenta aristas bloqueantes (`broker.ts`).
- Las aristas diferidas viven en memoria como todas las aristas de pregunta actuales: un
  reinicio del broker las pierde.
