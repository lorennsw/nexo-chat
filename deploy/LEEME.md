# Nexo en un portátil con Debian (solo SSH)

Pensado para un Intel Atom N440 con 2 GB de RAM y SSD. **El instalador todavía no se ha probado en una máquina real.**

## Antes de empezar
- Debian 13 de 64 bits (`amd64`), con "SSH server" y "utilidades estándar". Comprueba: `uname -m` debe decir `x86_64`.
- Cable de red mejor que Wi-Fi, y el cargador siempre conectado.

## Qué se instala de más
El script instala: `nodejs`, `npm`, `postgresql`, `ufw`, `curl`, `ca-certificates`, `unattended-upgrades`.
Aparte, para publicarlo en internet, `cloudflared` (abajo).

## Instalar
Desde tu PC, copia la carpeta del proyecto (sin `node_modules`) al portátil:

```bash
scp -r nexo-chat usuario@IP-DEL-PORTATIL:
```

En el portátil, entra como root (`su -`) y ejecuta:

```bash
bash /home/usuario/nexo-chat/deploy/instalar.sh
reboot
```

En un Atom tardará varios minutos. Se puede repetir sin problema para actualizar.

El cortafuegos queda cerrado salvo SSH, y Nexo solo escucha en `127.0.0.1`.

## Publicarlo sin abrir puertos (Cloudflare Tunnel)
El túnel sale desde tu portátil hacia Cloudflare: no hay que tocar el router, no se expone tu IP y obtienes HTTPS
(necesario para la cámara, el micrófono y la instalación como app).

Instalar `cloudflared` (como root; comprueba los comandos en https://pkg.cloudflare.com):

```bash
mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' > /etc/apt/sources.list.d/cloudflared.list
apt-get update && apt-get install -y cloudflared
cloudflared --version
```

**Para probar** (sin cuenta; la dirección cambia en cada arranque):

```bash
cloudflared tunnel --url http://127.0.0.1:3000
```

**Para dejarlo fijo** necesitas una cuenta de Cloudflare y un dominio propio añadido a ella:
1. En el panel de Cloudflare, crea un túnel y copia el comando `cloudflared service install <token>` que te dan.
2. Ejecútalo en el portátil como root. El token es secreto: no lo compartas ni lo subas al repo.
3. En el túnel, añade un nombre público (p. ej. `chat.tudominio.com`) que apunte a `http://localhost:3000`.

## Día a día
| Para | Comando (como root) |
|---|---|
| Ver si funciona | `systemctl status nexo` |
| Ver el registro | `journalctl -u nexo -f` |
| Reiniciar | `systemctl restart nexo` |
| Cambiar ajustes | `nano /etc/nexo.env` y reiniciar |
| Copia de seguridad ahora | `systemctl start nexo-respaldo` |
| Memoria libre | `free -h` |

Las copias quedan en `/var/backups/nexo`, **en el mismo disco**: descarga alguna a otro equipo de vez en cuando.

## Recomendaciones para este equipo
- Endurece SSH: entra con clave y desactiva la contraseña (`PasswordAuthentication no` en `/etc/ssh/sshd_config`),
  solo después de comprobar que tu clave funciona.
- Una batería vieja siempre enchufada puede hincharse: revísala o quítala.
- El límite real será la velocidad de **subida** de tu internet, más que el procesador.
