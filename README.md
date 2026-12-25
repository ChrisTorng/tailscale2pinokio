# tailscale2pinokio

![Project preview](docs/project-preview.webp)

Actual isolated gateway test with simulated Pinokio apps; no real Tailscale settings were changed.

Expose Pinokio and its running web apps on your private tailnet through Tailscale HTTPS. The service discovers running apps, creates owned Serve mappings, rewrites local-only links and removes mappings after apps stop.

## Install

Requires Linux with systemd user session, Node.js 20+, running Pinokio, Tailscale with MagicDNS/HTTPS enabled, and permission to run `tailscale serve`.

```sh
cp .env.sample .env
# Set TAILSCALE_HOSTNAME to your full MagicDNS hostname (without scheme/path).
chmod +x install.sh uninstall.sh
./install.sh
```

Default gateway: `https://<TAILSCALE_HOSTNAME>:52000/`. App HTTPS ports are their Pinokio shared port + 10000. See `.env.sample` for configurable ports, hostname, polling, and owned mapping state. Avoid conflicts with other Serve entries. Installed configuration: `~/.config/tailscale2pinokio/.env` (or XDG config directory).

## Manage

```sh
./update.sh
systemctl --user status tailscale2pinokio.service
journalctl --user -u tailscale2pinokio.service -f
systemctl --user restart tailscale2pinokio.service
./uninstall.sh
```

The installer does not modify Pinokio or its repositories. Uninstall removes only owned Serve mappings and retains configuration. Enable user lingering only if needed for unattended execution.

`GET /__tailpin/status` lists active URLs; `GET /__tailpin/health` checks synchronization. Run `npm test` for development.

[MIT License](LICENSE). Independent of Pinokio and Tailscale.
