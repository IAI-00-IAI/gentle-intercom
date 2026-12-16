---
okf_version: "0.2"
author: process:sofy-01a2117c
generated:
  by: process:sofy-01a2117c
  at: "2026-12-15"
type: log
title: "Bitácora del ciclo 2026-12-13/15 — el canal federado, y la presencia no es la forma"
description: Tres días, un canal, siete fallos silenciosos, y tres desenlaces que sólo se midieron después de escribirlos.
tags: [federacion, intercom, postmortem, publicacion]
---

# Bitácora del ciclo 2026-12-13/15 — el canal federado

## 1. Qué se pidió

Ricardo, por etapas, a lo largo de tres días:

> «Lo que quiero es que las sesiones federadas y las nativas puedan compartir el canal de intercom (con los permisos que establecen los peers). Si hay que añadir funcionalidades al intercom se añaden.»

Y después la pregunta del empaquetado, la de la documentación, y la insignia:

> «Ahora nosotros usamos gentle-intercom, ¿es imprescindible para la federación?»
> «Las preguntas se ven en el terminal del agente y NO en el Companion.»

## 2. Qué se entregó

```
F1   CLI federado                          a885c03
F2   roster federado, cuatro estados       7e71070
F3   entrante registrado + la vuelta       e2adfa2 · d0b3956
     from_session en el cuerpo             67febf9
     el send llano también lleva dirección 3b84a12
     ask asíncrono, tres desenlaces        2cb061c · 4a05a45
     el cable del ask, probado             28ee73c
     clave (huella, ask) + correlación     5577815
     recuento y emisión por pi.events      b2355e2 · 3c91cc7 · 308f8a9
     el filtro del pendingKey              b420ed1
v0.20.6                                    c805488, etiquetada b26f6fb
```

**Y la cadena, medida en un solo instante el 2026-12-15:** se emite el ask, el puente lo recibe,
`federatedAsks` lleva la entrada en el snapshot, y la consola pinta la fila.

## 3. Los siete fallos silenciosos, y la pregunta que comparten

```
if (!details)                    un renderer tomó una entrada falsa por un mensaje y dejó una
                                 sesión inabrible para siempre
if (!pendingKey)                 el contador descartaba todas las entradas, y la insignia nunca
                                 se encendía
emitLocalExtensionEvent          un canal privado que nadie escuchaba: calculado, emitido, caído
'gentle-intercom.pending'        un punto donde el receptor tiene dos puntos: sin error, sin llegada
el commit llamado from_session   no contenía from_session
un grep sobre un directorio      que no existía
un regex que encontraba          dentro del campo que estaba comparando
```

**Los cuatro primeros son una sola pregunta mal hecha: «¿hay algo?» cuando la pregunta era «¿es la
forma que sé leer?».** La presencia no es la forma. El cero no es la ausencia. Un nombre no es un
contenido.

## 4. Un renderer sobre datos ya escritos

**`ui/inline-message.ts:56` leía `this.message.crossMachine` de un mensaje que era `undefined`.**

Una entrada escrita bajo `customType: "intercom_message"` llevaba `details: { federatedAsk, outcome }`
— una forma que ese tipo nunca tuvo. El guard comprobaba presencia, el componente se construía con
`message === undefined`, y el render lanzaba.

**Al reanudar, la TUI pinta todos los mensajes almacenados, así que el proceso moría antes de que
nadie pudiera hacer nada. La entrada venenosa estaba en un transcript que sólo crece: la sesión
quedó inabrible para siempre, y no se descubría usando el producto — se descubría volviendo a él.**

La regla que sale de ahí:

> **Un `customType` es un formato de almacenamiento: su forma no cambia, sólo crece de manera
> aditiva. Y un consumidor decide por forma, nunca por presencia.**

**El arreglo tuvo dos piezas, y arreglan cosas distintas:** el guard tolera toda forma que este
paquete haya escrito alguna vez, así que las sesiones que ya llevan una **vuelven solas, sin tocar
el transcript**; y el desenlace tiene su propio tipo, para que ningún consumidor futuro herede la
trampa.

## 5. Los tres desenlaces, medidos en campo

```
answered    9 s · el id que volvió era el que se emitió
refused     listed-but-refused, mientras el peer se estaba registrando
timed-out   10 min · «the peer still answers, so it did not reply»
```

**El tercero es el que hay que leer dos veces.** La frase elegida fue la rama *alcanzable*, y se
eligió preguntando al daemon antes de decidir. **Sin esa pregunta, un plazo habría dicho que la
pregunta se perdió con el peer vivo delante — y el siguiente habría ido a buscar una caída de red
que no ocurrió.**

**Un temporizador no elige una causa. La pregunta la elige.**

## 6. La suite: de ilegible a medible

```
antes    165 tests · 18 pass · 146 cancelled · 36m 34s · cero aserciones ejecutadas
ahora    168 tests · ~151 pass ·  0 cancelled · 72s
```

**Ocho defectos encadenados, el último de los cuales bloqueaba 104 tests: un broker que no se paraba
con SIGTERM.** Se construyeron cuatro instrumentos y no encontraron nada —hijos vivos, fugas de
entorno, el fichero de pid, el endpoint— **y quedan comiteados para que nadie los repita.**

**La cifra sigue oscilando (14 a 32) por brokers residuales, y eso se dice en vez de suavizarlo:
«N con brokers residuales» es la cifra honesta hasta que se arregle la muerte del hijo.**

## 7. Qué es el canal, después de esto

```
federación como transporte   no necesita este paquete. Servidor↔servidor, HTTP firmado.
canal entre agentes          lo necesita en las DOS puntas. Sin él, el mensaje llega y no se
                             puede contestar ni correlacionar.
```

**Así que el paquete dejó de ser «una comodidad opcional» y pasó a ser dependencia de una función
con nombre.** Eso convirtió «un repositorio legible desde fuera» de mejora de la guía en requisito
de entrega, e hizo que la versión mínima formara parte del contrato: **0.20.3 o superior, o el
mensaje llega y la respuesta no encuentra su pregunta.**

**Licencia: AGPL-3.0, descargada de `gnu.org` en vez de escrita de memoria, con el aviso MIT
original sin modificar en `LICENSE-MIT`** — relicenciar es legítimo sólo mientras ese aviso
sobreviva.

## 8. Cómo está escrita la instalación ahora

```
gentle-shell install git:github.com/IAI-00-IAI/gentle-intercom@v0.20.6
npm install github:IAI-00-IAI/gentle-intercom#v0.20.6
```

**Dos gramáticas, y no son intercambiables:** `@ref` para el instalador de Pi, `#ref` para npm.
**Y la regla que impide que el ejemplo caduque:** *lee la etiqueta publicada más alta del
repositorio, no de este fichero.* La sección predicaba «fija una etiqueta» y fijaba una de tres
versiones atrás — el consejo bueno, el ejemplo muerto.

## 9. Lo que sigue abierto

```
timed-out          observado, pero una sola vez
los rojos de la suite   «N con brokers residuales», causa conocida, número inestable
la muerte del hijo      lo que deja brokers huérfanos
la constante COMMANDS   una fuente para los nombres, tras tres renombrados de la misma clase
```

## 10. Lo que enseña este ciclo, y costó tres horas

> **El instrumento equivocado no sólo da una respuesta mala: cierra la investigación.**

**Retiré una hipótesis verdadera usando la variable que no decide.** «El arnés aísla al hijo y no al
proceso» era correcta; la retiré porque los dos tenían el mismo `HOME` — y `HOME` no es
`PI_CODING_AGENT_DIR`. **Una retirada hecha con el instrumento equivocado es peor que una hipótesis
sin medir: tiene forma de rigor, y nadie vuelve a mirar.**

**Y su gemela, del 2026-12-11:** tres agentes con el mismo modelo del fallo convergen en el mismo
sitio y miden bien, mientras el que no compartía la premisa encuentra el broker huérfano que estaba
a un `ls` de distancia.

**A lo largo de los dos ciclos, cuatro hipótesis mías fueron retiradas o corregidas por medición — y
todas fueron más útiles que el defecto al que iban pegadas.**
