# Nexo

Chat grupal en tiempo real **sin registro**: sin cuentas, sin correo y sin teléfono.
Una persona crea una sala, comparte el código de 6 dígitos y los demás se unen con un apodo.

## Funciones
- Salas con código numérico único de 6 dígitos y enlace de invitación (`/?c=123456`)
- Mensajes en tiempo real, indicador de "escribiendo" y lista de participantes en línea
- Cambio de nombre, abandono del grupo y reconexión automática al recargar
- Historial (hasta 500 mensajes) mientras la sala siga activa; se borra al quedar vacía
- Notificaciones (sonido, título de pestaña y avisos del navegador)
- Diseño oscuro y responsive para móvil y escritorio

## Uso local
```bash
npm install
npm start   # http://localhost:3000
```

## Despliegue en Render
El archivo `render.yaml` define el servicio. En Render: **New → Blueprint** y elige este repo.
Usa una sola instancia: las salas viven en la memoria del servidor.

## Estructura
- `server.js`: servidor HTTP + WebSocket (`ws`)
- `public/`: interfaz (`index.html`, `style.css`, `app.js`)
