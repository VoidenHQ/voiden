# Changelog

All notable changes to `@voiden/runner` are documented here. From 2.5.1-beta.1
its version matches the Voiden desktop app it ships with.

## v2.5.1 - 2026-12-22

Stable release. Needs `@voiden/executors` 0.1.15.

### Added
- `voiden-runner export openapi [path]` builds an OpenAPI 3.1 spec (YAML or JSON) from every `.void`
  file under a folder. Requests OpenAPI cannot express are skipped with a warning (#686).
- MCP: supports the stateless 2026-07-28 spec, both when calling MCP servers and when serving tools
  with `voiden-runner mcp`. Servers on the older spec still work (#696).
- MCP: served tools return their state id as `_meta.stateId`, so a request can capture it.
- MCP: when a server asks for approval during a tool call, the request answers it. The prompt is
  declined unless the request says otherwise, and the answer is shown in the result (#696).
- Pre-request and post-response scripts can read the current data row as `voiden.iteration`
  (`index`, `total`, `name`, `data`) in JavaScript, Python and shell during `--data` runs and files
  with a `data` block. It is empty outside a data run. Needs the `voiden-scripting` plugin with
  `voiden.iteration` support.
- In a data-driven run (`--data`, or a file with its own `data` block), the JUnit report names each
  test after the row's `name` (or `__name__`) column, for example `GET https://api.test/users (alice)`,
  instead of `(iteration 6)`. Rows without a name keep `(iteration n)`. When several rows share a name
  (or long names are cut to the same text) the row number is kept, `(admin, iteration 40)`, so the
  failing row can be found. A secret that is also in the name is masked as `****`. A long name is cut
  to 100 characters (a joined emoji counts as one) and newlines in it become spaces. Runs with no
  data are unchanged, but test names in data runs change, so CI history keyed on the old names starts over.

### Fixed
- Reports now show which request is which when a file has several requests with the same method
  and URL. The JUnit test name starts with the section's label (`Login - GET https://api.test/ok`),
  and the HTML and email cards show the label after the file name. Before, such requests had the
  same name, so GitLab kept only the first and could hide a failing second one. If names still
  repeat in a file (no labels, or the same label twice), the later ones get ` #2`, ` #3`. Names that
  are already unique, and the JSON and CSV output, are unchanged. Saved sessions without labels
  still produce reports ([#660](https://github.com/VoidenHQ/voiden/issues/660)).
- The HTML report (and the email report, which uses the same cards) no longer runs a failed
  assertion's `(got ..., expected ...)` text off the edge of the card, where it was cut off. Long
  values are shortened to 200 characters with `... (truncated)`, as the JUnit report already did,
  and long values and assertion messages wrap inside the card, including on a narrow screen.
  Short values look the same as before, and the JUnit, CSV, JSON and console output are unchanged.
- JUnit test names stay unique when two names differ only in characters XML cannot hold.
- `{{...}}` variables in assertions resolve, including `{{data.<column>}}` in data runs.
- `.env` values keep a quote that has no matching pair, such as `W/"33a64df5"`. Only one pair of
  matching surrounding quotes is removed. The same applies to `--env-var` and the MCP `envFile` (#682).
- Plugin loader warnings go to stderr, so they no longer mix into `--json` or MCP output (#684).
- Cookies set for an IP address, `localhost` or a shared domain like `github.io` stay on that host.
  Cookies saved by earlier builds are read correctly (#690).

### Security
- Tokens, API keys, cookies and passwords are masked as `****` in terminal output, in CSV, HTML,
  JUnit and email reports, and in responses the MCP `write_result` tool saves into `.void` files.
  Secrets are detected by name; `run --mask <name>` adds a header, param or field name of your own.

### Changed
- **Breaking:** `--json` and `--output-json` output is masked too. If a script reads a token or other
  credential from this output, add `--show-secrets` to get the real values.

## v2.5.1-beta.1 - 2026-12-15

From this release the runner's version follows the Voiden app it ships with.
Needs `@voiden/executors` 0.1.14.

### Added
- Cookie jar: cookies from `Set-Cookie` are stored and sent on later requests, as in the app.
  In session mode they are saved to the project's `.voiden/cookies.json` (shared with the app);
  with `--no-session` each file gets its own jar in memory. `--no-cookies` turns it off, and a
  section's `cookie_jar: false` option skips it for one request
  ([#657](https://github.com/VoidenHQ/voiden/issues/657)).
- Scripts can call `voiden.sendRequest()`, read `voiden.cookies`, use
  `voiden.variables.unset/clear()`, and remove headers with `voiden.request.headers.remove()`,
  including the ones the runner adds itself (needs `voiden-scripting` 1.2.0).
- Client certificates (mTLS) from `.voiden/certificates.yaml`, and AWS Signature V4 and Hawk auth
  (with `voiden-advanced-auth` 2.0.11).
- `run` reads a `.void` file's `data` block: the file runs once per row of the attached `.csv`,
  `.json` or `.yaml` file, with no flag needed, the same as Run All in the app. Files without a
  data block run once. `--data <file>` now replaces the files' own data blocks for that run. A data
  block whose file is missing or invalid is reported as a failed run of that file
  ([#656](https://github.com/VoidenHQ/voiden/issues/656)).
- `planRunSteps` and `readFileDataRows` are exported from the library entry point, and
  `summarizeIterations` takes a `perFile` flag to count each file's rows separately.

### Changed
- The data file parser moved to `@voiden/executors`, so the app and the runner share it. The
  runner still re-exports it.
- A data file's `name` column is now also a value (`{{data.name}}`), not only the row's label.
  Use `__name__` for a label that isn't sent.
- `run --data <file>`: data-driven runs. Every file runs once per row of a `.csv` (header row plus
  one line per iteration), `.json` or `.yaml` (list of objects) data file, with the row's columns
  available as `{{data.<column>}}`. Row values are kept apart from the environment, so `--env`,
  `--profile` and `--env-var` work as before. Data files follow the Stitch plugin's rules: a `name`
  (or `__name__`) column labels the row, a row with `"enabled": false` is skipped, and a
  `{ name, variables: { … } }` row takes its values from `variables`. Runtime variables carry over
  between iterations as they do between files, and `--bail` also skips the iterations that haven't
  started. Results are grouped under `Iteration n/N` headings (with the row's label) and a
  passed/failed iteration count in the summary; `--json`/`--output-json` add an `iteration` field
  per request and `summary.iterations`, CSV reports get an `Iteration` column, and email reports
  show the iteration on each request.
- `parseIterationData`, `parseCsvIterationData`, `parseJsonIterationData`, `parseYamlIterationData`,
  `iterationDataFormat`, `resolveDataVariables`, `loadIterationData`, `summarizeIterations`,
  `printIterationHeader` and the `RunEntry`, `IterationRow`, `IterationDataFormat` and
  `IterationSummary` types are exported from the library entry point, `runVoidFile` takes the
  current row as its `data` option, and `printRunSummary` takes an optional iteration summary, so
  the app's bundled `voiden run --data` shares the same implementation.
- `--junit <path>` on `run` and `report generate`: export a JUnit XML report for CI test dashboards
  (Jenkins, GitLab, GitHub Actions, etc.). One `<testsuite>` per `.void` file and one `<testcase>`
  per request. A failed assertion is a `<failure>` listing its expected and actual values; a
  network/runner error, or an unsuccessful response with no failed assertion, is an `<error>`
  (an error takes precedence, so a test case is never counted as both). Request and response
  headers and bodies are never written. Accepts a file path or a directory
  (`voiden-report-<timestamp>.xml` is created inside it), like `--csv`.
- `--html <path>` on `run` and `report generate`: write the same HTML report that `--mail` sends,
  minus the email attachment footer, to a file, with the same path rules as `--csv`. Unlike
  `--junit`, it includes request and response headers and bodies.
- `--csv`, `--junit`, `--html` and `--output-json` can be combined in one run. Under `--json`, the
  `--junit`/`--html` success messages are not printed, so stdout stays machine-readable.
- When a request has assertions (assertion blocks or `voiden.assert`), they decide whether it
  passes: an expected 404 with passing assertions passes, and a 200 with a failing assertion
  fails. A script that throws fails the request.

### Fixed
- A plugin runner downloaded to `~/.voiden/extensions` is used only when it is not older than the
  runner's bundled copy, so an old cached `voiden-scripting` no longer hides new script features.
- Saved runtime variables are written even when a run empties them, so an unset or cleared
  variable no longer comes back on the next run.
- A network error shows its reason, and a request with an unresolved path parameter is not sent.
- WebSocket requests and the first run without a network connection work.
- An HTTP method typed in lower case (e.g. `patch`) is sent in upper case.
- Durations are rounded, and a failed request shows its resolved URL.

## v2.3.0 - 2026-09-28

### Fixed
- A block saved with an older plugin version (e.g. `voiden-mcp-tool` 0.1.4) no longer fails with
  "requires v0.1.4, but v0.1.5 is installed". A newer plugin within the same compatibility range
  (same major; for 0.x, same minor) now runs it; only an older plugin, or a newer incompatible one,
  is refused, with a message saying which.

### Changed
- `mcp serve --http`: each connected client gets its own `{{process.*}}` runtime variables and
  `select_environment` choice, instead of every client sharing one set.
- Voiden's MCP client (`@voiden/executors` 0.1.12) reuses the server's session across operations,
  so values one tool captures are available to the next.

## v2.3.0-beta.20 - 2026-09-21

### Fixed
- The MCP `run_request` tool returned a normal, successful-looking result even when a request failed
  (network error, unresolved variable, non-2xx/3xx response), so an MCP client showed it as OK. The
  full results are still returned as before, but the call is now flagged with MCP's `isError` when
  any section failed.

## v2.3.0-beta.19 - 2026-09-10

### Fixed
- A plugin's runner failing to load (a thrown error during its dynamic `import()` or `onload()`,
  as opposed to simply being disabled or never installed) was silently swallowed unless the caller
  passed `verbose: true` — no error surfaced anywhere, including to `install_plugin`'s own response,
  which only showed `active: false` with no indication why. Root-caused against a real case
  (`voiden-scripting`'s standalone-downloaded bundle crashing on an unresolvable `@voiden/sdk`
  import — fixed in that plugin's own `v1.1.8`) that was effectively invisible without manually
  re-running with `--verbose`. This failure is now always logged to stderr, matching the existing
  "plugin not installed" message a few lines above it, which was never gated behind `--verbose`
  either.

## v2.3.0-beta.18 - 2026-09-10

### Added
- `registerPluginManagementTools(server, activePlugins)` — a new opt-in export (not part of
  `registerFixedTools`/`buildMcpServer`'s shared tool set, so `@voiden/mcp` and `voiden-runner mcp
  serve` are unaffected) adding three MCP tools: `list_plugins` (enabled state, whether a runner is
  actually present locally, installed vs. latest registry version, update availability),
  `install_plugin` (name, optional pinned version), and `update_plugin` (name, or every plugin with
  an update available if omitted). Both install/update reload the active plugin set and refresh the
  caller's `activePlugins` array in place, so a newly-installed or updated plugin is usable on the
  very next tool call in the same session — no server restart required. Lets an agent connected over
  MCP fix a "plugin not active" failure itself instead of leaving it to a human running
  `voiden-runner plugin install`/`update` out of band. Wired into the Electron app's bundled `voiden
  mcp-stdio` CLI only for now — that surface has no `bundled-runners` fallback of its own (unlike
  this CLI, which ships one), so it depends entirely on `~/.voiden/extensions` being populated and
  had no way to fix that itself before this.
- `resolveCliEnv`, `resolveEnvProfile`, `discoverEnvProfiles`, and `EnvCliOptsError` (plus the
  `EnvCliOpts`/`EnvProfileInfo` types) are now exported from the package's public `lib.ts`, not just
  used internally by this CLI's own `index.ts`. Lets another package in the monorepo (`@voiden/mcp`)
  reuse the exact same `--env`/`--profile`/`--environment` flag semantics — including the
  mutual-exclusivity error and the public+private YAML profile merge — instead of re-implementing a
  thinner, profile-unaware version of `--env` on its own.

## v2.3.0-beta.17 - 2026-09-09

### Fixed
- `headers-table`/`query-table`/`path-table` silently sent zero fields when run headlessly (`run`/
  `run_request`/`tool verify`) — no error, just a request missing headers/params that were clearly
  present in the `.void` file. A regression from beta.16's own multipart-table fix: that fix made
  `parseVoidFile` always expand a table block's compact saved shorthand into the full node tree, but
  `voiden-rest-api`'s headless `extractRows()` was hardcoded to read the old compact shorthand
  directly and had no idea what to do with the now-always-expanded form, silently returning nothing.
  Fixed in the `voiden-rest-api` plugin itself (`extractRows()` now reads the expanded form, matching
  how the shared `buildBodyParams()` already reads `multipart-table`) — requires the plugin cache at
  `~/.voiden/extensions/voiden-rest-api/runner.js` to refresh (delete it, or `voiden-runner plugin
  update voiden-rest-api`, if it doesn't pick up automatically) since a cached copy takes priority
  over the version bundled in this release.
- A 401/404/500 response showed the exact same green checkmark as a real 200 — `success` only ever
  checked "did we get a status code back with no transport-level error," never what that status
  actually meant. Now requires 2xx/3xx specifically for plain HTTP-like protocols; WebSocket/gRPC/
  GraphQL-subscription handoffs (which legitimately report `statusCode: 0` on a successful
  connection) are unaffected.

## v2.3.0-beta.16 - 2026-09-09

### Fixed
- A `.void` file's `multipart-table` block (including a multipart file field, e.g. the Multipart
  Form with Files example) silently sent an empty body when run via `run`/`run_request`/`tool
  verify` — no error, just zero fields ever attached. Table-shaped blocks are saved to disk in a
  compact shorthand (`{type: "table", rows: [...]}`); the Voiden app expands this back into the
  full node tree it needs on load, but the shared standalone parser (`@voiden/executors`'
  `parseVoidFile`, adapted from the app's own converter) never got that expansion step, so
  `voiden-rest-api`'s field-extraction logic found nothing to read. A pure single-file `restFile`
  binary upload (not table-based) was unaffected and continued working correctly. Fixed by porting
  the missing expansion step over — scoped specifically to table structure, since an earlier,
  broader attempt at this also corrupted plain-string block content (e.g. a `method` block's value)
  that was never meant to be touched.
- Once the above was fixed, a binary/multipart file field's stored path still failed with `ENOENT`
  if it used the app's own legacy `/subfolder/file.png` project-relative convention (a leading slash
  that isn't actually filesystem-root) — the Electron app's own file adapter already resolves this
  correctly (with a fallback for exactly this legacy shape), but this CLI's adapter just passed the
  raw path straight to `fs.readFile` with no project-relative resolution at all. Ported the same
  resolution logic over.

### Added
- `--profile [name]` on `run`, `mcp serve`, and `tool verify` — reuses the same env-profile system
  `list_environments`/`select_environment` already expose to an MCP agent
  (`.voiden/env-<profile>-{public,private}.yaml`, both files merged together, or that profile's
  legacy `.env*` fallback), now also reachable from the command line instead of only knowing the
  raw file path. Bare `--profile` (no name) means `"default"`. Combine with `--environment <name>`
  to scope to one named environment within that profile's tree (dotted path for a nested child,
  e.g. `"staging.eu"`).

### Changed
- `--env <path>` now only accepts a plain `.env` file, and errors clearly (pointing at `--profile`)
  if given a `.yaml`/`.yml` path or combined with `--environment`. A single `--env` path pointing at
  one YAML file could never correctly represent a profile anyway — a profile is always a *pair* of
  files (`-public.yaml` + `-private.yaml`, merged), and `--env` only ever loaded whichever one you
  happened to point it at. `--profile` already merges both correctly; there's no reason to keep a
  half-working path to YAML alongside it. `--env` pointing at a plain `.env` file is unchanged.

## v2.3.0-beta.15 - 2026-09-07

### Added
- Two new fixed MCP tools, alongside the existing `list_void_files`/`list_requests`/`run_request`/
  `write_result` — `list_environments` and `select_environment` (`mcpServing.ts`, exposed by
  `voiden-runner mcp serve`/`mcp install`; `@voiden/mcp` is unaffected, see below). `list_environments`
  discovers every env profile in the project (`.voiden/env-{profile}-public/private.yaml`, or the
  `default` profile's unsuffixed files) and, for each, either its YAML environment hierarchy as
  dotted paths (e.g. `"staging"`, `"staging.eu"` for a nested child) or — if that profile has no YAML
  environments — the plain `.env*` file(s) it falls back to. `select_environment` resolves a chosen
  profile (+ optional dotted environment path within it) and makes its variables the default base
  layer for every `run_request` call for the rest of the session; an explicit `envFile`/`envVars` on
  a given `run_request` call still overrides it for that call only. Returns variable *keys* only, not
  values — `env-*-private.yaml` can hold real secrets, and echoing them into a tool-call response
  that likely ends up in the calling agent's own transcript is an avoidable exposure `run_request`'s
  existing `envVars` param doesn't already create.
- `envFile.ts`: exported `parseYamlEnv`, added and exported `listYamlEnvironmentNames` (full nested
  environment tree as dotted paths) and `findEnvironmentByPath` (resolves a tree by exact dotted
  path rather than searching for a bare key anywhere — needed because two different parents can each
  have a same-named child, e.g. `staging.eu` vs `prod.eu`; only a full-path walk tells them apart).
- New `envProfiles.ts` — headless profile discovery/resolution (no Electron dependency), a
  deliberately simplified port of `apps/electron/src/main/env.ts`'s profile logic, same precedent as
  `plugins/voiden-mcp-tool/src/lib/toolCapability.ts`'s `loadProjectEnvironmentVars`.
- Note: `@voiden/mcp` does not call `registerFixedTools` at all today (a pre-existing gap, not
  changed by this release) — none of the 6 fixed tools, old or new, currently reach connections made
  through that package, only `voiden-runner mcp serve`/`mcp install`.

## v2.3.0-beta.14 - 2026-08-26

### Fixed
- `plugin list`'s core-plugin status badge now checks whether a `runner.js` actually exists (bundled in this package install, or cached in `~/.voiden/extensions/<id>/runner.js`), not just whether the plugin is enabled in `~/.voiden/plugins.json`. Previously it could report "✓ enabled" for a plugin with no usable runner anywhere — exactly the state `loadEnabledPlugins()` treats as unavailable at request-run time (`activePlugins: []`, "not installed" errors from `run_request`) — so the two disagreed with no way to tell why. Now shows "not installed [no runner]" in that case, matching what actually gets loaded.
- A `linkedBlock`/`linkedFile` pointer node could get resolved as if it *were* the target content instead of the real block it points to, when its own `uid` collided with the `blockUid` being searched for (e.g. a hand-authored file that copied a block's `uid` onto the wrapper instead of generating a fresh one, most likely when linking a block into the same file it lives in). `resolveLinkedBlocks`/`resolveLinkedFiles` now exclude `linkedBlock`/`linkedFile` nodes from ever matching as resolved content — a colliding `uid` now resolves to the real block if one still carries it, or is left unresolved, instead of silently substituting the pointer itself. `@voiden/executors` bumped to `0.1.9`.

## v2.3.0-beta.13 - 2026-08-21

### Fixed
- `linkedBlock`/`linkedFile` imports (a shared headers/auth/body block reused across requests, or a whole section imported from another file) now resolve when running headlessly — previously only the Voiden app resolved these (built on `window.electron`, React Query, and a live editor), so a request that only got its headers/auth/body from an imported block silently sent without them when run via `voiden-runner` or `voiden-mcp` — no error, just an empty header set. `@voiden/executors` bumped to `0.1.8`, which adds the resolver (`resolveLinkedBlocks`/`resolveLinkedFiles`); `originalFile` paths resolve against a new `projectRoot` (matching the Tool block's own `requestFilePath` convention — the `run` command defaults it to `process.cwd()`, `mcp`/`tool` commands pass their existing project directory through).
- Multipart file uploads (`multipart-table`, including `fileLink`/file attachments) and raw binary request bodies (`restFile`) are now supported when running headlessly — previously unsupported outright rather than just import-broken, even though the network layer (`@voiden/executors`' `secureRequest.ts`) already fully handled multipart `FormData` and binary uploads. Fixed upstream in `plugin-voiden-rest-api`'s `runner.ts` (now reuses the app's own `requestBuilder.ts` body-building logic instead of the headless parser only ever handling json/xml/yml bodies), re-bundled here.

## v2.3.0-beta.8 - 2026-08-11

### Fixed
- `voiden-mcp-tool`'s `planServedTools()` now resolves the project's `.voiden/env-public.yaml`/`env-private.yaml` before running verification, not just before registering an already-served tool's real calls — previously only `registerServedTools()` applied that merge, so a tool whose own request or verify-target request needed a variable that already lives in the project's env file (but wasn't separately handed to the headless process's own env, e.g. via `.mcp.json`'s `env` block) would fail verification and get wrongly withdrawn, even though calling it afterward would have resolved fine. Same class of gap as beta.6's `source: environment` fix, this time for the general env merge rather than declared toolparams. Fixed upstream in `plugin-voiden-mcp-tool`'s `toolCapability.ts`, re-bundled here.

## v2.3.0-beta.7 - 2026-08-11

### Fixed
- `mcp install`/`mcp uninstall` no longer corrupt `~/.codex/config.toml` — the section-matching regex stopped at the first `[` it saw, which was the `args = [...]` array inside the `[mcp_servers.voiden-mcp]` table itself, so it never consumed that line. A re-install left the old `args` array orphaned as a dangling, unparseable line; an uninstall left it behind entirely, breaking the file for Codex on next launch. Bumps `@voiden/executors` to `0.1.6` for the underlying fix.

## v2.3.0-beta.6 - 2026-08-07

### Added
- `source: environment` toolparams can now pin their own `envProfile`/`envName`, resolving that exact profile/environment regardless of how many the project has — previously this only ever auto-resolved when the project had exactly one environment, and silently resolved nothing otherwise. Params without either field keep the old single-environment auto-detect behavior, so existing tools need no changes.

### Fixed
- A tool's verification requests now see the same environment-resolved values a real agent call would — `source: environment` params were previously only resolved for actual tool calls, never for verification, so any tool using one would always fail verification (and get withdrawn) even though the tool itself worked fine when called directly.

## v2.3.0-beta.5 - 2026-08-06

### Fixed
- `run_request`/served `/tool` results now report the actually-sent
  `requestHeaders`/`requestBody` (post `{{...}}` substitution) instead of
  the raw, pre-substitution block text — bumps `@voiden/executors` to
  `0.1.5` for the underlying pipeline executor fix. Previously, whenever a
  header or body value contained a template placeholder, the result always
  echoed back the literal `{{token}}` text regardless of whether it actually
  resolved correctly — the request sent was always right, only what got
  reported about it was wrong. Affects every caller of the shared pipeline
  executor, not just `/tool`-served requests.

## v2.3.0-beta.4 - 2026-08-06

### Fixed
- A served `/tool`'s `source: environment` param now actually resolves from
  the project's `.voiden/env-public.yaml` / `.voiden/env-private.yaml` files
  (private overrides public), not just the bare `@voiden/mcp-server` process's
  own OS environment. Deliberately simplified vs. the app's full environment
  system — no profiles, no hierarchical/child environments, no "active
  environment" selection (nothing to select from headlessly) — only resolves
  when a project has exactly one environment defined; ambiguous otherwise.

## v2.3.0-beta.3 - 2026-08-06

### Fixed
- A verify entry (or a tool's own home section) targeting a file with no
  `request-separator` blocks — i.e. a file that's just one request, with no
  real "sections" to disambiguate between — no longer requires its
  `sectionLabel` to exactly match anything. Previously an unlabeled first
  section's real label (`undefined`, from `parseVoidFileSections()`) never
  matched a saved label like `"Request 1"`, so any tool verifying against
  such a file was incorrectly excluded as `missing-section` even though the
  target was unambiguous. `runVoidFile()`, and both the headless and
  Electron-app tool-capability implementations, now treat a single-section
  file as always resolving to its one request regardless of what
  `sectionLabel` (or none) was given.

## v2.3.0-beta.2 - 2026-08-06

Published out of lockstep with the desktop app (still `2.3.0-beta.1`) — this
is an early test release of the `/tool` MCP-serving work below, ahead of the
next full app release.

### Added
- `voiden-runner tool list` / `voiden-runner tool verify` — discovers `/tool` blocks (the `voiden-mcp-tool` plugin) project-wide and runs their verification requests, reporting `verified`/`unverified`/`failing` per tool. `--cadence` filters which verify entries run; `--json` for machine-readable output; `--write` (opt-in) records the last-computed status back into each `/tool` block. Structural problems (unbound/unresolved placeholders, a verify entry pointing at a missing section, duplicate tool names, a read-only tool on a mutating request) exclude a tool from the report entirely, reported distinctly from a verification failure.
- `voiden-runner mcp serve [path]` — serves the project as a live MCP server: the same `list_void_files`/`list_requests`/`run_request`/`write_result` tools `@voiden/mcp-server` exposes, plus declared `/tool` capabilities that pass verification. Defaults to stdio; `--http [--port <n>] [--host <addr>]` serves streamable-HTTP instead, bound to `127.0.0.1` only unless `--host` explicitly opts into wider exposure. `--check` prints served/withdrawn/degraded/excluded without starting a live server.
- New public exports (`discoverTools`, `validateTools`, `verifyTools`, `buildMcpServer`, `registerFixedTools`, `registerDynamicTools`, `planServedTools`, and their types) — the same functions `@voiden/mcp-server` now imports rather than maintaining its own copy of this logic.

## v2.2.0 - 2026-07-23

### Added
- Deterministic exit codes for `run`: `0` success, `1` one or more requests failed (assertions/errors, or `--bail`/`--fail-on-error` — unchanged from prior releases), `2` the runner could not execute the run at all (bad CLI args, missing files, missing plugins, invalid env). Previously every non-success path exited `1`, so CI couldn't tell "the API broke" from "the pipeline is misconfigured." See [CI/CD Integration](https://docs.voiden.md/docs/developer-tools/voiden-runner/ci-cd) for the full table.
- `schemaVersion` field on the `--json` and `--output-json` payloads for `run` and `report generate` — a stable, versioned contract for tooling that parses runner output. Currently `"1"`.

## v2.1.1 - 2026-06-25

### Fixed
- A 0-byte file left behind by a failed or interrupted plugin runner download is no longer treated as an installed runner — `hasCoreRunner`/`hasCommunityRunner` now check file size, so the loader falls back to the bundled copy (or re-downloads) instead of importing an empty module
- Bundled runner assets (`bundled-runners/**`) are now included in the published npm package — `plugin install`/`plugin update` for bundled core plugins no longer requires a network download on a fresh install

## v2.1.0 - 2026-06-24

First release published under the `@voiden/runner` name and versioned in lockstep with the desktop app (previously `0.1.0-beta.x`).

### Fixed
- Set-cookie capture in runtime variables no longer lags one request behind — `byPath` can now navigate `set-cookie.<name>.value`, duplicate `set-cookie` headers are preserved instead of being collapsed, and variable capture now runs before post-request hooks so scripts see the current response's values
- Restored plugin registry modules (`registryCache.ts`, `updateCheck.ts`) that had gone missing from the package, breaking `plugin list`/`plugin update`
- Dropped a stale `@voiden/core-extensions` build dependency that no longer exists in the reworked plugin architecture
- Fixed `npm publish` metadata so the package publishes correctly under the `@voiden` npm scope
