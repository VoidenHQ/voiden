---
name: plugin-development
description: Use when building, changing, testing or debugging a Voiden plugin under plugins/<name> (block types, runners, main-process code), or when a plugin change "doesn't show up" in the app. Covers plugin layout, builds, registry fields, how bundled plugins reach the app and its cache, and testing.
---

# Voiden plugin development

## Layout

Each `plugins/<name>/` is its own git repo with its own GitHub remote
(`VoidenHQ/plugin-<name>`), versioning and releases. `plugins/` is gitignored
in this monorepo. Commit and push plugin changes in the plugin's repo, not here.

A typical plugin:

| File | What it is |
|---|---|
| `src/` | Plugin source (TipTap nodes, React components, commands) |
| `build.mjs` | Builds the UI bundle → `dist/<id>.js` |
| `build-runner.mjs` | Builds the request runner used by the CLI/npm runner (only when `hasRunner`) |
| `build-main.mjs` | Builds Electron main-process code (only when `mainProcess`) |
| `src/skill.md` | Agent guide for the plugin's block types; shipped as a release asset |
| `changelog.json` | Plugin changelog, newest first |
| `tests/` | `node --test` tests |

Plugins build against `@voiden/sdk` (separate repo `VoidenHQ/sdk`), declared
as a peer dependency.

## Registry entry

`plugins/plugin-registry/extensions.json` (repo `VoidenHQ/plugin-registry`)
has one entry per plugin. Fields that matter when you change a plugin:

| Field | Meaning |
|---|---|
| `id` | Plugin id; must match the bundle name |
| `repo` | `owner/name` of the plugin's GitHub repo |
| `version` | Released version the app installs |
| `voidenVersion` | Minimum app version, e.g. `">=2.5.0"`. Raise it when the plugin needs a new app/SDK feature |
| `hasRunner` | Plugin ships a runner bundle for CLI/npm-runner execution |
| `mainProcess` | Plugin ships Electron main-process code |
| `bundled` / `type: core` | Shipped inside the app installer |

## How a plugin reaches the app

1. At build time, `scripts/stage-bundled-plugins.mjs` copies the registry into
   `apps/electron/src/extensions.json` and stages each bundled plugin's `dist`
   into `apps/electron/bundled-plugins/` (main-process code into
   `bundled-main-plugins/`).
2. At startup the app seeds bundled plugins into its plugin cache, **but skips
   any plugin already cached at the same version.**

Consequences:

- **Rebuilding a plugin doesn't update a running dev app.** Copy
  `plugins/<name>/dist/<id>.js` into `apps/electron/bundled-plugins/` and over
  the cached `<version>.js` in the app's plugin cache (or bump the version),
  then restart the app.
- **Shipping new code under an unchanged version doesn't reach existing
  users.** Every release that changes plugin code needs a version bump and a
  registry update (see [[voiden-release]] step 2).
- The npm runner and the app CLI keep their own plugin runner cache in
  `~/.voiden/extensions`; a cached runner wins over the bundled copy.

## Testing

- Unit tests: `node --test` in the plugin directory.
- In the app: use a scratch project and a throwaway profile (see
  [[app-live-testing]]). Never test editing/typing against a real project.
- Runner changes: also run the request through the npm runner (see
  [[runner-sdk-development]]).

## Releasing

See [[plugin-release-check]] (version vs release tag vs registry) and
[[voiden-release]] (order relative to the app tag). In short: one version bump
per release batch, build all applicable bundles, `gh release create <tag>
<assets> src/skill.md` in the plugin repo, then update and push the registry.

## Agent guides (`src/skill.md`)

When you add or change a block type, update the plugin's `src/skill.md` in the
same change. It is what AI agents read to write that block; an outdated one
produces invalid `.void` files.
