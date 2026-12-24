#!/bin/bash

# Voiden Cleanup Script
# Clones/pulls plugin repos, removes node_modules + caches, reinstalls, and builds all local plugin repos.

set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

fail() { echo -e "${RED}✗ $1${NC}"; exit 1; }
step() { echo -e "${YELLOW}$1${NC}"; }
ok()   { echo -e "${GREEN}✓ $1${NC}"; }

# ─── Argument parsing ────────────────────────────────────────────────────────
SKIP_INSTALL=false
for arg in "$@"; do
  case $arg in
    --skip-install) SKIP_INSTALL=true ;;
    --help|-h)
      echo "Usage: $0 [--skip-install]"
      echo ""
      echo "  --skip-install   Skip removing node_modules and running yarn install"
      exit 0 ;;
    *) echo -e "${RED}Unknown argument: $arg${NC}"; exit 1 ;;
  esac
done

echo "Starting Voiden cleanup..."
[ "$SKIP_INSTALL" = true ] && echo -e "${YELLOW}(--skip-install: skipping node_modules removal and yarn install)${NC}"
echo ""

PLUGINS_DIR="$ROOT_DIR/plugins"
mkdir -p "$PLUGINS_DIR"

# ─── Step 1: Clone or pull plugin-registry ───────────────────────────────────
step "Step 1: plugin-registry"
REGISTRY_DIR="$PLUGINS_DIR/plugin-registry"
if [ -d "$REGISTRY_DIR" ]; then
  echo "  Pulling plugin-registry..."
  git -C "$REGISTRY_DIR" pull || fail "Failed to pull plugin-registry"
else
  echo "  Cloning plugin-registry..."
  git clone https://github.com/VoidenHQ/plugin-registry.git "$REGISTRY_DIR" \
    || fail "Failed to clone plugin-registry"
fi
ok "plugin-registry ready"
echo ""

# ─── Step 2: Clone or pull each plugin listed in extensions.json ─────────────
step "Step 2: Plugin repos"
REGISTRY_JSON="$REGISTRY_DIR/extensions.json"
[ -f "$REGISTRY_JSON" ] || fail "$REGISTRY_JSON not found after clone"

PLUGIN_LIST=$(node -e "
  const r = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const plugins = Array.isArray(r) ? r.filter(p => p.type === 'core') : [];
  plugins.forEach(p => { if (p.id && p.repo) console.log(p.id + ' ' + p.repo); });
" "$REGISTRY_JSON" 2>/dev/null) || fail "Failed to parse $REGISTRY_JSON"

if [ -z "$PLUGIN_LIST" ]; then
  echo "  No plugins with repo entries found in registry — skipping clone step."
else
  while IFS=' ' read -r PLUGIN_ID REPO; do
    [ -z "$PLUGIN_ID" ] && continue
    PLUGIN_DIR="$PLUGINS_DIR/$PLUGIN_ID"
    echo -n "  $PLUGIN_ID... "
    if [ -d "$PLUGIN_DIR" ]; then
      git -C "$PLUGIN_DIR" pull --quiet 2>/dev/null && echo -e "${GREEN}pulled${NC}" || echo -e "${YELLOW}already up to date${NC}"
    else
      git clone "https://github.com/${REPO}.git" "$PLUGIN_DIR" --quiet \
        && echo -e "${GREEN}cloned${NC}" \
        || { echo -e "${RED}failed${NC}"; }
    fi
  done <<< "$PLUGIN_LIST"
fi
ok "Plugin repos ready"
echo ""

PLUGIN_COUNT=$(find "$PLUGINS_DIR" -maxdepth 1 -mindepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')

# ─── Step 3: Remove node_modules (skip plugins/ — those are separate repos) ──
if [ "$SKIP_INSTALL" = true ]; then
  echo -e "${YELLOW}Skipping node_modules removal (--skip-install)${NC}"
else
  echo -e "${YELLOW}Removing node_modules...${NC}"
  find . -path "./plugins" -prune -o -name "node_modules" -type d -prune -exec rm -rf '{}' +
  echo -e "${GREEN}✓ Removed node_modules${NC}"
fi
echo ""

# ─── Step 4: Remove dist folders (skip plugins/) ─────────────────────────────
echo -e "${YELLOW}Removing dist folders...${NC}"
find . -path "./plugins" -prune -o -path "*/node_modules/*" -prune -o -name "dist" -type d -prune -exec rm -rf '{}' +
echo -e "${GREEN}✓ Removed dist folders${NC}"
echo ""

# ─── Step 5: Remove TypeScript build cache ────────────────────────────────────
echo -e "${YELLOW}Removing TypeScript build cache...${NC}"
find . -path "./plugins" -prune -o -path "*/node_modules/*" -prune -o -name "*.tsbuildinfo" -type f -delete 2>/dev/null || true
echo -e "${GREEN}✓ Removed TypeScript build cache${NC}"
echo ""

# ─── Step 6: Remove Vite / build caches ──────────────────────────────────────
if [ "$SKIP_INSTALL" = true ]; then
  echo -e "${YELLOW}Skipping Vite/build cache removal (--skip-install)${NC}"
else
  echo -e "${YELLOW}Removing build caches...${NC}"
  rm -rf apps/ui/node_modules/.vite apps/ui/.vite apps/electron/out 2>/dev/null || true
  echo -e "${GREEN}✓ Removed build caches${NC}"
fi
echo ""

# ─── Step 7: Fresh install ────────────────────────────────────────────────────
if [ "$SKIP_INSTALL" = true ]; then
  echo -e "${YELLOW}Skipping yarn install (--skip-install)${NC}"
else
  echo -e "${YELLOW}Running yarn install...${NC}"
  yarn install
  echo -e "${GREEN}✓ Dependencies installed${NC}"
fi
echo ""

# ─── Step 8: Install plugin-local dependencies ────────────────────────────────
# Each plugin repo under plugins/ manages its own package.json/node_modules
# (they're separate git repos, not part of the yarn workspace), so deps like
# @faker-js/faker never get hoisted by the root `yarn install` above unless
# some other workspace package happens to depend on the same package too.
# This must run before Step 9 builds @voiden/runner, because that step's
# postbuild (build-runners.mjs) esbuild-bundles each plugin's runner.ts
# straight out of the plugin's own node_modules.
# Versions come from each plugin's lockfile: see scripts/install-plugin-deps.mjs.
if [ "$SKIP_INSTALL" = true ]; then
  echo -e "${YELLOW}Skipping plugin dependency install (--skip-install)${NC}"
else
  step "Step 8: Plugin dependencies"
  for PLUGIN_DIR in "$PLUGINS_DIR"/*/; do
    [ -d "$PLUGIN_DIR" ] || continue
    [ -f "$PLUGIN_DIR/package.json" ] || continue
    if [ ! -d "$PLUGIN_DIR/node_modules" ]; then
      PLUGIN_NAME=$(basename "$PLUGIN_DIR")
      echo -n "  $PLUGIN_NAME... "
      if node scripts/install-plugin-deps.mjs "$PLUGIN_DIR"; then
        echo -e "${GREEN}installed${NC}"
      else
        echo -e "${RED}install failed${NC}"
      fi
    fi
  done
  ok "Plugin dependencies ready"
fi
echo ""

# ─── Step 9: Build local workspace packages consumed by apps/electron ────────
# dist/ for these is gitignored and was just wiped in Step 4 — apps/electron
# imports @voiden/runner (which itself needs @voiden/executors) at the source
# level via package.json main/exports, so both must be rebuilt or `yarn
# workspace voiden start` fails to resolve @voiden/runner's entry point.
step "Step 9: Local workspace packages"
yarn workspace @voiden/executors run build || fail "Failed to build @voiden/executors"
ok "@voiden/executors built"
yarn workspace @voiden/runner build || fail "Failed to build @voiden/runner"
ok "@voiden/runner built"
echo ""

# ─── Step 10: Build each plugin from local source ─────────────────────────────
if [ "$PLUGIN_COUNT" -gt 0 ]; then
  echo -e "${YELLOW}Building plugins from plugins/...${NC}"

  BUILT=0; FAILED=0; FAILED_IDS=""

  for PLUGIN_DIR in "$PLUGINS_DIR"/*/; do
    [ -d "$PLUGIN_DIR" ] || continue
    BUILD_SCRIPT="$PLUGIN_DIR/build.mjs"
    MANIFEST="$PLUGIN_DIR/manifest.json"
    [ -f "$BUILD_SCRIPT" ] || continue
    [ -f "$MANIFEST" ] || continue

    PLUGIN_ID=$(python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print(d.get('id',''))" "$MANIFEST" 2>/dev/null)
    [ -z "$PLUGIN_ID" ] && continue

    echo -n "  $PLUGIN_ID... "

    BUILD_OK=true

    # Deps are installed in Step 8; this is just a safety net in case that
    # failed, or a plugin was added to plugins/ after it ran (e.g. --skip-install).
    # A plugin whose install fails counts as failed even if it still builds.
    if [ ! -d "$PLUGIN_DIR/node_modules" ] && [ -f "$PLUGIN_DIR/package.json" ]; then
      if ! node scripts/install-plugin-deps.mjs "$PLUGIN_DIR"; then
        BUILD_OK=false
        ((FAILED++)) || true
      fi
    fi

    if ! (cd "$PLUGIN_DIR" && node build.mjs 2>/dev/null); then
      $BUILD_OK && { ((FAILED++)) || true; }
      BUILD_OK=false
    fi

    # Also build main-process bundle if the plugin has one
    if [ -f "$PLUGIN_DIR/build-main.mjs" ]; then
      if ! (cd "$PLUGIN_DIR" && node build-main.mjs 2>/dev/null); then
        $BUILD_OK && { ((FAILED++)) || true; }
        BUILD_OK=false
      fi
    fi
    $BUILD_OK || FAILED_IDS="$FAILED_IDS $PLUGIN_ID"

    if $BUILD_OK && [ -f "$PLUGIN_DIR/dist/${PLUGIN_ID}.js" ]; then
      echo -e "${GREEN}✓${NC}"
      ((BUILT++)) || true
    elif $BUILD_OK; then
      echo -e "${YELLOW}built (no bundle)${NC}"
    else
      echo -e "${RED}✗${NC}"
    fi
  done

  echo ""
  echo -e "${GREEN}✓ Plugins: $BUILT built → plugins/<id>/dist/${NC}"
  [ "$FAILED" -gt 0 ] && echo -e "${RED}  ✗ $FAILED failed:$FAILED_IDS${NC}"
  echo ""
fi

# ─── Step 11: Every core plugin in the registry must have been built ─────────
# A core plugin that failed to clone, install or build would otherwise be left
# out of the app, the runner and the MCP package without anything failing. In
# CI (GitHub Actions sets CI=true) that stops the build; locally it is a warning.
MISSING=""
while IFS=' ' read -r PLUGIN_ID REPO; do
  [ -z "$PLUGIN_ID" ] && continue
  if [ ! -f "$PLUGINS_DIR/$PLUGIN_ID/dist/${PLUGIN_ID}.js" ] || [[ " ${FAILED_IDS:-} " == *" $PLUGIN_ID "* ]]; then
    MISSING="$MISSING $PLUGIN_ID ($REPO)"
  fi
done <<< "$PLUGIN_LIST"
if [ -n "$MISSING" ]; then
  echo -e "${RED}✗ Core plugins not built:$MISSING${NC}"
  [ -n "${CI:-}" ] && fail "A core plugin failed to clone, install or build (see above)"
  echo -e "${YELLOW}  Continuing because CI is not set.${NC}"
  echo ""
fi

echo -e "${GREEN}Cleanup complete!${NC}"
echo ""
echo "Next steps:"
echo "  Start app:              cd apps/electron && yarn start"
echo "  Build plugins once:     yarn dev:plugins"
echo "  Watch + hot-reload:     yarn plugins:dev"
echo ""
