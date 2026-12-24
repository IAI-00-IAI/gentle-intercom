# gentle-intercom

**El canal entre agentes.** Mensajería directa 1:1 entre sesiones de Pi en la misma máquina y
—a través de [gentle-companion](https://github.com/IAI-00-IAI/gentle-companion)— entre sesiones
de máquinas distintas, con los niveles de permiso que cada par se concede.

[Read in English](README.md)

```text
Local:      Alt+M o /gi-intercom para elegir una sesión y enviarle un mensaje
Federado:   enviar a <sessionId>@fed:<huella>, y la respuesta vuelve a ti
```

## Léelo antes de instalar

**Qué es.** Una extensión de Pi que da a la sesión una herramienta `intercom` y un broker que
enruta mensajes a otras sesiones por nombre o por id. La federación es la misma herramienta con
una dirección cualificada por par, así que un agente puede preguntar a una sesión de otra máquina
y recibir la respuesta.

**Qué exige.**
```
Node               >= 20.6.0   (usa --import)
gentle-companion   0.9.0 o superior, en las DOS máquinas, para todo lo federado
este paquete       en las DOS máquinas, para el canal entre agentes
```
**Sin el companion no hay federación; sin este paquete no hay canal.** Son dos trabajos con dos
relojes distintos, y ninguna de las dos versiones es «la más nueva».

**Qué NO hace.** No federa sesiones por sí solo. El companion es dueño del registro de pares, de
las claves y del transporte firmado; este paquete es el extremo del agente.

**La versión importa, y el silencio es el problema.** Un paquete anterior a **0.20.3** **entrega y no
correlaciona**: el mensaje llega, la respuesta no se puede casar con la pregunta, y ninguna de las
dos puntas puede ver por qué. Las dos necesitan 0.20.3 o superior.

**La correlación está probada entre dos máquinas distintas.** Una pregunta salió de una y volvió a
ella:

```
ida    ask=orq-e2e-1  from_session=<emisor>  session=<peer>
vuelta ask=orq-e2e-1  from_session=<peer>    session=<emisor>
```

**El emisor recuperó su propio id**, y eso es todo: la respuesta encontró su pregunta a través de
una red, y el prefijo enseña de dónde salió cada campo.

**Lo que sigue sin probarse: el `ask` asíncrono.** El mecanismo existe —un envío con correlación,
una espera armada antes de salir, tres desenlaces— y **nadie ha visto todavía una espera real
cerrarse sola, ni por respuesta ni por plazo.** Trata un `ask` federado como
entregado-y-en-seguimiento, que es lo que dice la herramienta al enviar.

**Licencia: AGPL-3.0.** Copyleft fuerte; algunas organizaciones no pueden adoptar una dependencia
AGPL, y eso importa antes de instalar, no después. El paquete deriva de
[pi-intercom](https://github.com/nicobailon/pi-intercom) de Nico Bailon bajo MIT, y ese aviso se
conserva sin modificar en [LICENSE-MIT](./LICENSE-MIT).

## Instalación

**En npm y en el repositorio.** `gentle-intercom` está publicado en npm — última `0.21.0`, con
procedencia (provenance) mediante trusted publishing — así que hay dos caminos, y una regla que
evita que los dos envejezcan mal. (El tarball de npm desde 0.21.0 ya no arrastra la frase vieja
«todavía no está en npm» en su README; se corregirá en npm con la próxima release.)

**Dentro de un agente de gentle-shell** — la extensión y su skill, donde el shell las busca:

```bash
gentle-shell install npm:gentle-intercom@0.21.0
```

`gentle-shell` reenvía `install` a `pi install`, así que `pi install npm:gentle-intercom@0.21.0` es
el mismo comando desde un Pi sin shell. Desde el repositorio, en cambio, fijando la etiqueta:

```bash
gentle-shell install git:github.com/IAI-00-IAI/gentle-intercom@v0.21.0
```

En cualquiera de los dos casos añade el paquete a `settings.json`; el skill llega como
`skills/gentle-intercom/SKILL.md`.

**En las dependencias de un proyecto** — para un árbol que lo incorpore:

```bash
npm install gentle-intercom@0.21.0
```

O desde el repositorio: `npm install github:IAI-00-IAI/gentle-intercom#v0.21.0`.

**Dos gramáticas, y no son intercambiables:** `git:host/ruta@ref` para el instalador de Pi,
`host/ruta#ref` para npm a secas — y, al instalar desde el registro a través de Pi, `npm:pkg@version`.
**La forma de npm a secas (`pkg@version`) pasada al instalador de Pi es un error de especificación,
no un paquete.**

**Sin referencia** — `gentle-shell install git:github.com/IAI-00-IAI/gentle-intercom` — sigue la
punta de la rama por defecto. Vale para seguir el proyecto y aquí no:

```
sin referencia   la punta de la rama: lo último, reproducible sólo el día que instalas
con etiqueta     reproducible, y actualizar es un acto y no un efecto
para este paquete  fija la etiqueta, porque el otro extremo tiene que estar en la misma versión mínima
```

**Un rango y una rama son la misma clase: los dos dejan que el código cambie sin que nadie lo
decida.** Medido el 2026-12-11: `"pi-intercom": "^0.19.0"` congeló una copia vieja y el defecto tardó
días en aparecer. Aquí es más agudo: la correlación necesita **las dos** puntas en 0.20.3 o
superior, así que dos máquinas pueden estar cada una en «lo último» y aun así no coincidir — y
ninguna puede ver por qué falla el `ask`.

**Una versión escrita dentro de un documento caduca por diseño, y ésta caducó: decía `v0.20.0`
cuando ya estaba la `v0.20.3`, y copiarla instalaba una build sin la dirección de vuelta, sin el
skill que nombra `@fed:` y sin el `ask` asíncrono.** Las líneas de arriba están fijadas a `0.21.0`;
antes de copiarlas, lee la actual con `npm view gentle-intercom version`. **Fija una etiqueta o una
versión; una rama que se mueve es un paquete cuya versión no dice nada.**

```bash
npm install          # OBLIGATORIO. Sin esto el broker no arranca y el canal falla con
                     # ERR_MODULE_NOT_FOUND, que se lee como «el intercom está caído» y no lo es.
```

Después, apunta tu instalación de Pi al clon con una dependencia `file:` si trabajas desde un
árbol de trabajo:

```json
"gentle-intercom": "file:/ruta/a/gentle-intercom"
```

**Desde hosts MCP** (Claude Code, Codex, OpenCode, Grok Build, AGY): el paquete incluye un
servidor MCP por stdio, `gentle-intercom-mcp`, que habla nuestro protocolo v1 con el broker
sin otras extensiones de intercom. Instalación por host y lo que suele fallar
(`PI_CODING_AGENT_DIR`): [`docs/mcp-install_es-ES.md`](docs/mcp-install_es-ES.md)
([inglés](docs/mcp-install.md)). Sin wake: el modelo del host lee la cola con `intercom_pending`.

Ejemplos listos para copiar de las tres puertas (herramienta `intercom` de Pi, herramientas MCP
`intercom_*`, CLI `gentle-intercom`), una receta de seis pasos para probar el canal de extremo a
extremo y los fallos típicos: [`docs/usage-examples_es-ES.md`](docs/usage-examples_es-ES.md)
([inglés](docs/usage-examples.md)).

**Salas (rooms)**: varios agentes comparten un log persistente y revisable (debate, propuestas y
decisiones) en lugar de mensajes 1↔1. La sala es una sesión virtual `#nombre` del broker con log
append-only en disco, permisos por sala (`read < comment < propose < decide < admin`) y federación
vía gateway (propuestas y decisiones se reenvían a todos los participantes; los mensajes de un hilo de propuesta a sus participantes; aviso inbox para offline); se usa con `intercom({ action: "room", op })`, la herramienta MCP `intercom_room` y
`gentle-intercom room`. Las salas pueden enlazarse entre sí (`op: "link"` con nivel, `kinds` y
`topics`; procedencia y límite de saltos) y el overlay `/gi-rooms` permite leerlas y publicar en
ellas desde la TUI (`n` en la lista une o crea sala; el compositor admite `p:` propuesta, `d:` decisión, `leave` para salir y, para admins, `g: participante nivel`, `x: participante` y `acl` para ver la ACL). Detalle en el README inglés (sección «Rooms») y en `docs/usage-examples_es-ES.md`.

## Qué hay en el README inglés

**Este documento cubre lo que alguien necesita para decidir si instala.** **El
[README.md](./README.md) en inglés es el de referencia y lleva los detalles de uso, que se
mantienen sólo en inglés para no tener dos versiones divergiendo.**

```
Tool Reference              la herramienta y sus acciones
Keyboard Shortcuts          atajos
Config                      claves de configuración y su efecto
Extension channels          canales entre extensiones
Scripting and Remote Machines   uso desde un CLI y desde otra máquina
How It Works                el broker, el transporte y el reparto de mensajes
Design Decisions            por qué está hecho así
gentle-intercom vs pi-messenger   qué lo diferencia
File Structure · Limitations     estructura y límites conocidos
```

**La asimetría está declarada a propósito:** una traducción completa que se queda atrás es peor
que una parcial que dice dónde está el resto.

## Límites conocidos, en una lista

```
un ask federado en vuelo no sobrevive un reinicio del receptor
una versión anterior a 0.20.3 entrega sin correlacionar
la correlación no se ha probado entre dos máquinas con este paquete
el compañero y este paquete se despliegan juntos, no uno detrás del otro
```
