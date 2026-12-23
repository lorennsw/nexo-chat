# Juntillo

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

## Salas permanentes (Neon / PostgreSQL)
Con una base de datos conectada aparece la opción **Sala permanente**: la sala, sus mensajes, encuestas, fijados, ajustes, miembros y archivos pequeños se guardan en PostgreSQL y sobreviven a reinicios y despliegues. Sin `DATABASE_URL`, Nexo sigue funcionando con salas temporales.

1. Crea un proyecto en [neon.com](https://neon.com) y copia la cadena de conexión (**Connect → Pooled connection**).
2. En Render: servicio `nexo-chat` → **Environment** → añade `DATABASE_URL` con esa cadena.
3. Redespliega. Las tablas (`nexo_rooms`, `nexo_messages`, `nexo_files`) se crean solas.

- **Contraseña:** cualquier sala puede tenerla (se guarda como hash scrypt con sal); en las permanentes es obligatoria.
- **Clave de recuperación:** se muestra una vez al crear una sala permanente y devuelve la propiedad si pierdes el navegador.
- **Identidad:** el servidor guarda solo el hash del token de cada miembro. El navegador recuerda tus salas permanentes ("Tus salas permanentes" en el inicio).
- **Archivos:** sin R2 van a la base de datos con tope bajo (5 MB por archivo, 40 MB por sala; `PERSIST_FILE_MB`, `PERSIST_ROOM_MB`). Con Cloudflare R2 (ver abajo) suben a 25 MB por archivo y 1 GB por sala. El propietario puede borrar la sala y todo su contenido (también los objetos de R2).

### Almacenamiento de archivos en Supabase Storage (opcional, sin tarjeta)
Alternativa gratuita a R2 (1 GB, hasta 50 MB por archivo). En Render → **Environment** añade `SUPABASE_URL` (`https://<proyecto>.supabase.co`) y `SUPABASE_SECRET_KEY` (clave `sb_secret_...`, solo en el servidor). Opcional: `SUPABASE_BUCKET` (por defecto `nexo-files`, privado, se crea solo). Si hay R2 y Supabase a la vez, gana R2. `/api/config` mostrará `"files":"supabase"`.

### Almacenamiento de archivos en Cloudflare R2 (opcional)
Con R2 configurado, los archivos de las salas permanentes se guardan en un bucket de R2 y Postgres solo guarda los metadatos. Si R2 no responde al arrancar, Nexo vuelve solo a guardarlos en Postgres.

1. Cloudflare → **R2 Object Storage** → activa R2 y copia tu **Account ID**.
2. **R2 → Manage API tokens → Create API token** con permiso *Object Read & Write* (o *Admin Read & Write* para que Nexo cree el bucket `nexo-files` por sí mismo).
3. En Render → **Environment**, añade: `R2_ACCOUNT_ID` y `R2_API_TOKEN` (el valor del token). Opcional: `R2_BUCKET` (por defecto `nexo-files`). Alternativa: `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` del token S3.
4. Redespliega. `/api/config` mostrará `"files":"r2"`.

## Seguridad y privacidad
- Sin cuentas. Las salas temporales viven solo en memoria y se borran al cerrarse; las permanentes (opcionales) se guardan en tu base de datos hasta que el propietario las borre. Las denuncias nunca se guardan.
- No hay claves ni secretos en el proyecto. Las IP solo se usan en memoria para los límites de ritmo y para las expulsiones (como hash con sal por sala); nunca se envían a otros usuarios.
- Acceso a salas: límite de intentos de código por IP, sala bloqueable, expulsión por token + IP, comprobación de `Origin` en el WebSocket.
- Permisos en el servidor: el propietario cierra la sala y degrada administradores; los administradores fijan, moderan miembros, cambian ajustes y ven las denuncias; los miembros solo gestionan lo suyo.
- Antispam: límite por conexión, por usuario (6 mensajes / 8 s, con silencio automático de 60 s), por IP (salas, subidas, conexiones) y denuncias.
- Contenido: todo se pinta con nodos DOM (sin `innerHTML` de usuario), CSP estricta, archivos servidos con tipo MIME seguro y `nosniff`; los no multimedia se descargan como adjunto.
- Las URL de archivos son secretas e imposibles de adivinar (128 bits): quien no está en la sala no las conoce.

## Servidor propio (Debian)
En `deploy/` hay un instalador y una guía para alojarlo en una máquina modesta: [deploy/LEEME.md](deploy/LEEME.md).
Con `FILES_DIR` los archivos de las salas permanentes se guardan en disco.

## Pruebas
```bash
npm test
```
Arrancan el servidor con una base de datos simulada en memoria; no necesitan PostgreSQL.

Si despliegas fuera de Render detrás de un proxy (nginx, Cloudflare…), define `TRUST_PROXY=1` para que los límites usen la IP real de cada visitante.

## Estructura
- `server.js`: HTTP + WebSocket (`ws`), salas, moderación, subida/descarga de archivos
- `public/`: `index.html`, `style.css`, `app.js`, `sw.js`, `manifest.webmanifest` e iconos
