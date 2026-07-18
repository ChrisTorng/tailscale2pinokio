# tailscale2pinokio

`tailscale2pinokio` exposes the Pinokio control plane and currently running
Pinokio web apps through Tailscale HTTPS. It keeps Pinokio's interface intact
and redirects browser-only loopback or `*.localhost` app links to their
corresponding Tailscale URLs.

The service discovers active apps from Pinokio, creates Tailscale Serve entries
for them, and removes those entries after the apps stop. It does not modify
Pinokio or individual app repositories.

## Requirements

- Linux with a systemd user session
- Node.js 20 or newer
- Tailscale connected to a tailnet with MagicDNS and HTTPS enabled
- Pinokio listening on its local control port
- Permission for the current user to run `tailscale serve`

This project is independent of Pinokio and Tailscale and is not affiliated with
either project.

## Install

1. Clone or extract this repository.
2. Create the local configuration:

   ```bash
   cp .env.sample .env
   ```

3. Set `TAILSCALE_HOSTNAME` in `.env` to the device's full MagicDNS name. Use
   the hostname only, without `https://` or a path.
4. Install and start the user service:

   ```bash
   chmod +x install.sh uninstall.sh
   ./install.sh
   ```

The installer copies the service to XDG user directories, stores `.env` with
mode `0600`, enables `tailscale2pinokio.service`, and starts it immediately.
No npm dependencies are required.

If Tailscale rejects Serve commands, configure this account as the Tailscale
operator according to the Tailscale documentation, then restart the service.

## URLs

With the defaults in `.env`:

- Pinokio gateway: `https://<TAILSCALE_HOSTNAME>:52000/`
- App URL: Pinokio's shared port plus `APP_HTTPS_PORT_OFFSET`
- Example: shared port `42011` becomes HTTPS port `52011`

The gateway injects an invisible redirector at the beginning of Pinokio HTML
responses. It maps link attributes, iframe sources, Pinokio tab targets, and
`window.open` calls before the browser follows local-only URLs. It does not add
visible controls.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `TAILSCALE_HOSTNAME` | required | Full MagicDNS hostname |
| `PINOKIO_HOST` | `127.0.0.1` | Pinokio control host |
| `PINOKIO_PORT` | `42000` | Pinokio control port |
| `GATEWAY_HOST` | `127.0.0.1` | Local gateway bind address |
| `GATEWAY_PORT` | `53000` | Local gateway port |
| `GATEWAY_PUBLIC_PORT` | `52000` | Tailscale HTTPS gateway port |
| `APP_HTTPS_PORT_OFFSET` | `10000` | Offset added to app shared ports |
| `POLL_MS` | `5000` | Pinokio discovery interval |
| `OFFLINE_THRESHOLD` | `6` | Missed polls before removing an app mapping |
| `TAILSCALE_BIN` | `tailscale` | Tailscale CLI path |
| `STATE_FILE` | XDG state directory | Owned Serve mappings |

Choose a gateway port and offset that do not collide with other Tailscale Serve
entries. The service removes only mappings recorded in its own state file.

After changing the installed configuration, restart the service:

```bash
systemctl --user restart tailscale2pinokio.service
```

The installed configuration is located at
`~/.config/tailscale2pinokio/.env` unless `XDG_CONFIG_HOME` is set.

## Update

When installed from a Git checkout, update to the latest version with:

```bash
./update.sh
```

The script refuses to overwrite an uncommitted checkout, pulls with
`--ff-only`, reruns the installer, and restarts the systemd user service.

## Operation

```bash
systemctl --user status tailscale2pinokio.service
journalctl --user -u tailscale2pinokio.service -f
systemctl --user restart tailscale2pinokio.service
```

To keep the user service running without an interactive login, enable systemd
user lingering if it is not already enabled:

```bash
loginctl enable-linger "$USER"
```

## HTTP API

- `GET /__tailpin/status`: current hostname, sync status, and active app URLs
- `GET /__tailpin/health`: `200` when the latest synchronization succeeded

Curl:

```bash
curl "https://<TAILSCALE_HOSTNAME>:52000/__tailpin/status"
```

JavaScript:

```javascript
const response = await fetch("https://<TAILSCALE_HOSTNAME>:52000/__tailpin/status");
const status = await response.json();
console.log(status.apps);
```

Python:

```python
import json
from urllib.request import urlopen

url = "https://<TAILSCALE_HOSTNAME>:52000/__tailpin/status"
with urlopen(url) as response:
    print(json.load(response)["apps"])
```

## Uninstall

```bash
./uninstall.sh
```

The uninstaller stops the service, removes Serve entries owned by the service,
and removes installed program files. It retains `.env` so accidental uninstall
does not destroy configuration.

## Development

```bash
npm test
node --check server.js
bash -n install.sh update.sh uninstall.sh
```

## License

MIT
