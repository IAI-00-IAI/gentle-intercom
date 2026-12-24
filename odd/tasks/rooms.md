# Salas (`rooms`) — implementación de `rooms-v1`

Implementación del diseño aprobado en `odd/plans/salas-diseno.md` (es) / `rooms-design.md` (en),
rama `feat/rooms` sobre `gentle-intercom` (`a430d74`). Planificación cerrada; ahora se implementa
F1 (local) + F2 (federada) en el mismo tirón; F3 (overlay y enlaces sala-sala) queda como
siguiente corte.

## Specs

- S1 — Salas multiagente persistentes y consultables. Ricardo (2026-12-23): «Lo que interesa para
  nosotros es poder disponer de "salas" para poder intercomunicar entre agentes de forma multiple
  (no solo 1<->1) y en las que la comunicacion perdure y se pueda consultar, revisar,... Yo lo
  imagino (de forma sencilla) como una sesión compartida por todos los agentes participantes (la
  sesión sería restringida solo a las comunicaciones de intercom, y en su caso a decisiones
  adoptadas entre los agentes)»
- S2 — Capacidad nativa del broker y API dedicada. Ricardo: «Nativa en el Broker»; «Acción room
  dedicada»; «Solo diseño por ahora» (ahora implementación autorizada). La sala es una sesión
  virtual `#nombre` del roster; acción `room` con `op` en la herramienta `intercom`,
  `intercom_room` en MCP y `gentle-intercom room` en CLI; capacidad aditiva v1 `rooms-v1` con la
  misma puerta por capacidad que `ask-defer-v1`.
- S3 — Entradas flexibles. Ricardo: «Creo que deberia ser mas flexible, antes de tomar una
  decision consolidada se suelen producen una serie de conversaciones de debate y argumentacion,
  estas tmb deberian formar parte y sirven coo consulta y fundamentacion sobre la decision
  adoptada.» → `message` (debate/argumentos, `replyTo`), `proposal` (candidata, `topic`),
  `decision` (adoptada, `topic`, `replyTo`, `basis`, `supersedes`); inmutables, sin votación.
- S4 — Permisos jerárquicos. Ricardo: «OK a los permisos propuestos.»; «el nivel de permisos
  "write" los desglosaría (para poder establecer jerarquías, p.ej. que haya participes con más
  autoridad para decidir, otros que solo puedan proponer,...)»; «al igual que realizamos con las
  sesiones federadas deberiamos poder asignar permisos (de lectura y/o escritura) a los
  partícipes.» → ACL por sala con niveles ordenados `read < comment < propose < decide < admin`,
  cerrado por defecto, creador `admin`, `admin` gestiona ACL; asignable a sesión local,
  federada, operador u otra sala.
- S5 — Operadores nombrados como participantes. Ricardo: «OK a que participantes pueda incluir
  operadores nombrados (huanos).»; «Si, el cliente operador debe quedar documentado, y debería
  tener la posibilidad de poder ser nombrado, puede darse el caso (como en sesiones federadas) en
  que los operadores puedan ser diferentes.» → `human` por defecto; el operador entra en salas
  como un participante más (`gentle-intercom room …`).
- S6 — Federación en el mismo tirón y ambos escenarios. Ricardo: «La F2 debería ir tmb en el
  mismo tirón, pero esta funcionalidad debe considerar ambos escenarios, que solo haya sesiones
  locales y/o que tmb haya federadas.» → sala local (broker local dueño) y sala federada
  (broker anfitrión + gateway; sobre federado; réplica; dedupe; ACL por identidad federada).
- S7 — Sin gateway vivo. Ricardo: «Sin gateway vivo, en esa situación habría que valorar si
  corresponde a una sala nueva o a una continuación en una sala "debería estar viva", en este
  último caso lo suyo es que se encole en local, se avise de la situación y, en su caso, se
  pregunte sobre como proceder en ese momento particular.»; «mecánica de la pregunta, yo creo que
  ambas, resultado de la herramienta para el agente que accede y notificación al operador de la
  situación (para que sea consciente de la situación y pueda poner medios para solucionarlo o
  indicar la manera de proceder).» → sala nueva: error `room_host_offline` sin encolar;
  continuación: cola local persistente, `queued: true`, aviso en resultado + notificación al
  operador, sin reintentos silenciosos.
- S8 — Overlay y salas como interlocutoras (F3, siguiente corte). Ricardo: «Sobre "overlay" de
  salas, si deberíamos poder tenerlo, e incluso que varias salas se pudieran comunicar como tal
  (entiendo que sería simplemente nuevos interlocutores pero con el rol de "sala", y quizás con
  una capa de permisos/filtro).»; «Overlay, OK a propuesta cuando el plan esté definido.»;
  «Si, la posibilidad de relevar a otros gateways es interesante, ya lo veremos más adelante,
  por ahora solo opción a tener en objetivos futuros.» → fuera de esta entrega: overlay, enlaces
  sala-sala y failover de gateway.

## Tasks

- T1 | S1-S4 | LABY | núcleo `rooms-v1`: tipos, protocolo, broker (log JSONL, seq, ACL, fan-out), cliente, tests | `20b7587`
- T2 | S2,S4,S5 | LABY | herramienta `intercom` acción `room` (entrega de entradas + wake), `intercom_room` MCP, CLI `room` (operador), tests | `20b7587` (merge SOFY `c82a114`) |
- T3 | S6,S7 | LABY | salas federadas: gateway/host, sobre federado, réplica/dedupe, cola local y aviso/pregunta sin gateway | `b75b8eb`
- T4 | S1,S2 | LABY | docs (README, usage-examples, protocolo) y sincronizar diseño | `6feaa72` (docs) + `3882593` (fix kinds) + `b75b8eb`/`20b7587`

## Log

- L1 (Ricardo, 2026-12-23): «:ACK: Lo que interesa para nosotros es poder disponer de "salas" para poder intercomunicar entre agentes de forma multiple (no solo 1<->1) y en las que la comunicacion perdure y se pueda consultar, revisar,... Yo lo imagino (de forma sencilla) como una sesión compartida por todos los agentes participantes (la sesión sería restringida solo a las comunicaciones de intercom, y en su caso a decisiones adoptadas entre los agentes)»
- L2 (Ricardo, 2026-12-23, respuestas al diseño): «Nativa en el Broker (pero recuerda que estamos en fase planificacion, todavia no implementamos nada)»; «Acción room dedicada»; «Solo diseño por ahora»; «Creo que deberia ser mas flexible, antes de tomar una decision consolidada se suelen producen una serie de conversaciones de debate y argumentacion, estas tmb deberian formar parte y sirven coo consulta y fundamentacion sobre la decision adoptada.»
- L3 (Ricardo, 2026-12-23): «:ACK: Creo que a gentle-intercom ya añadimos la posibilidad que un usuario "humano" pudiera comunicarse mediante intercom con identificador propio (por favor, verificalo y/o preguntale a SOFY).»; «: La F2 debería ir tmb en el mismo tirón, pero esta funcionalidad debe considerar ambos escenarios, que solo haya sesiones locales y/o que tmb haya federadas.»; «: Sobre "overlay" de salas, si deberíamos poder tenerlo, e incluso que varias salas se pudieran comunicar como tal (entiendo que sería simplemente nuevos interlocutores pero con el rol de "sala", y quizás con una capa de permisos/filtro).»; «: Si, al igual que realizamos con las sesiones federadas deberiamos poder asignar permisos (de lectura y/o escritura) a los partícipes.»
- L4 (Ricardo, 2026-12-23): «:ACK: :1.: Si, el cliente operador debe quedar documentado, y debería tener la posibilidad de poder ser nombrado, puede darse el caso (como en sesiones federadas) en que los operadores puedan ser diferentes. (si no está implementado debería ser SOFY la que se hiciera cargo de implementarlo.)»; «:2.: OK, pero el nivel de permisos "write" los desglasaría (para poder establecer jerarquías, p.ej. que haya participes con más autoridad para decidir, otros que solo puedan proponer,...).»; «:Pendiente de detalle, lo mmiramos más adelante, por ahora solo aviso de situación. La separación decide/write ya lo he comentado en 2. sobre el desglose de permisos. El render de overlay ¿? ¿lo posponemos para más adelante, cuando esté más claro el plan?»
- L5 (Ricardo, 2026-12-23): «:ACK: : OK a los permisos propuestos. :OK a que participantes pueda incluir operadores nombrados (huanos). : Overlay, OK a propuesta cuando el plan esté definido. : Sin gateway vivo, en esa situación habría que valorar si corresponde a una sala nueva o a una continuación en una sala "debería estar viva", en este último caso lo suyo es que se encole en local, se avise de la situación y, en su caso, se pregunte sobre como proceder en ese momento particular.»
- L6 (Ricardo, 2026-12-23): «:ACK: :mecánica de la pregunta, yo creo que ambas, resultado de la herramienta para el agente que accede y notificación al operador de la situación (para que sea consciente de la situación y pueda poner medios para solucionarlo o indicar la manera de proceder). : Si, la posibilidad de relevar a otros gateways es interesante, ya lo veremos más adelante, por ahora solo opción a tener en objetivos futuros.»
- L7 (Ricardo, 2026-12-23): «:ACK: Si, creo que ya está definido lo esencial, ya podemos pasar a implementación, coordinate con SOFY si os váis a repartir el trabajo (y en todo caso para que esté informada)»
- L8 (2026-12-23, LABY): implementación iniciada tras el OK de Ricardo. SOFY tenía listo el operador nombrable (`feat/operator-identity` @ `c82a114`, `--name` / `GENTLE_INTERCOM_OPERATOR_NAME`); mergeado en `feat/rooms`. Implementado T1+T2 (`20b7587`) y T3 (`b75b8eb`); quedan docs (T4), suite completa y revisión nativa.
- L9 (2026-12-23, LABY): suite completa 473 tests, 461 pass, 11 fail: los 10 fallos previos de la rama (herdr 1, human-priority 5, intercom.integration 4) + el test TCP que fijaba la lista exacta de `registered.features` (corregido para incluir `rooms-v1`; tras el arreglo 462 pass). Prueba de humo del CLI de salas contra broker real: join/post/propose/read con la sesión operadora `human` OK.
- L10 (2026-12-23, LABY): verificación independiente (`gentle-ai-verify`) PASS en S1-S3, S5, S6, S8 y FAIL en S4/S7: ACL saltada por replay de `entryId` antes de autorizar (fuga del texto), `grant` podía degradar al último admin, espejo remoto no registraba el post propio (continuación confundida con sala nueva), aviso al operador siempre a `human`, y `supersedes` ausente en tool/CLI. Corregido en `4b77965` (ACL antes del replay + `E_ROOM_DUPLICATE` si el id es de otro; `E_ROOM_LAST_ADMIN` también en `grant`; espejo al hacer join/post federado; aviso a `GENTLE_INTERCOM_OPERATOR_NAME` o `human`; `--supersedes` en tool y CLI) con tests de regresión en `src/rooms.test.ts`.
- L11 (2026-12-23, LABY): revisión nativa (lineage `review-265f4c373d724a95`, base `c82a114`, candidato congelado `4923c82`). 4 revisores + refuter: 16 hallazgos corroborados y 1 (`R3-006`) con causa desconocida → estado **`escalated`** (acción informativa de mantenedor; sin ruta de corrección; recuperación ofrecida a lineage sucesor `review-bffe1c812d0e9d64` con disposición `escalated`, requiere autorización explícita de Ricardo). El candidato revisado es anterior a `4b77965`, donde ya se corrigieron los defectos confirmados por el verificador.
- L12 (2026-12-23, LABY): F3 implementada: enlaces sala-sala en el broker (`room_links` + `room_links_result`, persistidos en `<room>.links.json`; reenvío por nivel/filtro, mismo `id`, `origin{room,id,chain}`, límite de 4 saltos y sin volver a salas del `chain`) expuestos en tool/MCP/CLI (`link`/`unlink`/`links`), y overlay TUI `/gi-rooms` (`src/ui/rooms-overlay.ts`, entrada `p:`/`d:` con topic opcional). Tests: `rooms.test.ts` (7), `rooms-overlay.test.ts` (parser), `rooms-federation.test.ts`, `mcp`/`cli` (88 pass en el conjunto focalizado).
- L13 (2026-12-23, LABY): verificador independiente de F3: PASS sin bloqueantes (88 tests focalizados + sonda propia 7/7: loops A<->B, niveles, filtros kinds/topics, validación/ACL, idempotencia, cadena A->B->C, enlaces y reenvío tras reinicio, parser). Avisos corregidos: tope de saltos ajustado a 4 aristas reales (A->B->C->D->E alcanza E, no F) con test de regresión; `origin` renderizado como `via #sala` en lecturas de tool/MCP/CLI; `room_links` añadido a la lista de tramas del protocolo; descripciones y mensajes de ops desconocidas actualizados; parser `p: | texto` acepta sin tema.
- L14 (2026-12-23, LABY): intento de revisión nativa del candidato completo (`c82a114..HEAD`, 3400 líneas): `review.start` parado en precompilación con `lens_context_budget_exceeded` — el proveedor exige revisar candidatos más pequeños; no se creó autoridad. Slice F3 (`4b77965..HEAD`, 824 líneas) en lineage `review-f655b0d9e21ed1a5`: `review.start` devolvió `consent-declined-this-candidate` (`lineage_created: false`) desde la UI del host; hace falta que Ricardo acepte el diálogo de consentimiento para revisarlo. Suite tras F3: 476 tests, 465 pass, 10 fallos previos de la rama.
- L15 (2026-12-23, LABY): pregunta de Ricardo sobre permisos en la TUI: el overlay `/gi-rooms` solo listaba/leía/publicaba; añadido manejo de ACL en el compositor (admin): `g: participante nivel` (grant), `x: participante` (revoke) y `acl` (mostrar/ocultar panel ACL con `room_acl list`), con parser `parseRoomAdminCommand` y tests de overlay; documentado en README (en/es), usage-examples (en/es) y mención en el panel. Corregida además la lista de ops de `room` en Tool Reference del README (faltaban link/unlink/links).
- L16 (2026-12-23, LABY): contrato de la CLI `room` para el daemon de companion/UI (preguntas de ORQ): añadido `code` estable a los errores JSON de `room` (E_ROOM_* del broker, E_USAGE/E_CONNECTION/E_INVALID de la CLI), exit codes documentados (0/1/2), `room outbox`/`room flush` en la CLI, `entry`/`entryId` en el JSON de ack, y doc bilingüe `docs/rooms-cli-contract.md` + `_es-ES.md` (invocación/entorno/identidad de operador y colisión de nombres, cargas JSON por op, federación solo en la extensión, paginación con `since`/`limit`/`nextSeq`, sin push a no-miembros).
- L17 (2026-12-23, LABY): feedback de campo de Ricardo vía ORQ: `/gi-rooms` no permitía unirse/crear salas. Añadido al overlay: tecla `n` en la lista abre el prompt «join/create room: …» (room_join; el primer join crea la sala con creador admin; Esc cancela), y en el compositor `leave` sale de la sala (room_leave, vuelve a la lista); `j`/`k` dejan de usarse para scroll (solo flechas). CLI: `--name <operator>` documentado en el usage para todas las ops `room` (ya lo aceptaba el parser; test de `parseCliArgs` añadido). Docs actualizadas (README en/es, usage-examples en/es, contrato CLI en/es).
- L18 (2026-12-23, LABY): atribución `via` (petición de Ricardo «firmado con el nombre y/o dispositivo», coordinada con CODY): campo aditivo opcional `RoomEntry.via?: { device?: string; label?: string }` (validación 1–120 chars, sin controles, al menos un campo, `E_ROOM_INVALID`); feature `room-via-v1` anunciada por el broker; el broker lo guarda en la entrada y lo devuelve en `room_ack`/`room_read`, y se pinta como `via label/device` en tool/MCP/CLI/overlay; el broker antiguo ignora el campo. CLI: `--via-device`/`--via-label` sólo en post/propose/decide; tool y MCP: `viaDevice`/`viaLabel`. Tests: rooms (almacenado, ausente sin via, inválidos, límite 120), cli (flags y rechazo en read/join), overlay (render `via`). Docs: protocolo (en/es), contrato CLI (en/es), usage examples, README.
- L19 (2026-12-23, LABY): fan-out confirmado por Ricardo e implementado: P(room) = ACL≥read ∪ autores∩ACL para propuestas y decisiones; Q(P) (hilo por replyTo + decisiones que citan la propuesta por replyTo/basis + respuestas a esas decisiones + topic a la última propuesta anterior) para mensajes en propuesta; mensajes sueltos solo unidos; autor propio excluido. Canal: `room_entry` a conectados con `rooms-v1`; `message` de aviso a conectados sin `rooms-v1` (CLI/MCP ahora `new IntercomClient({ roomEntries: false })` para no anunciar rooms-v1); aviso persistido en `room-notices/<scope>.jsonl` (TTL 24h) para offline, entregado al registrarse (id `room-notice:<room>:<entryId>`, prefijo `[room #<room> seq N] …`, campo aditivo `Message.roomNotice`). Tests nuevos en `rooms.test.ts` (hilos, topic, decisiones, respuestas a decisión, no-miembros, aviso offline y a cliente sin rooms-v1). Docs: protocolo (en/es), contrato CLI §6 (en/es), README, usage examples.
- L20 (2026-12-24, LABY): resolución de ACL aprobada por Ricardo: helper `src/rooms-acl.ts` (`resolveRoomAcl`, `roomAclAnnotation`, `roomAclGrantWarning`) usado en tool/CLI/MCP/overlay; JSON aditivo por entrada `resolved: { status: connected|offline|federated|link|unknown, name?, sessionId? }` y `warning?` en `grant` de desconocido (guardado igual); texto con anotación; sin roster → unknown sin fallar; wire `room_acl_result` sin cambios. Tests `rooms-acl.test.ts` + CLI JSON; docs contrato CLI §7, protocolo (nota), usage en/es.
