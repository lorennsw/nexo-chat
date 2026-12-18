# Nexo

Chat grupal en tiempo real **sin registro**: sin cuentas, sin correo y sin teléfono.
Una persona crea una sala, comparte el código de 6 dígitos y los demás se unen con un apodo.

## Funciones

**Mensajería** · reacciones con emojis · responder a mensajes · editar y eliminar · fotos, vídeos y archivos (arrastrar, pegar o adjuntar) · notas de voz · "escribiendo…" · menciones `@nombre` con autocompletado · mensajes fijados · buscador · notificaciones (sonido, título, avisos del navegador, solo menciones)

**Grupos** · nombre e imagen del grupo · 6 temas de color sincronizados · lista de participantes · administradores · expulsar · silenciar · bloquear sala · cerrar sala · encuestas · duración configurable (1 h, 6 h, 24 h, 3 días o hasta que se vacíe)

**Experiencia** · avatares temporales (emoji + color) · animaciones · sonidos opcionales · diseño móvil con panel lateral y hojas inferiores · reconexión automática (backoff, `online`, ping/pong) · instalable como PWA

## Uso local
```bash
npm install
npm start   # http://localhost:3000
```

## Despliegue en Render
`render.yaml` define el servicio: **New → Blueprint** y elige este repo. Usa **una sola instancia**: las salas y los archivos viven en la memoria del servidor.

Variables opcionales: `MAX_FILE_MB` (12), `MAX_ROOM_MB` (80), `MAX_TOTAL_MB` (300, ajusta a la RAM del plan).

## Seguridad y privacidad
- Sin cuentas ni base de datos: todo está en memoria y se borra al cerrarse la sala (mensajes, archivos, denuncias).
- No hay claves ni secretos en el proyecto. Las IP solo se usan en memoria para los límites de ritmo y para las expulsiones (como hash con sal por sala); nunca se envían a otros usuarios.
- Acceso a salas: límite de intentos de código por IP, sala bloqueable, expulsión por token + IP, comprobación de `Origin` en el WebSocket.
- Permisos en el servidor: el propietario cierra la sala y degrada administradores; los administradores fijan, moderan miembros, cambian ajustes y ven las denuncias; los miembros solo gestionan lo suyo.
- Antispam: límite por conexión, por usuario (6 mensajes / 8 s, con silencio automático de 60 s), por IP (salas, subidas, conexiones) y denuncias.
- Contenido: todo se pinta con nodos DOM (sin `innerHTML` de usuario), CSP estricta, archivos servidos con tipo MIME seguro y `nosniff`; los no multimedia se descargan como adjunto.
- Las URL de archivos son secretas e imposibles de adivinar (128 bits): quien no está en la sala no las conoce.

## Estructura
- `server.js`: HTTP + WebSocket (`ws`), salas, moderación, subida/descarga de archivos
- `public/`: `index.html`, `style.css`, `app.js`, `sw.js`, `manifest.webmanifest` e iconos
