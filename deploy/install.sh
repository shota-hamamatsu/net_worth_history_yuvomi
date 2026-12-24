#!/bin/sh
# Installs the module, or updates it, to the latest main (see docs/specs/install-script.md).
# Run it in the folder with yuvomi's docker-compose.yml:
#   curl -fsSL https://raw.githubusercontent.com/shota-hamamatsu/net_worth_history_yuvomi/main/deploy/install.sh | sudo sh
# If the modules folder is not ./modules, add: -s -- /path/to/modules
set -eu

ARCHIVE=https://github.com/shota-hamamatsu/net_worth_history_yuvomi/archive/refs/heads/main.tar.gz

fail() {
    echo "Error: $1" >&2
    exit 1
}

# In a function, so that nothing runs if the script itself was only partly downloaded
main() {
    modules=${1:-modules}
    id=net-worth-history

    [ -d "$modules" ] ||
        fail "$modules not found. Run this in the folder with docker-compose.yml, or pass the modules folder."

    umask 022 # yuvomi in the container must be able to read the files
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    # Download and unpack completely before touching the folder in use
    curl -fsSL -o "$tmp/main.tar.gz" "$ARCHIVE"
    mkdir "$tmp/new"
    tar -xzf "$tmp/main.tar.gz" -C "$tmp/new" --strip-components=1
    [ -f "$tmp/new/modules/$id/module.json" ] || fail "The download does not contain the module."

    mkdir -p "$modules/$id"
    cp -r "$tmp/new/modules/$id/." "$modules/$id/"

    version=$(sed -n 's/^ *"version": "\(.*\)".*/\1/p' "$modules/$id/module.json")
    echo "Installed version $version in $(cd "$modules/$id" && pwd)"
}

main "$@"
