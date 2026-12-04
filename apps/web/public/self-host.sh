#!/bin/sh
# Sets up your own Myrel server on your Cloudflare account, or updates it when run again.
#
#   curl -fsSL https://myrel.fibteq.io/self-host.sh | sh
#
# What it does, step by step (it prints each one):
#   1. Checks for git, and uses the Node.js 24 on your PATH or downloads one from nodejs.org into
#      ~/.myrel-self-host/node (checked against nodejs.org's SHA-256 list). No sudo.
#   2. Gets the Myrel code into ./myrel (or updates it there) and installs its dependencies with pnpm.
#   3. Runs scripts/self-host.mjs, which logs in to Cloudflare, creates the D1 database and R2
#      buckets, generates the secrets, asks for your model provider's key, and deploys.
#
# Options (passed on after `sh -s --`):
#   --dir <folder>   Where the code goes (default: ./myrel, or the Myrel checkout you run it in)
#   --repo <url>     Your fork instead of https://github.com/Fibteq-Inc/Myrel.git
#   Anything else goes to scripts/self-host.mjs: --name, --admin-email, --provider, --sandbox,
#   --no-sandbox, --yes. See `pnpm self-host --help` in the folder.
#
# Needs a Cloudflare account. Windows: run it in WSL, or clone the repository and run
# `pnpm install` and `pnpm self-host` in it.
# Source: https://github.com/Fibteq-Inc/Myrel/blob/main/apps/web/public/self-host.sh

set -eu

REPO_DEFAULT="https://github.com/Fibteq-Inc/Myrel.git"
NODE_MAJOR_MIN=24
NODE_LINE="latest-v24.x"
PNPM_VERSION="10.28.0"

if [ -t 1 ]; then
  BOLD=$(printf '\033[1m'); RED=$(printf '\033[31m'); GREEN=$(printf '\033[32m'); RESET=$(printf '\033[0m')
else
  BOLD=""; RED=""; GREEN=""; RESET=""
fi

step() { printf '\n%s==>%s %s%s%s\n' "$GREEN" "$RESET" "$BOLD" "$*" "$RESET"; }
info() { printf '    %s\n' "$*"; }
fail() {
  printf '\n%sError:%s %s\n' "$RED" "$RESET" "$*" >&2
  exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }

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

node_major() {
  "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true
}

detect_platform() {
  case "$(uname -s)" in
    Linux) OS=linux ;;
    Darwin) OS=darwin ;;
    MINGW* | MSYS* | CYGWIN*)
      fail "This script is for macOS, Linux and WSL. On Windows, run it inside WSL, or clone $REPO_DEFAULT and run pnpm install and pnpm self-host in it." ;;
    *) fail "Unsupported system: $(uname -s)." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) ARCH=x64 ;;
    arm64 | aarch64) ARCH=arm64 ;;
    *) ARCH="" ;;
  esac
}

ensure_tools() {
  step "Checking the tools"
  have git || fail "git is not installed. Install it (macOS: xcode-select --install; Debian/Ubuntu: sudo apt install git), then run this again."
  info "git $(git --version | cut -d' ' -f3)"

  if have node && [ "$(node_major node)" -ge "$NODE_MAJOR_MIN" ] 2>/dev/null; then
    info "Node.js $(node --version)"
  else
    private="$HOME/.myrel-self-host/node"
    if [ -x "$private/bin/node" ] && [ "$(node_major "$private/bin/node")" -ge "$NODE_MAJOR_MIN" ] 2>/dev/null; then
      info "Node.js $("$private/bin/node" --version) (installed earlier by this script)"
    else
      [ -n "$ARCH" ] || fail "No Node.js build for $(uname -m). Install Node.js $NODE_MAJOR_MIN yourself, then run this again."
      if [ "$OS" = linux ] && ldd --version 2>&1 | grep -qi musl; then
        fail "nodejs.org has no builds for musl (Alpine). Install Node.js $NODE_MAJOR_MIN with your package manager, then run this again."
      fi
      info "Downloading Node.js 24 from nodejs.org into $private (no sudo)."
      tmp=$(mktemp -d "${TMPDIR:-/tmp}/myrel-self-host.XXXXXX")
      trap 'rm -rf "$tmp"' EXIT
      base="https://nodejs.org/dist/$NODE_LINE"
      download "$base/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
      file=$(grep -o "node-v[0-9.]*-$OS-$ARCH\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n 1)
      [ -n "$file" ] || fail "nodejs.org lists no Node.js 24 for $OS-$ARCH."
      expected=$(grep " $file\$" "$tmp/SHASUMS256.txt" | cut -d' ' -f1)
      download "$base/$file" "$tmp/$file"
      [ "$(sha256_of "$tmp/$file")" = "$expected" ] || fail "The Node.js download does not match nodejs.org's checksum; nothing was installed."
      mkdir -p "$tmp/node" "$(dirname "$private")"
      tar -xzf "$tmp/$file" -C "$tmp/node" --strip-components 1
      rm -rf "$private"
      mv "$tmp/node" "$private"
      info "Installed Node.js $("$private/bin/node" --version)"
    fi
    PATH="$private/bin:$PATH"
    export PATH
  fi

  if have pnpm; then
    PNPM="pnpm"
  elif have corepack; then
    PNPM="corepack pnpm"
  else
    PNPM="npx --yes pnpm@$PNPM_VERSION"
  fi
  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
}

is_checkout() {
  [ -f "$1/scripts/self-host.mjs" ] && [ -f "$1/apps/api/wrangler.jsonc" ]
}

get_code() {
  step "Getting the code"
  if [ -z "$DIR" ] && is_checkout .; then
    DIR=.
  fi
  DIR=${DIR:-myrel}
  if is_checkout "$DIR"; then
    if [ -n "$(git -C "$DIR" status --porcelain --untracked-files=no 2>/dev/null)" ]; then
      info "$DIR has changes of your own; leaving the code as it is."
    elif git -C "$DIR" pull --ff-only --quiet 2>/dev/null; then
      info "Updated $DIR to $(git -C "$DIR" log -1 --format='%h %s')"
    else
      info "Could not pull new code into $DIR; using what is there."
    fi
  elif [ -e "$DIR" ]; then
    fail "$DIR exists and is not Myrel. Choose another folder with --dir."
  else
    git clone --quiet --depth 1 "$REPO" "$DIR"
    info "Cloned $REPO into $DIR"
  fi
  cd "$DIR"
  step "Installing dependencies"
  $PNPM install --frozen-lockfile --reporter=silent
  info "Installed with pnpm $($PNPM --version)."
}

main() {
  DIR=""
  REPO=$REPO_DEFAULT
  # Options for this script; the rest go to scripts/self-host.mjs.
  n=$#
  while [ "$n" -gt 0 ]; do
    case "$1" in
      --dir) [ $# -ge 2 ] || fail "--dir needs a folder"; DIR=$2; shift 2; n=$((n - 2)) ;;
      --repo) [ $# -ge 2 ] || fail "--repo needs a URL"; REPO=$2; shift 2; n=$((n - 2)) ;;
      *) set -- "$@" "$1"; shift; n=$((n - 1)) ;;
    esac
  done

  printf '%sMyrel self-host setup%s\n' "$BOLD" "$RESET"
  info "Puts your own Myrel server on your Cloudflare account, or updates it."
  detect_platform
  ensure_tools
  get_code
  # The setup asks questions, so it reads the terminal rather than this script's pipe.
  if [ -r /dev/tty ] && (exec </dev/tty) 2>/dev/null; then
    node scripts/self-host.mjs "$@" </dev/tty
  else
    node scripts/self-host.mjs "$@"
  fi
}

# Everything above only defines functions, so a download cut short runs nothing.
main "$@"
