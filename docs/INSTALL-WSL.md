# Installing CarapaBoard on Windows 11 via WSL2

Windows is supported through WSL2 (tested on Windows 11 with an Ubuntu
distro). The quick installer detects WSL automatically and prints
`platform : wsl`. This guide prepares a fresh WSL2 distro for
`.agent/skills/setup/scripts/quick-install.sh`; it follows the official
[Docker Engine install docs](https://docs.docker.com/engine/install/ubuntu/)
and [Run Docker on WSL2 without Docker Desktop](https://dev.to/felipecrs/simply-run-docker-on-wsl2-3o8).

The one WSL-specific pitfall is **gVisor and mirrored networking**: see
[2. Networking mode](#2-networking-mode-in-wslconfig) — use NAT mode.

## 1. WSL2 prerequisites

From Windows PowerShell or Command Prompt:

```powershell
wsl --update
wsl -l -v                      # the distro must show VERSION 2
wsl --set-version <distro> 2   # only if it shows 1
```

Then open the distro (`wsl`) and work inside it for the rest of this guide.

## 2. Networking mode in .wslconfig

WSL2's default is `networkingMode=nat`, which is what gVisor needs. If your
`%UserProfile%\.wslconfig` (on Windows) sets `networkingMode=mirrored` under
`[wsl2]`, change it to `nat` (or remove the line):

```ini
[wsl2]
networkingMode=nat
```

Then, in PowerShell: `wsl --shutdown`, and reopen the distro.

Why: in mirrored mode WSL's init holds a seccomp filter that every process
inherits (`grep Seccomp_filters /proc/1/status` prints a value > 0), and that
filter breaks gVisor's default `systrap` platform — every `runsc` container
fails with a misleading `out of memory` error
([upstream report](https://github.com/agent-substrate/substrate/issues/4163)).
In NAT mode the count is 0 and `runsc` works.

Trade-offs of NAT mode:

- Windows → WSL `localhost` forwarding keeps working, so the Board stays
  reachable from a Windows browser at `http://localhost:<port>`.
- WSL can no longer reach Windows services on `127.0.0.1`; use the Windows
  host IP instead: `ip route show default | awk '{print $3}'`.
- Other LAN devices (for example a phone running the Android app) can reach
  the Board only via `netsh interface portproxy` plus a firewall rule.

`.wslconfig` is a Windows-side, machine-wide file — the installer never edits
it; change it yourself as above.

## 3. Install Docker Engine and Compose inside the distro

Install Docker Engine from Docker's apt repository (inside the WSL distro),
not `docker.io` from Ubuntu's repository:

```bash
# Remove old packages, if any
sudo apt-get remove -y docker.io docker-compose containerd runc

# Add Docker's official apt repository
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
  https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

If `docker` is missing entirely, you can skip this and let the quick installer
do it for you: it installs Engine via `get.docker.com` when it detects no
`docker` binary.

Do **not** rely on Docker Desktop for Windows: its daemon runs inside Docker
Desktop's own VM, so `install-gvisor.sh` run inside your distro does not
register the `runsc` runtime there, and the required gVisor runtime is not
tested with Docker Desktop. Run Engine inside the distro, as above.

## 4. Post-install: docker group

```bash
sudo groupadd docker            # may already exist
sudo usermod -aG docker "$USER"
```

Then open a **new shell** (or run `newgrp docker`) so the group membership
applies. Verify with `docker info` — it must not fail with "permission
denied".

## 5. Autostart dockerd (systemd)

Docker needs its daemon running. Enable systemd in the distro so services
start automatically. Open `/etc/wsl.conf` as root; the file may not exist yet
on a fresh distro, and the editor creates it:

```bash
sudo nano /etc/wsl.conf
```

Make sure the file contains these two lines. Keep any settings it already has
(`[user]`, `[automount]`, `[network]`, other `[boot]` keys). If a `[boot]`
section exists, add `systemd=true` under it instead of a second `[boot]`:

```ini
[boot]
systemd=true
```

Check the result with `cat /etc/wsl.conf`.

Then in PowerShell `wsl --shutdown` and reopen the distro; dockerd starts
automatically. Without systemd, start it manually each session:
`sudo service docker start`.

## 6. Host tools the installer requires

```bash
sudo apt-get install -y curl git python3 openssl jq bzip2
```

The installer also requires `awk`, `grep`, `sed` and `tar` (all present on a
stock Ubuntu image); it checks for each of them and stops with the missing
name if one is absent.

## 7. Registry login: dhi.io

The carapa-box and carapa-bot images build on Docker Hardened Images
(`dhi.io`), so a registry login is required — free with any Docker Hub
account; builds need it:

```bash
docker login dhi.io
```

Optional: keep the credential in Windows Credential Manager instead of
`config.json`. Download `docker-credential-wincred.exe` from the
[docker-credential-helpers releases](https://github.com/docker/docker-credential-helpers/releases)
into `/usr/local/bin`, and add to `~/.docker/config.json`:

```json
{ "credsStore": "wincred.exe" }
```

Set the credsStore **before** running `docker login dhi.io` — or repeat the
login afterwards. `docker login` stores the credential through whatever
credsStore is configured at that moment, and switching the store does not
migrate an existing `config.json` entry: if you log in first and enable
`wincred.exe` afterwards, Docker looks for dhi.io in the (still empty) helper
and registry authentication fails. With the helper configured first (or the
login repeated), the credential lands in Windows Credential Manager.

The installer's check still passes with a credsStore: `grep '"dhi.io"'
~/.docker/config.json` finds no entry, so the installer verifies the login
against the registry with a read-only `docker manifest inspect`, which sends
the helper-stored credentials.

## 8. Final checks, then run the installer

```bash
docker version                 # client + server
docker compose version
docker info --format '{{json .Runtimes}}'   # after install-gvisor.sh, must list "runsc"
grep Seccomp_filters /proc/1/status         # must print 0 (NAT mode)
docker run --rm --runtime=runsc hello-world # must succeed (after runsc is installed)
```

Then run the quick installer from the distro:

```bash
curl -fsSL https://raw.githubusercontent.com/carapa-ai/carapa-board/main/bin/quick-install.sh | bash
```

The installer warns during "Check prerequisites" if it sees a seccomp filter,
and its gVisor step smoke-tests `docker run --rm --runtime=runsc hello-world`
whenever `runsc` is registered, stopping with the output tail if it fails.

## 9. Troubleshooting

- **`docker run --rm --runtime=runsc hello-world` fails with `creating process: out of memory`**
  → misleading: on WSL with `networkingMode=mirrored`, init's seccomp filter
  breaks gVisor. Switch to `networkingMode=nat` (section 2), `wsl --shutdown`,
  reopen the distro, and check `grep Seccomp_filters /proc/1/status` prints 0.
- **"Cannot connect to the Docker daemon"** → dockerd is not running: enable
  systemd (section 5) or run `sudo service docker start`, then
  `newgrp docker` / open a new shell.
- **"unknown or invalid runtime name: runsc"** → gVisor is not registered.
  Run `sudo bash ~/.carapa/deploy/security/install-gvisor.sh` (re-run the
  installer first if that file is missing), then re-run the installer.
- **"pull access denied" from `dhi.io`** → not logged in: `docker login dhi.io`.
  If this appears right after enabling the `wincred.exe` credsStore, the
  earlier login was stored in `config.json` and not migrated: re-run
  `docker login dhi.io` so the credential lands in the helper (section 7).
