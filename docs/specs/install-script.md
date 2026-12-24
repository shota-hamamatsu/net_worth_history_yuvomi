# Spec: Install and update with one command

Run a single command on the server to bring the module to the latest `main`. The same command both installs and updates.

## Target files

- `deploy/install.sh` (new, POSIX sh)
- `README.md`: instructions

## Prerequisites

- Run it in the folder that contains yuvomi's `docker-compose.yml`. Modules are located in `./modules`. If they are elsewhere, pass the location as an argument.
- The server has `curl` and `tar`. `git`, Node.js, and a clone of this repository are not needed.

## Behavior

```bash
curl -fsSL https://raw.githubusercontent.com/shota-hamamatsu/net_worth_history_yuvomi/main/deploy/install.sh | sudo sh
```

1. Check that the modules location exists. If it does not, stop with exit code 1 without changing anything.
2. Download GitHub's `main.tar.gz` to a temporary folder and extract it.
3. Overwrite `net-worth-history/` (create it if it does not exist). Other existing files (such as yuvomi's `.yuvomi-install.json`) are not deleted.
4. Show the install location and version.

yuvomi reloads modules while running, so it is not restarted. This module keeps no data on the server, so no backup is made either.

## Acceptance criteria

- The module is installed if missing and updated if already installed, and `.yuvomi-install.json` is kept.
- If the location does not exist or the download fails, the script exits with a nonzero code without changing anything.
