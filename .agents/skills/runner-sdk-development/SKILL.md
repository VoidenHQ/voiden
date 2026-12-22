---
name: runner-sdk-development
description: Use when changing or testing packages/executors, packages/voiden-runner (@voiden/runner), packages/voiden-mcp (@voiden/mcp), the app's bundled `voiden` CLI, or code built on @voiden/sdk. Explains how the packages depend on each other, how to run their tests safely, and the difference between the app CLI and the npm runner.
---

# Runner, executors, MCP and SDK

## Packages

| Package | Path | Role |
|---|---|---|
| `@voiden/executors` | `packages/executors` | Protocol execution: HTTP, WebSocket, gRPC, MCP, cookies. Shared by the app and the runner |
| `@voiden/runner` | `packages/voiden-runner` | npm CLI that parses `.void` files and runs them (`voiden-runner`) |
| `@voiden/mcp` | `packages/voiden-mcp` | MCP server exposing Voiden projects to agents; depends on the runner |
| `@voiden/sdk` | separate repo `VoidenHQ/sdk` | Plugin SDK; plugins declare it as a peer dependency |

Dependency chain: `executors` → `runner` → `mcp`. Locally the yarn workspace
links them (`node_modules/@voiden/*` are symlinks), so a change in executors is
seen by the runner straight away. Published packages are not linked: see
"Publishing" below.

Build: `npm run build` in `packages/voiden-runner` builds executors first
(prebuild), then the runner, then bundles each cloned plugin's runner
(`scripts/build-runners.mjs`). Plugins must be cloned under `plugins/` for
the bundled runners to exist.

## App CLI vs npm runner

They are two different programs. Say which one you mean in docs, changelogs
and bug reports.

| | App CLI (`voiden run`) | npm runner (`@voiden/runner`) |
|---|---|---|
| Ships with | The desktop app (`Contents/Resources/bin/voiden` on macOS) | `npm i -g @voiden/runner` |
| Source | `apps/electron/src/voiden-cli.ts` | `packages/voiden-runner` |
| Subcommands | `run`, `mcp-stdio`, `agent` | full runner CLI |
| Run flags | `--env`, `--environment`, `--data`, `--show-req`, `--show-res`, `--bail`, `--json` | all of those plus reports (`--junit`, `--html`), CSV data, mail, `--session` and other power-user flags |
| Runtime variables | Kept in memory for the run | Persisted with `--session` |

The app CLI's help points users to the npm runner for the extra flags. A
feature added only to the npm runner must not be described as "CLI" without
naming it.

`mcp-stdio` must write only JSON-RPC to stdout. Any log line on stdout breaks
MCP clients; send logs to stderr.

## Tests

**The runner writes to the real `~/.voiden`** (plugin cache, sessions,
update checks). Always run its tests with a scratch home:

```bash
mkdir -p /tmp/voiden-fakehome
HOME=/tmp/voiden-fakehome npx vitest run packages/voiden-runner
```

Same for anything that runs the runner or the app CLI by hand while testing.

Tests live in `packages/voiden-runner/src/__test__/` and run with vitest from
the repo root (`yarn test`). Prefer local servers on `127.0.0.1` over real
external APIs.

## Publishing

Never `npm publish` by hand. Use the workflows (`release-runner.yml`, then
`release-mcp.yml`) as described in [[voiden-release]] step 5. The short version:

- Runner's source depends on `@voiden/executors` with `"*"`, and mcp on
  `@voiden/runner` with `workspace:*`. Those only resolve inside the
  workspace. The workflows pin real versions before publishing; a raw
  `npm publish` ships the unresolvable range and breaks every install.
- Bump executors whenever the runner starts using something new from it, or
  the published runner gets pinned to an old executors and fails on import.
- Prerelease versions publish under the `beta` dist-tag.
