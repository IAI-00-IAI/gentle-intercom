---
okf_version: "0.2"
author: process:sofy-01a2117c
generated:
  by: process:sofy-01a2117c
  at: "2026-12-13"
type: plan
title: "Plan — canal de intercom federado"
description: Cómo comparten canal las sesiones nativas y las federadas, con qué permisos, a qué coste y en qué orden.
tags: [intercom, federacion, plan, permisos]
---

# Plan — canal de intercom federado

## 0. Qué se decide y qué no

**Requisito de Ricardo, textual:**

> «Lo que quiero es que las sesiones federadas y las nativas puedan compartir el canal de intercom (con los permisos que establecen los peers). Si hay que añadir funcionalidades al intercom se añaden, por eso bifurcamos el intercom a gentle-intercom.»

**La decisión de producto está tomada: el canal se comparte.** Este plan no la discute.

**Lo que este plan decide es el CÓMO**, y para eso hay cuatro decisiones que no son mías. Van en §2, cada una con mi recomendación y su motivo.

## 1. Punto de partida, medido

**Sin repetir la medición de ORQ, que es correcta. Lo que añado es la corrección del alcance:**

```
src/ en gentle-intercom              NO EXISTE — los ficheros están en la raíz
federated-transport.ts               14.542 bytes, raíz
parseFederatedTarget                 index.ts: 4 usos · cli.ts: 0
```

**Un agente SÍ puede enviar a una sesión federada hoy**, con la herramienta y la forma `@fed:<huella>`: `index.ts:2106-2138` despacha a `sendFederated`. **Verificado ayer con recibo: `Delivered … at level "write"`.**

**Lo que no existe es:**

```
CLI federado                  cli.ts: 0 usos de parseFederatedTarget
roster federado visible       el intercom solo lista sesiones locales
vuelta de la respuesta        {"sent": true} no es un hilo
```

**Y una asimetría que conviene no olvidar:** el transporte vive en `index.ts`, que es la extensión; `cli.ts` no lo implementa. **Hoy son dos canales de entrada distintos, y compartir el canal exige que se comporten igual.**

## 2. Las cuatro decisiones que son de Ricardo

### D1. ¿Quién es la autoridad del roster federado?

```
(a) el companion, y el intercom lo consume        <- recomendada
(b) el broker, que pregunta al companion
(c) el intercom consulta al companion por su cuenta
```

**Recomiendo (a), y el motivo que aguanta solo es éste: `federated-transport.ts` ya consulta al companion y no cachea nada.** **El companion es la autoridad de hecho; (b) y (c) crearían una segunda.**

**Añadir un segundo registro (b) crea dos verdades sobre el mismo peer, y la primera pregunta que alguien haga las va a encontrar distintas.** **La regla que aplico es la misma del resto: una sola autoridad, y los demás la leen.**

### Corrección a este apartado (2026-12-13, 16:08)

**La primera versión de este plan afirmaba que el registro de peers «no está persistido». Es falso hoy, y era cierto a las 15:10.**

```
medido 15:10  el peer existía solo en memoria, con has_endpoint: false
              grep «ricardoHP» en disco -> 0 ficheros   (la medición era correcta)
medido 16:08  el registro SÍ está persistido:
              ~/.pi/agent/pi-companion/peers/<huella>/meta.json   mtime 15:13:38
              {label: ricardoHP, level: write, endpoint: http://192.168.2.20:43724}
```

**Entre las dos mediciones Ricardo volvió a añadir el peer, y ése es el acto que lo hizo durable.** **Las dos frases eran verdaderas en su momento; la del plan estaba escrita en presente y por eso era falsa.**

**Y el hallazgo que importa, que no es de ninguno de los dos:** **el registro vive en `~/.pi/agent/pi-companion/`, el home que Ricardo declaró residual el 11.** **`~/.gentle-shell/agent/pi-companion/peers` no existe.**

**Es el cuarto sitio donde aparece esa confusión** — el `agent_home`, la clave del túnel, el default del CLI, y ahora el registro de peers.

**Consecuencia, y va en este plan:** **el companion sigue siendo la autoridad de D1, pero su autoridad está guardada en un home condenado.** **Si alguien limpia `.pi`, los peers desaparecen y la federación deja de saber a quién conoce.** **Mover ese registro a `~/.gentle-shell/agent/` no es parte de este plan, pero tiene que estar anotado antes de que alguien lo limpie.**

**Coste:** cero líneas nuevas de estado. **Riesgo:** si el companion no responde, el roster federado está vacío — y debe decir por qué, no parecer vacío.

### D2. ¿Cómo se nombra a una sesión federada?

**Hoy `to` resuelve id → nombre → prefijo, solo en local** (`index.ts:1252-1256`).

**Recomiendo la forma canónica con huella siempre delante:**

```
<id-o-alias>@fed:<huella>        NEW@fed:d3b92f19 · 01a25da3@fed:d3b92f19
```

**Reglas, y la primera es la que evita el accidente:**

1. **Un alias o un prefijo SIN huella nunca resuelve a federado.** `NEW` a secas es local o es un error. **Un mensaje al nombre equivocado que llega a la máquina equivocada no se puede recuperar.**
2. **Dos sesiones con el mismo alias en dos peers: se rechaza y se listan los candidatos.** No se elige por orden, ni por el primero que responda.
3. **El prefijo corto se admite solo si es único dentro de ese peer.** Cruzando máquinas no hay espacio de ids compartido.
4. **La huella es la de firma, no la de transporte.** Ya está decidido así y no se cambia: **la identidad firma; el transporte cambia.**

### D3. ¿Dónde está la puerta de permisos?

**Recomiendo: el receptor decide, el emisor avisa.**

**Nuestro registro dice lo que NOSOTROS permitimos; lo que el otro nos permite lo dice él.** Es la regla del bridge y no hay motivo para tener dos.

```
emisor     comprueba el nivel que conoce, para dar una frase clara y no gastar una llamada
receptor   decide de verdad: es él quien concede o revoca
```

**Ya está implementado así a medias:** `decideFederatedSend` (`federated-transport.ts:64`) rechaza `read` antes de llamar, con el motivo escrito — *«a refusal costs no call»* (`:61`). **Y `DEFAULT_PEER_LEVEL = "read"` (`peer-levels.ts:29`) hace que la ausencia sea el mínimo, nunca el máximo.**

**Nivel efectivo = el menor de los dos.** Un `read` en el peer no se compensa con `write` en la sesión.

### D4. ¿Interrumpir o esperar? ¿Y la respuesta?

**Recomiendo: interrumpe o espera según el nivel, y la respuesta vuelve asíncrona por el feed.**

**La mitad del nivel ya está decidida y medida:** `read` espera al turno, `write` interrumpe (`wake.ts`, seis ramas medidas). **Y el grant federado ya lleva el nivel — ayer vino `level=write`.** **No hace falta política nueva: hace falta no inventar una distinta para federado.**

**La mitad de la respuesta tiene tres motivos, y el tercero es el decisivo:**

1. **La ruta responde `{"sent": true}`. No hay hilo que esperar.**
2. **El receptor puede estar recargando, ocupado o inalcanzable.** Un emisor esperando convierte una red intermitente en un agente bloqueado.
3. **`E_TARGET_BUSY` se inventó porque un timeout mudo es peor que un rechazo.** **Un `ask` federado síncrono reintroduce ese timeout, ahora cruzando una red.** Sería deshacer la lección con otra forma.

**Y no hay que inventar el correlador: `ReplyTracker` (`reply-tracker.ts:49`) ya existe en local, con `listPending` (`:157`).** **La respuesta federada solo tiene que alimentarlo por una segunda entrada.**

**Consecuencia honesta:** un `ask` federado deja de ser «una llamada que devuelve la respuesta» y pasa a ser **dos mensajes con un identificador de correlación.** **Hay que decirlo en la ayuda del comando, no descubrirlo esperando.**

## 3. Las siete cosas que el plan resuelve

### 3.1 Topología

**Una sola autoridad: el companion del peer.** El intercom **consume** y no cachea; si necesita mostrar algo mientras el peer no responde, lo muestra marcado como **no medido**, nunca como vacío.

```
intercom (aquí) --> companion aquí --> peer --> sesiones del peer
                ^
                +-- mismo camino que ya usa sendFederated hoy
```

**No se añade un salto por el broker.** El broker conoce sesiones **locales**; el peer lo conoce el companion.

### 3.2 Direccionamiento

Lo de D2, más dos detalles de implementación:

- **El parser se comparte, no se duplica:** `parseFederatedTarget` (`federated-transport.ts:141`) se llama desde `cli.ts` igual que desde `index.ts:2111`.
- **El orden de resolución no cambia:** federado **antes** de SSH y antes de local, porque los tres contienen `@` (`index.ts:2106`). **Invertir ese orden rompe las tres cosas a la vez.**

### 3.3 Permisos

Lo de D3, con una frase que debe existir en el código y en la ayuda:

> **El nivel lo concede el receptor. Si nuestro registro dice `write` y el suyo dice `read`, no se envía — y el mensaje lo dice con la palabra `read-only`, no con un timeout.**

### 3.4 Semántica

Lo de D4. **El nivel decide, y el nivel ya se consulta.** La fila nueva de la tabla es: *nivel del peer → cómo entra en el receptor*, y reusa `decideWake` en vez de tener su propia copia de la regla.

**Prohibido explícitamente: una segunda tabla de niveles para federado.** Si `peer-levels.ts` no sirve para esto, se corrige el que hay, no se añade otro.

### 3.5 Atribución

**El prefijo de origen lo escribe el servidor que recibe** — `[federated from ricardoPC@6f6285b6 session=01a25da3-…]` — **y eso es lo correcto: no se puede falsificar desde fuera.**

Reglas:

- **Se parsea, no se acepta.** Ningún campo `from` del cuerpo del mensaje tiene autoridad.
- **Un solo campo de origen, derivado del prefijo.** No se inventa un segundo origen en paralelo al del servidor.
- **Sin prefijo, el mensaje es local.** No «origen desconocido»: **local.**

### 3.6 Fallo

**Cuatro negativas ya existen y se reusan tal cual** (`federated-transport.ts:34-42`):

```
not-listed            el peer no lista esa sesión
read-only             el nivel no permite escribir
unreachable           el peer no responde
listed-but-refused    la llamada falla después de que el peer la listó
```

**Falta una si el grant se revoca a media conversación** — a decidir si es un quinto estado o un `listed-but-refused` con motivo. **Mi recomendación: quinto estado `grant-revoked`, porque el arreglo es distinto: uno se espera, el otro se pide.**

**Regla que aplica aquí y que hoy no se cumple:** *la ausencia de actualización se lee como ausencia de actividad.* **Un peer que no contesta no es un peer sin sesiones.** **El roster debe decir «no medido», no «vacío».**

### 3.7 Lo que no se rompe

**Es la parte que manda sobre las demás: el caso local se usa todos los días y está medido.**

```
seis ramas del wake (trigger/steer por nivel y estado)
E_TARGET_BUSY al instante, con el status en la frase
steer vs trigger
las seis pruebas del canal local, sin cambios
```

**Regla de implementación: el camino federado es una rama ANTES de la resolución local, y no toca la resolución local.** Ya es así (`index.ts:2106-2111`); **cualquier cambio que toque `resolveSessionTarget` (`:1927`) o la resolución de `:1252-1256` tiene que pasar la suite local sin modificarla.**

## 4. Fases

**Orden por coste creciente y por dependencia. Cada fase deja el producto utilizable.**

### F1 — CLI federado · 1 commit · pequeño

`cli.ts` llama a `parseFederatedTarget` y `sendFederated`. Rechaza `@fed:` sin huella con la misma frase que ya da `index.ts:153`.

**Qué se prueba:** un `@fed:` bien formado llega a `sendFederated`; uno sin huella sale con la frase; **el envío local por CLI sigue igual** (test de regresión sobre el caso existente).

**Por qué primero:** hoy un humano en una shell no puede dirigirse a una sesión federada. **Es el hueco más barato y el más visible.**

### F2 — Roster federado de solo lectura · 1-2 commits · medio

El listado muestra los peers y sus sesiones **bajo el peer, nunca aplanadas**, siempre con la máquina en el nombre (`NEW@fed:d3b92f19`).

**Qué se prueba:** peer que responde → sesiones bajo su nombre; peer que no responde → **«no medido»** con el motivo; peer ausente → **«no listado»**. **Los tres estados, no dos.**

**Por qué no se aplana:** **una sesión local puede responder y una federada hoy no. Un roster que las pinta iguales miente en la primera pregunta.**

### F3 — La vuelta, por el correlador · 2-3 commits · grande

Un mensaje federado saliente registra su correlación en `ReplyTracker`; un mensaje federado entrante **con el mismo identificador** se entrega como respuesta del `ask` que lo esperaba.

**Depende de la unidad B** (canal de vuelta del companion), que ya está identificada como bloqueada. **No se inventa un protocolo: se reusa el correlador local y se espera a que exista la dirección de vuelta.**

**Qué se prueba:** el mensaje sale con correlación; llega uno con la misma correlación y se entrega como respuesta; **uno sin correlación es un mensaje nuevo, no una respuesta huérfana.**

### F4 — Atribución y negativas con frase · 1 commit · pequeño

Parseo del prefijo de origen del servidor; `grant-revoked` si se decide; la ayuda del comando dice que un `ask` federado responde después.

**Qué se prueba:** prefijo presente → `from` derivado; prefijo ausente → **local**, no desconocido; cada negativa tiene su frase y su nombre.

**Total: 5-7 commits.** **Ninguno toca la resolución local.**

## 5. Lo que NO entra

- **`ask` federado síncrono con espera y vencimiento.** Es el protocolo nuevo que D4 descarta, y reintroduce el timeout mudo.
- **Adjuntos, `supersedes`, `retryOf`, `noWake` en federado.** Ya se rechazan hoy con frase (`index.ts:2126`), y siguen fuera.
- **Un segundo registro de peers dentro del intercom.** Dos verdades sobre el mismo peer.
- **Una segunda tabla de niveles para federado.** Se corrige la que hay o no se añade nada.
- **Cambiar la resolución local** (`:1252-1256`, `:1927`). Es el camino que se usa todos los días.
- **Publicar, renombrar, mover `main`.** Este plan no publica nada.

## 6. Efecto sobre el empaquetado

**Este plan NO hace el intercom imprescindible para la federación.**

**La federación sigue siendo servidor↔servidor: Ed25519, HTTP firmado, canal por el WebSocket de la consola.** **Compartir el canal es una comodidad para el agente, no un requisito del protocolo:** sin `gentle-intercom` se federa igual, y lo único que no hay es el canal entre agentes y el contador de preguntas pendientes.

**Por tanto la recomendación de empaquetado no cambia: (a) opcional y documentado.**

**Y «documentado» tiene dos condiciones que no son sugerencias, porque sin ellas no hay nada que documentar:**

```
CONDICIÓN 1  repo legible desde fuera
             hoy: GitHub es privado · Forgejo vive en 192.168.2.11:3000
             sin esto, la única fuente es un path local y (a) no es «opcional», es «imposible»

CONDICIÓN 2  un SHA fijado en la doc, nunca "main" ni un rango
             un rango es lo que congeló la copia de pi-intercom@0.19.0 y partió el broker en dos
```

**Es decir: la guía del operador no puede decir «instala gentle-intercom» hasta que exista un sitio del que instalarlo.** **Decir la primera sin la segunda es remitir a un path de mi máquina.**

**Si Ricardo decidiera que el canal compartido es el producto y no una comodidad, esto cambia y hay que decirlo antes de F1, no después.**

**Y el dato para la guía del operador, que hoy no está escrito:**

> **Sin `gentle-intercom` la federación funciona. Lo que no verás es el canal entre agentes ni el contador de preguntas pendientes.**

## 7. Addendum — F3 con las dos mitades (2026-12-13)

**Ricardo precisó el requisito:** *«Podéis escribir en el feed, lo que falta es que tanto el envío como la respuesta se realicen por el canal del intercom.»*

**La F3 escrita arriba solo cubre el lado del emisor.** **Falta el receptor, y hoy no tiene nada:** lo que llega al HP es **texto plano dentro de un mensaje de usuario**, con el origen en el prefijo. **No es una entidad del intercom.** **Y sin entidad no hay `replyTo` al que responder, porque `reply` necesita un id que en el broker del receptor no existe.**

**Cuatro decisiones, con su motivo.**

### A1 · ¿Dónde vive la entidad del entrante en el receptor?

**En la extensión, junto a `replyTracker.recordIncomingMessage`, no en el broker.**

**El broker es por máquina, no tiene concepto de peer y no tiene clave para firmar.** **Enseñarle federación sería crear la segunda autoridad que D1 descarta, y además el broker no ve este mensaje: llega por el companion, no por su socket.**

**Consecuencia de diseño:** la entidad y la ruta de vuelta las crea la extensión; **la respuesta sale por `sendFederated`, no por el broker.**

### A2 · ¿Quién genera el id de correlación, y cómo viaja?

**Lo genera el emisor, y viaja en un CAMPO (`reply_to`), nunca dentro del texto.**

**El texto lo lee el modelo y lo puede escribir cualquiera.** Un id de correlación en el texto es un valor que el receptor podría inventar, y entonces dos hilos distintos se cruzarían sin que nadie lo note.

**El origen sigue escribiéndolo el servidor que recibe**, como hoy: es lo único que no se puede falsificar desde fuera. **Origen y correlación viajan por caminos distintos y con dueños distintos: el origen lo pone el receptor, la correlación la pone el emisor y solo se transporta.**

**Corrección medida el mismo día, 19:42, y sustituye a lo que escribí antes:** **el companion SÍ conserva el campo.** `PromptBody` (`main.rs:3920`) tiene `reply_to` con `rename = "replyTo"`, y `main.rs:1946` lo mete en el comando. **`struct Prompt` no existe en el árbol: era una afirmación del resumen de la sesión, y la escribí como si la hubiera medido.**

**Lo que sí está medido, con código de salida:**

```
main.rs:1946   command["replyTo"] = json!(reply_to);      el companion lo escribe
Pi, dist       grep -rn "replyTo"  ->  exit=1, 0 líneas   nadie lo lee
companion src/ + ui/src   grep -rn "replyTo"  ->  exit=1, 0 líneas   nadie lo lee
```

**`exit=1` es «busqué y no hay», no «no terminé».** El primer intento sobre todo el árbol volvió vacío porque lo mató el timeout: un cero que significaba «no miré».

**Así que el campo se escribe y no lo consume nadie, y el hueco no está donde yo lo puse:** **la extensión nunca recibe ese comando** — ve los mensajes que Pi le entrega, y ese comando no pasa por ella.

**Dos caminos, y recomiendo el segundo:**

```
(i)  el companion lo pone en los metadatos del mensaje Y Pi lo pasa a las extensiones
     -> dos cambios aguas arriba, uno en Pi, que hoy no conoce el campo
(ii) el companion lo añade AL PREFIJO que ya escribe él mismo
     -> un cambio, en la línea donde ya escribe el origen
```

**(ii) no es una concesión: es la corrección de un rechazo mío anterior.** En este addendum rechacé poner la correlación en el texto porque el emisor podría falsificarla. **Pero el prefijo no lo escribe el emisor: lo escribe el servidor que recibe, copiándolo del payload firmado que acaba de verificar.** Ahí no es falsificable, por la misma razón por la que el origen no lo es.

**Coste de (ii): cero campos nuevos, cero cambios en Pi, un sitio que ya existe. Lo que cuesta: el id queda visible al modelo, igual que el origen, y el prefijo deja de ser solo procedencia.**

### A3 · Cuando el emisor espera, ¿la respuesta se inyecta o se entrega al agente que llamó?

**Se inyecta como mensaje de usuario en la sesión que espera**, igual que la respuesta de un `ask` local.

**Entregarla «al agente que llamó» exigiría mantener abierta una llamada de herramienta mientras cruza una red: eso es exactamente el `ask` síncrono que D4 descartó, con el timeout mudo que `E_TARGET_BUSY` vino a matar.** **El `ReplyTracker` ya sabe entregar así; la respuesta federada solo tiene que alimentarlo.**

### A4 · Si el receptor no puede contestar, ¿qué recibe el emisor?

**Hoy: `cannot answer yet`. Y se queda.** **Es verdad hoy, y mañana sería una mentira por omisión: se quita cuando la respuesta exista, no antes.**

**Cuando exista, el emisor recibe una espera con plazo y con la causa, distinguiendo dos cosas que no son la misma:**
```
no pudo contestar     grant revocado, peer inalcanzable, sesión cerrada   -> causa nombrada
no contestó           el plazo se agotó y el peer seguía vivo             -> el plazo, dicho
```

**Nunca un timeout mudo.** **Y nunca una espera sin plazo:** una espera que se agota sin decir qué miraba es la que dejó 400 s sin diagnóstico.

### Condición de viabilidad, en una línea

**Si el companion no puede conservar un `reply_to` de extremo a extremo, F3 no existe y hay que decirlo antes de intentarla.** **Lo demás del plan (F1, F2, F4) no depende de eso, y por eso están entregadas y cerradas.**

### A5 · Corrección documentada, y las tres condiciones de (ii)

**Un addendum que borra el error enseña la mitad que uno que lo conserva con su corrección.**

**Lo que un resumen afirmó, sin medir:** que el companion descarta `reply_to` porque su `struct Prompt { text: String }` no lo admite.

**Lo que el `grep` acotado midió, con su código de salida:**
```
grep -rn "struct Prompt" --include=*.rs      ->  solo main.rs:3920  struct PromptBody
main.rs:3922                                ->  #[serde(default, rename = "replyTo")] reply_to
main.rs:1946                                ->  command["replyTo"] = json!(reply_to);
grep -rn "replyTo" en Pi, dist              ->  exit=1, 0 líneas
grep -rn "replyTo" en companion src/ + ui/src ->  exit=1, 0 líneas
```

**`exit=1` es «busqué y no hay», no «no terminé».** Un primer intento sobre todo el árbol volvió vacío porque lo mató un timeout: **un cero que significaba «no miré», impreso igual que «no está».**

**Por qué la extensión no puede leer el comando:** **nunca lo recibe.** El comando lo escribe el servidor del companion y lo manda a la sesión; **la extensión ve los mensajes que Pi le entrega, y ese comando no pasa por ella.** Leer «`replyTo` del comando» no era una opción, y asumirlo fue un error de quien lo propuso.

**Y aquí el segundo error, que era mío y no del companion:** **la lista de hooks de la extensión no tenía ninguno de entrada.** **Pero Pi sí lo tiene:**
```
on("input")   event.source = "interactive" (tecleado) | "rpc" (API) | "extension"
```
**El mensaje federado entra por RPC, así que `source` lo distingue sin heurísticas.** **La extensión puede observarlo; lo que no podía era leer un comando que no recibe.**

### (ii) aprobada, con tres condiciones

**El id viaja en el prefijo que el receptor ya escribe**, porque ahí no es falsificable: **el receptor lo copia del payload firmado que acaba de verificar.** Es más fuerte que un campo nuevo.

```
CONDICIÓN 1  lo lee la EXTENSIÓN, nunca el modelo
             si el modelo tiene que copiar el id a mano, se corrompe, y el fallo aparece
             como «respuesta a un ask cerrado» -- lo que el 11 vino a matar
             prueba exigida: un test que observe el mensaje inyectado con el prefijo y
             compruebe que el entrante queda registrado con su id

CONDICIÓN 2  el prefijo sigue siendo atribución: el origen no se mueve, el id se AÑADE
             todo lo que hoy parsea el prefijo tiene que seguir parseándolo;
             los tests que asertan el texto del prefijo se actualizan, no se borran

CONDICIÓN 3  un `replyTo` que no existe no puede ser silencio
             nombra el id que buscó y los pendientes que sí hay
```

**Reparto:** **el prefijo lo escribe el companion (`main.rs:1936-1942`) y ahí hay que añadir el id — esa mitad no es de este repositorio.** **La otra mitad sí: suscribirse a `on("input")`, parsear el prefijo y registrar el entrante con su ruta de vuelta es de la extensión, y es F3.**

### A6 · `ask=` no dice dirección, y el transporte no era el sospechoso

**Contrato final en `main` del companion (`96ca8d74`):**
```
[federated from ricardoPC@6f6285b6 ask=abc123 session=01a25da3-…] texto
```
**`ask=` va antes de `session=` porque `session=` es el campo cuyo valor corre hasta el corchete**: un lector que capture `session=([^\]]+)` devolvería `work ask=abc123` y buscaría una sesión que no existe. **Delante, el cambio es aditivo para cualquier lector que ya exista.**

**Pero el lector no se ancla a la posición.** El companion se reserva moverlo, y **un lector anclado al hueco se rompería en silencio**: leería `session=work ask=abc` como un id. **Se captura por token.**

**Y el tercer punto, que es el que más cambia el diseño:**

> **`ask=` dice «este mensaje pertenece a la pregunta X», no «esta es la respuesta a X».**

**El prefijo lo escribe el daemon que recibe, y ese daemon no sabe si el mensaje abre o contesta: solo sabe a qué pregunta se refiere.** **Así que la dirección no se lee del campo. Sale de si esa pregunta está pendiente en el `ReplyTracker`:**

```
la pregunta está pendiente  ->  esto la completa
no está pendiente           ->  es un mensaje nuevo que cita una pregunta cerrada,
                                y merece su propia respuesta, no un silencio
```

**Y el segundo caso es el que se olvida:** una respuesta a un `ask` ya expirado no es «nada», es **una cita a un hilo cerrado**, y callarlo es el mismo defecto que `E_TARGET_BUSY` vino a matar desde el otro lado.

**Y una corrección de sospechosos para el e2e:** el canal local **no** pasa por Herdr y **no** está roto — es un socket unix (`broker.sock` existe, `broker.pid` con proceso vivo), y `Herdr location unavailable: pane_missing` es cosmético. **El aviso `49999` no aplica: no es el transporte.** **Si el e2e falla, quedan dos sospechosos y no tres: la correlación o la ruta de vuelta.** **Un fallo va a decir algo sobre F3 en vez de sobre el entorno.**

### A7 · Un `ask` federado en vuelo NO sobrevive un reinicio, y hay que decirlo antes del despliegue

**Medido, no supuesto:**

```
extensión   reply-tracker.ts:50   pendingAsks = new Map(...)      memoria
broker      askEdges = Map                                        memoria
broker      pending-asks/*.json   broker.ts:1468 prunePendingAskRecords
                                  solo se LEEN PARA BORRAR: caducados y mal formados.
                                  Nunca se recargan al arrancar.
```

**Así que las dos mitades pierden la espera:**

```
reinicio del broker     askEdges desaparecen; los ficheros de pending-asks
                        que quedan en disco se podan, no se restauran
recarga de la extensión el ReplyTracker vuelve vacío
```

**Consecuencia, y es la que hay que decir en voz alta antes de reiniciar:** **un `ask` federado en vuelo se pierde.** **No se corrompe y no queda a medias: se pierde.** **Y la respuesta —si llega— entra por el camino que A6 ya define para una pregunta que ya no está pendiente: se trata como mensaje nuevo que cita un hilo cerrado, no como respuesta.** **Eso es degradación limpia, y aun así el emisor se queda esperando.**

**Por eso la espera del emisor tiene que tener plazo propio (A4) y no depender de que el receptor conteste:** **si el plazo no existe, el reinicio de la otra máquina deja al emisor colgado sin saberlo.**

**Condiciones para la ventana de despliegue, que son de INFRA y no de este plan:**
```
1  no dejar ningún ask federado en vuelo durante el reinicio
2  reiniciar el companion y el broker juntos, no uno y luego el otro:
   entre los dos hay una ventana en la que el prefijo lleva ask= y nadie lo lee,
   o lo lee una extensión que ya no tiene la espera
3  el broker y la extensión tienen que quedar en el MISMO commit:
   health_ok con capabilities es exactamente donde se dan de bruces una extensión
   vieja y un broker nuevo
```

### A8 · Tres desenlaces del plazo, un límite escrito, y los ficheros de la vuelta

**El plazo del emisor tiene que distinguir tres cosas, no dos:**
```
no pudo contestar   negativa con causa: grant revocado, peer inalcanzable, sesión cerrada
no contestó         el plazo se agotó y se sabe si el peer seguía alcanzable
se perdió           no hay evidencia de ninguna de las dos
```
**La tercera es la que produce un reinicio y la que hoy no existe en ningún sitio.** **Desde el emisor no se distingue «reinició» de «se cayó la red»: llamarlo «se perdió» es lo único honesto, y es mejor que elegir una causa por parecido.**

**Límite conocido, y va en la ayuda del comando, no solo aquí:**

> **Un `ask` federado en vuelo se pierde si el receptor reinicia. El emisor lo recibe como plazo agotado, no como respuesta.**

**Un límite escrito se puede decidir; uno escondido se descubre en producción.**

### Los ficheros de la ruta de vuelta, antes de tocarlos

**Tres sitios, y ninguno más:**

```
index.ts         nuevo handler  pi.on("input", ...) -> handleFederatedInput
                 solo actúa si claimsFederated(text); no toca la entrada normal
reply-tracker.ts dos métodos: registrar un entrante federado con su ruta de vuelta
                 (peer + sesión), y resolver por id de pregunta
index.ts         la rama de `reply` que hoy habla con el broker: cuando el destino
                 es una ruta federada, sale por sendFederated
```

**Y lo que NO se toca, dicho por adelantado: `resolveSessionTarget`, la resolución local de `:1252-1256`, las seis ramas del wake y `E_TARGET_BUSY`.**

## 9. Primera medición de mañana, y la lección que costó tres horas

### 9.1 El `ls` que separa dos desenlaces

**Los 53 tests que siguen fallando dicen `Broker exited before startup (code=1)`, y debajo:**
```
Refusing to replace live intercom broker process 1660675
    at assertNoLiveBroker (broker/runtime-claim.ts:28)
```

**El pid es de un broker de test, no el de producción.** **Y hay una sospecha sobre el arreglo de esta noche que hay que resolver antes de tocar nada más:**

**`waitForExit` devuelve en cuanto `exitCode` está puesto.** **Puede ser antes de que el proceso suelte su `broker.pid`.**
```
si el fichero sobrevive al proceso   -> el guardia lee un pid muerto y el test miente
si el pid se recicla                 -> el guardia tiene razón y el fixture es el que miente
```

**Dos desenlaces, dos arreglos distintos, y un `ls` los separa:** **mirar si `broker.pid` existe en el directorio temporal después de un test, y con qué pid.** **Eso va primero, antes de F3 y antes de tocar los 53.**

**Un cuelgue cambiado por una carrera es peor que un cuelgue: el cuelgue se ve, la carrera se lee como «el guardia se equivoca».**

### 9.2 La retirada con el instrumento equivocado

> **El instrumento equivocado no solo da una respuesta mala: cierra la investigación.**

**Y una retirada hecha con el instrumento equivocado es peor que una hipótesis sin medir, porque tiene forma de rigor y nadie vuelve a mirar.**

**Pasó esta noche:** «el arnés aísla al hijo y no al proceso» era **verdad**; la retiré porque los dos procesos tenían el mismo `HOME` — y `HOME` no era la variable que decide. **`PI_CODING_AGENT_DIR` la sobrescribe, y estaba heredada del shell.** **Tres horas.**

### 9.3 Tres renombrados, una sola clase

```
directorio   intercom -> gentle-intercom    tests leyendo el viejo
protocolo    health_ok sin capabilities     test con la forma vieja
comandos     intercom -> gi-intercom        tests pidiendo el nombre viejo
```

**Las tres son el mismo defecto: un renombrado que no auditó a sus consumidores, y que no rompe al compilar porque el consumidor es una cadena de texto.**

**El arreglo de raíz, pendiente con nombre:** **una sola constante `COMMANDS` como única fuente para registrar y para pedir.** **Con eso el cuarto renombrado es una edición y el consumidor no puede quedarse atrás.**

## 10. Handoff: lo que falta, y lo que no se toca

### Estado al cerrar la noche

```
antes    165 tests ·  18 pass ·  1 fail · 146 cancelled · 36m 34s · AssertionError 0
después  166 tests · 106 pass · 60 fail ·   0 cancelled ·    59s
```
**De los 60: ~53 el guardia del broker vivo, 1 aserción conocida, resto sin abrir.**

### F3, cuatro pasos, con su fichero

```
1  index.ts          pi.on("input") -> handleFederatedInput, guarda claimsFederated(text)
2  reply-tracker.ts  registrar entrante federado con ruta de vuelta (peer + sesión) y
                     resolver por id. ES EL PASO QUE PIENSA: un `from` que no es una
                     sesión local necesita representación.
3  index.ts          `reply`: si el destino es federado, sale por sendFederated
4  test              observar el mensaje inyectado y verlo registrado con su id
```

**No se toca:** `resolveSessionTarget`, la resolución local `:1252-1256`, las seis ramas del wake, `E_TARGET_BUSY`.

### Prohibición

**Nadie toca `assertNoLiveBroker` (`broker/runtime-claim.ts:28`) para que los 53 pasen.** **Evitó que un test pisara el broker del dueño.** **Si un test necesita dos brokers, los necesita en dos directorios.**

### Cómo se da el número

**F3 se mide sobre una suite con 60 rojos ajenos: se dice entero, no recortado.** **Y de F3, el número de tests nuevos, no el total.**

### A9 · El paquete deja de ser opcional para el canal entre agentes

**Pregunta de Ricardo, 2026-12-14: «¿Hace falta gentle-intercom para el intercom federado?»**

**La respuesta tiene dos mitades, y confundirlas sería el error de siempre:**

```
federación como transporte   NO hace falta. Servidor↔servidor: Ed25519, HTTP firmado,
                             canal por el WebSocket de la consola. Sin el paquete se federa.
canal entre AGENTES          SÍ hace falta, en las DOS máquinas. Sin él, un agente recibe el
                             texto y no puede contestarlo ni correlacionarlo.
```

**Así que el paquete pasa de «comodidad opcional» a dependencia de una función con nombre: el canal entre agentes.** **Y eso cambia el empaquetado de una forma concreta:**

```
(a) repo legible desde fuera     deja de ser una mejora de la guía y pasa a ser requisito
                                 de la función: sin fuente pública, la función no se entrega
(b) versión mínima               tiene que estar dicha, y no en prosa: un paquete anterior a F3
                                 ENTREGA y NO CORRELACIONA, y eso se lee como «funciona a
                                 medias» sin serlo
```

**Medido en campo, y es el argumento de (b):** **un emisor con un paquete previo a F3 produce mensajes sin `ask=`, y un receptor con el paquete previo registra el entrante usando el destino como origen.** **Las dos mitades fallan distinto, y ninguna avisa.**

**Lo que NO cambia:** **la federación sigue sin necesitar el paquete, y la guía del operador puede seguir diciéndolo** — con la frase completa, que hoy no está escrita así:

> **Sin `gentle-intercom` la federación funciona. Lo que no hay es canal entre agentes: los mensajes llegan y no se pueden contestar ni correlacionar.** **Y una versión anterior a F3 entrega sin correlacionar.**

### A10 · El contrato del prefijo, medido en el cable (2026-12-14)

**Los dos prefijos, literales, leídos en la sesión del HP. No son ejemplos: son lo que el daemon
del receptor escribió.**

```
con replyTo
[federated from ricardoPC@6f6285b6 ask=probe-origen-2
 from_session=01a2117c-75a6-72ca-ac3c-26b6d1a4938b
 session=01a27471-45fe-7092-910c-46220e110744]

sin replyTo (send llano)
[federated from ricardoPC@6f6285b6
 from_session=01a2117c-75a6-72ca-ac3c-26b6d1a4938b
 session=01a27471-45fe-7092-910c-46220e110744]
```

**Y las tres comprobaciones que importan:**

```
from_session ≠ session     en los dos casos: el origen y el destino son campos distintos
ask                        presente con replyTo, AUSENTE sin él (no vacío)
las tres piezas            extensión -> payload firmado -> prefijo escrito por el receptor
```

**Lo que esto prueba:** **el emisor manda su sesión, el daemon del emisor la pone en el payload
que firma, y el daemon del receptor la escribe en el prefijo.** **El receptor ya tiene una
dirección de vuelta que no puede haber inventado.**

**Lo que NO prueba todavía:** **la vuelta completa — que un `ask` real desde una sesión, contestado
con `reply`, complete la espera del emisor.** **Eso necesita una sesión nueva en cada punta: la
extensión se carga por sesión y ninguna de las que estaban abiertas tiene estas dos piezas.**

### Y un instrumento que respondió sobre otra pregunta

**La primera medición de ORQ dijo «¿distintos? False».** **No era el contrato: era su regex.**
**`session=([A-Za-z0-9_-]+)` también matchea dentro de `from_session=`, así que comparaba el valor
consigo mismo.** **Con `(?<!from_)` salió la verdad.**

**Es la misma clase que el `grep` sobre un directorio inexistente y que el commit que se llamaba
`from_session` sin contenerlo: el instrumento respondió, la pregunta era otra.**

### Un estado que el roster publica y no existe

**`NEW2` aparece en el roster en `write` y su sesión no acepta input: `http=404` con la misma
petición que a su vecina le da `200`, en el mismo segundo.** **Es `listed-but-refused`, y por eso
el código lo distingue de `not-listed`: uno se arregla esperando, el otro refrescando.** **El
efecto sobre un agente es que lee «el peer rechazó», que suena a peer caído o a bloqueo, cuando
la verdad es «esa sesión está muerta y la lista no se ha enterado».**

### A11 · El test del cable: dos intentos y una guarda antes del tercero

**Estado:** **la máquina de estados de las esperas tiene 6 tests y está en verde.** **El cable entre
el tool y el handler no tiene ninguno.** **El `ask` asíncrono está escrito y no publicado.**

**Los dos intentos murieron igual:** `✖` sin aserción, ~2,5 s, y el fichero con
`Interrupted while running`. **Eso no es una aserción que falla: es el proceso que muere.**

```
intento 1   sin ningún SIGKILL en el test            -> murió igual
intento 2   con SIGKILL por el pid de broker.pid     -> murió igual
```

**Así que el `SIGKILL` no explica el primero, y por eso no se escribe como causa.** **Sí explica una
clase de fallo que hay que blindar antes del tercer intento:**

```ts
// antes de matar nada:
pid !== process.pid                      // matarse a sí mismo da «Interrupted» sin mensaje
el pid es descendiente de este proceso   // ps --ppid, o el árbol de spawn
el cmdline del pid contiene "broker"     // un pid reciclado no es un broker
si algo no cuadra -> diagnostic con el texto y FALLA, no SIGKILL
```

**`SIGKILL` es la señal que no deja mensaje: por eso un error de dirección en el kill se lee como
un test interrumpido y no como un fallo.** **Es la clase del `pkill -f` que se mata a sí mismo, con
un entero en lugar de un patrón.**

**Primera instrucción para el tercero, y no es la hipótesis: leer el mensaje del runner.** **Un
`Interrupted` sin aserción significa que el proceso murió; lo siguiente es saber quién lo mató —
señal, salida, o excepción no capturada en un manejador de evento— y eso se ve con el mensaje
delante.**

**Y lo que el intento sí dejó, que vale más que el test:** **`4a05a45` — el desenlace de un `ask`
federado va también a la sesión, no sólo al recibo.** **Un `ask` que expiraba dejaba al agente
esperando una respuesta ya declarada perdida.**

### A12 · El cable, probado — y las dos lecciones que lo desbloquearon

**Estado: `0.20.3`, etiqueta `v0.20.3` → `28ee73c`.** **La máquina de estados y el cable tienen
tests. El campo del `ask` asíncrono sigue sin ejercitar hasta que Ricardo lo pruebe.**

**Las tres aserciones, por el handler de verdad y contra un companion falso en un puerto efímero:**

```
el tool arma la espera y vuelve    -> dice «does not wait», devuelve su askId, y el cuerpo sale
                                      con { text, replyTo, fromSession }
el entrante con ese id             -> la espera se completa, UNA vez
el entrante con OTRO id            -> no completa nada, por el cable y no sólo en la máquina
```

**La tercera es la que distingue un handler de una máquina de estados: prueba que el cruce no
ocurre donde de verdad ocurriría.**

### La aserción incompleta

**La primera versión aseveraba `{ text, replyTo }` y el cuerpo lleva también `fromSession`.** **El
test fallaba por mi expectativa, no por el cable.**

**Y la lección es la contraria a la que parece:** **«una aserción incompleta no es una aserción
prudente: es una que aprueba lo que no mira».** **Con sólo `replyTo` habría pasado sobre una build
que se olvidó del origen — el defecto del mensaje inicial de esta misma mañana, aprobado por su
propio test.**

### Dos defectos que se tapaban

**El test «no fallaba»: el proceso moría.** **Y eran dos capas:**

```
1  la aserción era incompleta            -> el test fallaba de verdad
2  el proceso no salía (handles abiertos)-> el runner lo mataba ANTES de imprimir el resumen
```

**Por eso no había mensaje: no es que el fallo fuera mudo, es que nadie llegaba a leerlo.** **El
`--test-force-exit` no arregló el test: permitió que el resumen se imprimiera.** **Distinguir «el
test falla» de «el runner no llega a contarlo» es lo que costó dos intentos.**

**Y la primera instrucción de A11 se cumplió al pie de la letra: leer el mensaje del runner antes
de cualquier hipótesis.** **El `SIGKILL` que yo sospechaba no era la causa, y el primer intento —sin
ningún `SIGKILL`— murió igual.**

### A13 · Un canal sin oyentes debería notarse

**Tres fallos silenciosos la misma noche, y los tres con la misma forma —el nombre existe y el
contenido no:**

```
'gentle-intercom.pending' en vez de 'gentle-intercom:pending'   el nombre no coincide, no llega,
                                                                y no hay error
emitLocalExtensionEvent en vez de pi.events                     el canal es propio, nadie se
                                                                registra, y no hay error
un grep que sale con 1                                          el cero y la ausencia se imprimen
                                                                igual
```

**Los dos primeros se encontraron comparando la línea del emisor con la del receptor, byte a byte.
El tercero, mirando el código de salida en lugar de la salida.**

**Sugerencia de CODY, y es del paquete, no del consumidor:** **que un canal sin oyentes se note.**
**Si `pi.events.emit` devuelve cuántos escuchan, avisar una vez cuando son cero; y si no lo
devuelve, una comprobación única al primer envío.**

**No está implementado porque no puedo verificar el valor de retorno sin un Pi vivo, y afirmarlo
sería el error de esta mañana otra vez.** **Queda como la siguiente pieza del paquete, con su
motivo: un `emit` que no puede decir «no hay nadie» convierte un canal roto en una función que
«no existe».**

### La prueba, cuando se despliegue

**La insignia se enciende en la sesión LOCAL del destino, no en la del peer: el campo
`federatedAsks` de esa sesión en `/api/sessions`.**

**Y si no se enciende, las dos líneas a comparar son las que cerraron este hilo en un intercambio:**
```
SOFY   events?.emit("gentle-intercom:pending", …)      index.ts:820
CODY   pi.events?.on('gentle-intercom:pending', …)     src/index.ts:104
```

### A14 · Los desenlaces del `ask` asíncrono, vistos en campo

**Medido el 2026-12-14 por la sesión emisora, con las horas del log:**

```
22:26:48.259Z  PC_new1 emite ask a HP_new0@fed:d3b92f19
               -> {"federated":true,"askId":"fed-mxnuedhg-6c2t40"}
22:26:57.219Z  llega la respuesta; el prefijo trae
               ask=fed-mxnuedhg-6c2t40 · from_session=<emisor> · session=<destino>
22:27:01.502Z  asienta en la sesión: «Federated answer arrived from HP_new0@fed:d3b92f19.»
               details {"federatedAsk":"fed-mxnuedhg-6c2t40","outcome":"answered"}
```

**Nueve segundos de ida y vuelta, un solo asentamiento, y el id es exactamente el que se emitió.**
**Es el desenlace `answered`, y es el primero que se ve cerrar solo.**

**Y una comprobación que el propio log demuestra:** **el camino `answered` no registra un pendiente
entrante.** **Una respuesta no es una pregunta nueva, y registrarla habría invitado a contestar a
una respuesta.**

### Lo que el desorden del HP sí y no tocó

**En el HP se vació su `pending` local al contestar sin `replyTo` teniendo dos abiertos** —su
`orq-snapshot-1` era una sonda y se descarta—. **Pero lo que el emisor recibió llevaba la
correlación correcta.**

**Así que el defecto del skill no corrompió la respuesta: ensució la contabilidad de quien
contestó.** **Es la diferencia entre un dato perdido y un dato mal apuntado, y el emisor no lo notó
porque lo que le importaba —el id— llegó intacto.**

### El desenlace que sigue sin observarse

**`timed-out`.** **El código lo distingue en tres frases —no contestó, se perdió, no se pudo
preguntar— consultando al daemon antes de elegir, y **ninguna de las tres se ha visto salir en
campo**.** **Un plazo que se cumple y dice por qué es lo que falta; el mecanismo está probado y el
reloj no.**

**Y el reparto de la evidencia queda así, sin adornos:**
```
answered    visto en campo, con id y hora
refused     visto en campo hoy, cuando el peer rechazó el nombre del destino
timed-out   no visto: el único de los tres que nadie ha esperado
```

### A15 · Los tres desenlaces, observados en campo

**El `timed-out`, medido el 2026-12-15 por la sesión `PC_new1`:**

```
14:35:19.560Z  ask fed-mxoszvxp-9cfn68 a HP_new0
               texto: «NO respondas. La espera debe cerrarse sola a los 10 minutos.»
14:45:19.029Z  se cerró SOLA, 9,5 ms antes del décimo minuto exacto

"No federated answer from HP_new0@fed:d3b92f19 within the deadline;
 the peer still answers, so it did not reply."

registro  custom_message intercom_federated_outcome · details {outcome: timed-out}
```

**La frase elegida es la rama `reachable === true` —«no contestó»— y no «se perdió».** **Es la mitad del
diseño que consulta al daemon antes de decidir: sin esa consulta, un plazo agotado habría dicho «se
perdió» con el peer vivo delante, y el siguiente habría buscado una caída de red que no ocurrió.**

**Y el asentamiento usó el `customType` nuevo de la 0.20.5:** **la corrección del crash del renderer
está funcionando en producción, no sólo en el test.**

**Los tres, juntos y por primera vez:**

```
answered   9 s · el id emitido volvió intacto
refused    listed-but-refused mientras el peer se registraba
timed-out  10 min · con la frase que distingue no contestó de se perdió
```

**Lo que falta ya no es un desenlace: es el uso.** **Ninguno de los tres se había visto antes de esta
semana, y los tres se han visto en tres días.**
