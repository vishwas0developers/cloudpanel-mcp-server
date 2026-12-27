# CloudPanel MCP server (hardened fork)

## Origin

- Source: https://github.com/heyjishh/cloudpanel-mcp (branch `master`), MIT, license file unchanged.
- Pinned commit: `7e9608137809c49fe76a61f83b0eefe5a1a922e7`. Our work is on the branch `workspace-custom`. `origin` is our fork; pushing to `upstream` is disabled.
- The upstream package is unsafe: its npm `install` script edits AI tool config files in the home directory. Never install the upstream npm, pip or Docker package.

## Install and test

    npm ci --ignore-scripts
    npm test
    npm audit

Node 20.6 or newer. `npm test` builds first and uses a fake ssh; it opens no connection.

## Launch

    node --env-file=<server-mcp>\cloudpanel-mcp-server\.env <server-mcp>\cloudpanel-mcp-server\build\index.js

Copy `.env.example` to `.env` (ignored by Git) and fill it in.

| Variable | Meaning | Default |
|---|---|---|
| `CP_HOST` | Host name or IPv4 address (required, no IPv6) | none |
| `CP_SSH_PORT` | SSH port | 22 |
| `CP_USER` | SSH user | `deploy` |
| `CP_SSH_KEY` | Path to the private key file | ssh's default key files |
| `CP_MODE` | `write` switches changes on; anything else is read-only | read-only |
| `CP_ALLOW_DELETE` | `true` switches delete tools on (needs `CP_MODE=write`) | off |
| `CP_AUDIT_LOG` | Audit log file; relative paths start at this folder; the folder must exist | `audit.log` |

The host key must already be in the user's `known_hosts` (connect once by hand and compare the fingerprint). The key must work without a prompt (no passphrase, or loaded in ssh-agent: with `IdentitiesOnly=yes`, set `CP_SSH_KEY` to that key). The ssh config file is not read.

## Server side (not set up or checked by this project)

User `deploy` with key login and passwordless sudo, limited to what the tools run:

- as root: `clpctl`, `ufw status verbose`, `ls -1 /etc/nginx/sites-enabled`
- as each site user: `clpctl` (database export and import, Varnish purge), `tail` (logs)

List the site users explicitly in sudoers; do not use an `ALL` run-as rule. Root access to `clpctl` is full control of CloudPanel: the read-only mode is enforced by this program, not by the server.

## Tools

Read (always available): `cloudpanel_list_users`, `cloudpanel_list_vhost_templates`, `cloudpanel_list_sites`, `cloudpanel_list_services`, `cloudpanel_system_info`, `cloudpanel_site_logs` (1 to 500 lines), `server_firewall_status`.

Change (`CP_MODE=write`): `cloudpanel_create_php_site`, `..._nodejs_site`, `..._python_site`, `..._static_site`, `..._reverse_proxy_site`, `cloudpanel_create_mysql_database` (database and its user), `cloudpanel_export_database`, `cloudpanel_import_database`, `cloudpanel_install_ssl`, `cloudpanel_install_certificate`, `cloudpanel_create_user`, `cloudpanel_reset_user_password`, `cloudpanel_purge_varnish`.

Delete (also `CP_ALLOW_DELETE=true`, and `confirm` must repeat the name): `cloudpanel_delete_site`, `cloudpanel_delete_user`.

All remote commands are built in `src/commands.ts`.

## Changes against upstream

1. Removed the npm `install` script, the installer CLI (`src/cli.ts`, `bin`), the Python wrapper, committed build output, Dockerfile.
2. `ssh2` replaced by `C:\Windows\System32\OpenSSH\ssh.exe`: argv array, no local shell, strict host keys, key login only, no forwarding, command sent on stdin, 15 s connect timeout, total timeout with kill (120 s; 600 s for long changes), 1 MiB output cap. Default user `deploy` instead of `root`; commands use `sudo -n`.
3. One command table with typed, POSIX-quoted arguments; flags taken from the CloudPanel v2 CLI docs.
4. Removed the raw command tool and every free-text command tool.
5. Removed installers, Docker tools, deploy, firewall changes, DNS check, CloudPanel update, 2FA switches, and tools built on commands the docs do not list (backups, SSL list, PostgreSQL, database or database-user delete). No tool shows the master database password.
6. Read-only by default, separate delete switch, `confirm`, MCP annotations.
7. Audit log (one JSON line per change or refused change; passwords masked in log, output and errors).

## Known limits

- `clpctl` takes passwords only as command arguments. On the server they are visible in the process list while the command runs, and `sudo` records full command lines (for example in `/var/log/auth.log`).
- A timeout stops the local ssh; the command may still finish on the server.
- A line is written to the audit log after the command ends; if this program is killed in between, that change is not recorded.
- `cloudpanel_install_certificate` lets root read the given files from the site user's home, so that user could point them elsewhere with a symlink. The site user is not checked to own the domain.
- There is no documented command to delete a database; do it in the CloudPanel UI.

## Checked live on 2026-12-25

Read-only check: users, vhost templates, services, system info, `ufw` status, and refusal of a delete in read-only mode.

## Needs a live check

Everything else has not been checked on a real server, including everything that changes data.

- Site list: `sudo -n ls -1 /etc/nginx/sites-enabled` (`clpctl` documents no site list command). Without `sudo` it failed live: `deploy` may not read that folder.
- Log paths `/home/<user>/logs/nginx/access.log`, `.../nginx/error.log`, `.../php/error.log`.
- `db:export`, `db:import` and `varnish-cache:purge` run through `sudo -n -u <siteUser>`.
- That `site:delete --force`, `user:add` and the other documented flags behave as described on the installed version.
