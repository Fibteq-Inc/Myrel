#!/bin/sh
# Installs myrel-runner on this computer, pairs it with your Myrel account and starts it in the
# background, so projects can work in your folders with your own coding CLI.
#
#   curl -fsSL https://myrel.fibteq.io/install.sh | sh -s -- <pairing code>
#
# The pairing code is in Myrel > Devices > Connect a computer. Without one, the script asks for it.
# Every Myrel server serves this file at /install.sh; for your own server add --server <url>.
#
# What it does, step by step (it prints each one):
#   1. Uses the Node.js 22+ already on your PATH, or downloads Node.js 24 from nodejs.org into
#      ~/.myrel-runner/node (checked against nodejs.org's SHA-256 list). Nothing outside your
#      home folder is touched and sudo is never used.
#   2. Pairs this computer with your account (skipped when it is already paired).
#   3. Installs the background runner (launchd on macOS, a systemd user service on Linux), which
#      starts now and at every login. Running the script again updates and restarts it.
#   4. Adds a `myrel-runner` command and shows which coding CLIs it found.
#
# Options:
#   --server <url>    Myrel server (default: the one already paired, else https://myrel.fibteq.io)
#   --name <name>     Name for this computer in Myrel (default: its host name)
#   --access <level>  What the CLI may do on its own: read, edit (default), auto or full
#   --no-service      Pair only; start it yourself with `myrel-runner start`
#   -h, --help        Show this help
#
# Environment: MYREL_SERVER, MYREL_PAIRING_CODE, MYREL_RUNNER_HOME (default ~/.myrel-runner).
#
# Source: https://github.com/Fibteq-Inc/Myrel/blob/main/apps/web/public/install.sh
# Windows: use the desktop app, or `npx myrel-runner pair <code> --server <url>` in PowerShell.

set -eu

DEFAULT_SERVER="https://myrel.fibteq.io"
NODE_MAJOR_MIN=22
NODE_LINE="latest-v24.x"

if [ -t 1 ]; then
  BOLD=$(printf '\033[1m'); DIM=$(printf '\033[2m'); RED=$(printf '\033[31m'); GREEN=$(printf '\033[32m'); RESET=$(printf '\033[0m')
else
  BOLD=""; DIM=""; RED=""; GREEN=""; RESET=""
fi

step() { printf '\n%s==>%s %s%s%s\n' "$GREEN" "$RESET" "$BOLD" "$*" "$RESET"; }
info() { printf '    %s\n' "$*"; }
fail() {
  printf '\n%sError:%s %s\n' "$RED" "$RESET" "$*" >&2
  exit 1
}

usage() {
  cat <<'HELP'
Installs myrel-runner, pairs this computer with your Myrel account and starts it in the background.

  curl -fsSL https://myrel.fibteq.io/install.sh | sh -s -- [<pairing code>] [options]

The pairing code is in Myrel > Devices > Connect a computer; without one, the script asks for it.

Options:
  --server <url>    Myrel server (default: the one already paired, else https://myrel.fibteq.io)
  --name <name>     Name for this computer in Myrel (default: its host name)
  --access <level>  What the CLI may do on its own: read, edit (default), auto or full
  --no-service      Pair only; start it yourself with `myrel-runner start`
  -h, --help        Show this help
HELP
}

have() { command -v "$1" >/dev/null 2>&1; }

# Downloads $1 to the file $2 with curl or wget.
download() {
  if have curl; then
    curl -fsSL --retry 3 -o "$2" "$1"
  elif have wget; then
    wget -q -O "$2" "$1"
  else
    fail "Neither curl nor wget is installed."
  fi
}

sha256_of() {
  if have sha256sum; then
    sha256sum "$1" | cut -d' ' -f1
  elif have shasum; then
    shasum -a 256 "$1" | cut -d' ' -f1
  else
    fail "Neither sha256sum nor shasum is installed, so the Node.js download cannot be checked."
  fi
}

# Prints the major version of the node at $1, or nothing.
node_major() {
  "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true
}

detect_platform() {
  case "$(uname -s)" in
    Linux) OS=linux ;;
    Darwin) OS=darwin ;;
    MINGW* | MSYS* | CYGWIN*)
      fail "This script is for macOS and Linux. On Windows, install the desktop app (it has the runner built in) or run in PowerShell: npx myrel-runner pair <code> --server <url>, then npx myrel-runner service install." ;;
    *) fail "Unsupported system: $(uname -s). The runner works on macOS, Linux and Windows." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) ARCH=x64 ;;
    arm64 | aarch64) ARCH=arm64 ;;
    armv7l) ARCH=armv7l ;;
    *) ARCH="" ;;
  esac
}

# Sets NODE to a node binary of version NODE_MAJOR_MIN or newer, downloading one when needed.
ensure_node() {
  step "Checking Node.js"
  NODE=""
  if have node && have npx; then
    major=$(node_major node)
    if [ -n "$major" ] && [ "$major" -ge "$NODE_MAJOR_MIN" ]; then
      NODE=$(command -v node)
      info "Using Node.js $(node --version) at $NODE"
      return
    fi
    info "Node.js $(node --version 2>/dev/null || echo '?') is too old; myrel-runner needs $NODE_MAJOR_MIN or newer."
  fi

  private="$RUNNER_HOME/node"
  if [ -x "$private/bin/node" ]; then
    major=$(node_major "$private/bin/node")
    if [ -n "$major" ] && [ "$major" -ge "$NODE_MAJOR_MIN" ]; then
      NODE="$private/bin/node"
      PATH="$private/bin:$PATH"
      export PATH
      COMMAND="PATH=~${private#"$HOME"}/bin:\$PATH npx myrel-runner"
      info "Using Node.js $("$NODE" --version) at $NODE (installed earlier by this script)"
      return
    fi
  fi

  [ -n "$ARCH" ] || fail "No Node.js build for $(uname -m). Install Node.js $NODE_MAJOR_MIN or newer yourself, then run this again."
  if [ "$OS" = linux ] && ldd --version 2>&1 | grep -qi musl; then
    fail "nodejs.org has no builds for musl (Alpine). Install Node.js $NODE_MAJOR_MIN or newer with your package manager (apk add nodejs npm), then run this again."
  fi

  info "Downloading Node.js 24 from nodejs.org into $private (only for myrel-runner; no sudo)."
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/myrel-install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  base="https://nodejs.org/dist/$NODE_LINE"
  download "$base/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
  file=$(grep -o "node-v[0-9.]*-$OS-$ARCH\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n 1)
  [ -n "$file" ] || fail "nodejs.org lists no Node.js 24 for $OS-$ARCH."
  expected=$(grep " $file\$" "$tmp/SHASUMS256.txt" | cut -d' ' -f1)
  download "$base/$file" "$tmp/$file"
  actual=$(sha256_of "$tmp/$file")
  [ "$actual" = "$expected" ] || fail "The Node.js download does not match nodejs.org's checksum; nothing was installed."
  mkdir -p "$tmp/node"
  tar -xzf "$tmp/$file" -C "$tmp/node" --strip-components 1
  mkdir -p "$RUNNER_HOME"
  rm -rf "$private.old"
  if [ -d "$private" ]; then mv "$private" "$private.old"; fi
  mv "$tmp/node" "$private"
  # The old copy stays until the next download: a background runner started from it keeps working.
  NODE="$private/bin/node"
  PATH="$private/bin:$PATH"
  export PATH
  COMMAND="PATH=~${private#"$HOME"}/bin:\$PATH npx myrel-runner"
  info "Installed Node.js $("$NODE" --version) at $NODE"
}

# Runs the newest myrel-runner from npm with the given arguments.
runner() {
  npm_config_loglevel=error npm_config_update_notifier=false npm_config_fund=false \
    npx --yes myrel-runner@latest "$@"
}

# Prints "ok", "invalid" or "unknown" for the saved pairing, and its server on the next line.
pairing_state() {
  runner status --json 2>/dev/null | "$NODE" -e '
    let s = "";
    process.stdin.on("data", (c) => (s += c)).on("end", () => {
      try {
        const j = JSON.parse(s.trim().split("\n").pop());
        console.log(j.paired ? j.pairing : "invalid");
        console.log(j.server ?? "");
      } catch {
        console.log("invalid\n");
      }
    });' || printf 'invalid\n\n'
}

ensure_pairing() {
  step "Pairing this computer with Myrel"
  state=$(pairing_state)
  paired=$(printf '%s\n' "$state" | sed -n 1p)
  paired_server=$(printf '%s\n' "$state" | sed -n 2p)
  if [ "$paired" != invalid ] && { [ -z "$SERVER" ] || [ "$SERVER" = "$paired_server" ]; }; then
    info "Already paired with $paired_server; keeping that pairing."
    [ "$paired" = ok ] || info "${DIM}(could not reach the server to check it just now)${RESET}"
    SERVER=$paired_server
    return
  fi
  SERVER=${SERVER:-${paired_server:-$DEFAULT_SERVER}}
  if [ -z "$CODE" ]; then
    if [ -r /dev/tty ] && (exec </dev/tty) 2>/dev/null; then
      info "Get a pairing code in Myrel: Devices > Connect a computer ($SERVER/devices)."
      printf '    Pairing code: '
      read -r CODE </dev/tty || true
    fi
    [ -n "$CODE" ] || fail "No pairing code. Get one in Myrel > Devices > Connect a computer, then run: curl -fsSL $SERVER/install.sh | sh -s -- <code>"
  fi
  set -- pair "$CODE" --server "$SERVER"
  [ -z "$NAME" ] || set -- "$@" --name "$NAME"
  runner "$@" >/dev/null || fail "Pairing failed (see above). Codes work once and expire after 10 minutes; get a new one in Myrel > Devices."
  info "Paired with $SERVER."
}

install_service() {
  step "Starting the runner in the background"
  set -- service install
  [ -z "$ACCESS" ] || set -- "$@" --access "$ACCESS"
  if ! runner "$@"; then
    SERVICE=0
    info "The background service could not be installed here (no systemd user session?)."
    return
  fi
  if [ "$OS" = linux ]; then
    info "${DIM}It starts when you log in. To start it at boot on a server, run: loginctl enable-linger $(id -un)${RESET}"
  fi
}

# A `myrel-runner` command for later (status, share, update), running the background runner's copy.
install_command() {
  bin="$RUNNER_HOME/bin"
  [ -f "$bin/myrel-runner.mjs" ] || return 0
  cat >"$bin/myrel-runner" <<EOF
#!/bin/sh
# Added by Myrel's install.sh: runs the background runner's copy of myrel-runner.
exec "$NODE" "$bin/myrel-runner.mjs" "\$@"
EOF
  chmod 755 "$bin/myrel-runner"
  COMMAND="~${bin#"$HOME"}/myrel-runner"
  case ":$PATH:" in
    *":$HOME/.local/bin:"*)
      if [ ! -e "$HOME/.local/bin/myrel-runner" ] || [ -L "$HOME/.local/bin/myrel-runner" ]; then
        ln -sf "$bin/myrel-runner" "$HOME/.local/bin/myrel-runner"
        COMMAND="myrel-runner"
      fi
      ;;
  esac
}

main() {
  SERVER=${MYREL_SERVER:-}
  CODE=${MYREL_PAIRING_CODE:-}
  NAME=""
  ACCESS=""
  SERVICE=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --server) [ $# -ge 2 ] || fail "--server needs a URL"; SERVER=$2; shift 2 ;;
      --server=*) SERVER=${1#*=}; shift ;;
      --name) [ $# -ge 2 ] || fail "--name needs a value"; NAME=$2; shift 2 ;;
      --name=*) NAME=${1#*=}; shift ;;
      --access) [ $# -ge 2 ] || fail "--access needs a level"; ACCESS=$2; shift 2 ;;
      --access=*) ACCESS=${1#*=}; shift ;;
      --no-service) SERVICE=0; shift ;;
      -h | --help) usage; exit 0 ;;
      -*) fail "Unknown option: $1 (see --help)" ;;
      *) CODE=$1; shift ;;
    esac
  done
  SERVER=$(printf '%s' "$SERVER" | sed 's:/*$::')
  case "$ACCESS" in "" | read | edit | auto | full) ;; *) fail "--access must be read, edit, auto or full" ;; esac
  [ "$(id -u)" != 0 ] || info "${DIM}Running as root: the runner will run as root too. Run it as your own user unless that is what you want.${RESET}"

  RUNNER_HOME=${MYREL_RUNNER_HOME:-$HOME/.myrel-runner}
  COMMAND="npx myrel-runner"
  printf '%sMyrel runner setup%s\n' "$BOLD" "$RESET"
  info "Connects this computer to Myrel so projects can work in your folders with your own coding CLI."

  detect_platform
  ensure_node
  ensure_pairing
  [ "$SERVICE" = 0 ] || install_service
  install_command

  step "Checking the coding CLIs"
  status=$(runner status 2>&1 || true)
  printf '%s\n' "$status" | sed 's/^/    /'
  if printf '%s\n' "$status" | grep -q 'none found'; then
    info "${BOLD}No coding CLI found yet.${RESET} Install one and sign in to it (for example Claude Code, Codex or OpenCode);"
    info "the runner looks again every few minutes. If it was installed elsewhere, run this script again from a terminal where it works."
  fi

  printf '\n%sDone.%s Next, share a folder: in Myrel open Devices (%s/devices) and choose Add folder.\n' "$GREEN$BOLD" "$RESET" "$SERVER"
  if [ "$SERVICE" = 1 ]; then
    info "Later: \`$COMMAND status\`, \`$COMMAND update\` or \`$COMMAND service uninstall\`"
  else
    info "Start it with: $COMMAND start"
  fi
}

# Everything above only defines functions, so a download cut short runs nothing.
main "$@"
