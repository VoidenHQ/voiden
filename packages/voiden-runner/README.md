# @voiden/runner

Headless CLI runner for [Voiden](https://voiden.app) — execute `.void` files
outside the app, in terminals, and CI/CD pipelines.

`.void` files are created and edited inside the **Voiden desktop app**.
This package runs them anywhere Node.js ≥ 18 is available: local terminals,
GitHub Actions, GitLab CI, Docker, and more.

---

## Table of contents

- [Installation](#installation)
- [Quick start](#quick-start)
- [Commands](#commands)
  - [run](#run)
  - [session](#session)
  - [report](#report)
  - [plugin](#plugin)
  - [export openapi](#export-openapi)
- [Environment variables](#environment-variables)
- [Runtime variables](#runtime-variables)
- [Data-driven runs](#data-driven-runs)
- [Sessions & Persistence](#sessions--persistence)
- [Plugins](#plugins)
  - [voiden-scripting](#voiden-scripting)
  - [simple-assertions](#simple-assertions)
  - [voiden-faker](#voiden-faker)
  - [voiden-advanced-auth](#voiden-advanced-auth)
  - [voiden-graphql](#voiden-graphql)
- [Output formats](#output-formats)
- [Reports — CSV, JUnit, HTML, JSON, and email](#reports--csv-junit-html-json-and-email)
- [Exit codes](#exit-codes)
- [CI/CD](#cicd)
- [Supported protocols](#supported-protocols)

---

## Installation

```bash
npm install -g @voiden/runner
```

Requires Node.js 18 or later.

---

## Quick start

```bash
# Run a single file
voiden-runner run auth.void

# Run an entire folder recursively
voiden-runner run ./requests/

# With environment variable substitution
voiden-runner run ./requests/ --env .env.staging

# Stop on first failure (CI-friendly)
voiden-runner run ./tests/ --env .env.ci --stop-on-failure

# Run every file once per row of a data file
voiden-runner run ./tests/ --env .env.ci --data users.csv

# Send an email report (no attachment required — HTML includes all details)
voiden-runner run ./tests/ \
  --env .env.staging \
  --mail-to team@company.com

# Send with both CSV and JSON attached
voiden-runner run ./tests/ \
  --env .env.staging \
  --csv ./results/report.csv \
  --output-json ./results/report.json \
  --mail-to team@company.com
```

---

## Commands

### `run`

```
voiden-runner run <paths...> [options]
```

`<paths...>` accepts any mix of files, directories (recursive), and glob patterns.

**Options**

| Flag | Description |
|---|---|
| `-e, --env <path>` | Standard `.env` file (`KEY=VALUE`) — merged on top of system env |
| `--env-var <k=v>` | Individual environment variable override (can be used multiple times) |
| `--data <file>` | Run every file once per row of a `.csv`, `.json` or `.yaml` data file, with that row's columns available as `{{data.<column>}}` — see [Data-driven runs](#data-driven-runs) |
| `--bail` | Stop on first failure, exit 1 |
| `--stop-on-failure` | Alias for `--bail` (shell `set -e` friendly) |
| `--fail-on-error` | Run all files first, then exit 1 if any failed |
| `--show-req` | Print sent request headers and body for each request |
| `--show-res` | Print response headers and body for each request |
| `--verbose` | Print script logs, plugin messages, and section dividers |
| `--json` | Output results as JSON to stdout instead of the normal colored output — useful for piping to other tools in CI |
| `--no-session` | Completely stateless run — no variables are loaded from disk, shared between files, or saved |
| `--output-json <file>` | Write the full result object to a JSON file (also attached to email if `--mail` is used) |
| `--csv <path>` | Export full report to a CSV file. Use `.` for the current directory (auto-generates filename) |
| `--junit <path>` | Export a JUnit XML report (one `<testsuite>` per file; no headers or bodies). Use `.` for the current directory (auto-generates filename) |
| `--html <path>` | Export a standalone HTML report (same layout as the email report; includes headers and bodies). Use `.` for the current directory (auto-generates filename) |
| `--mail` | Send HTML report to the address in `VOIDEN_MAIL_TO` env |
| `--mail-to <address>` | Send HTML report to this email address |
| `--mail-from <address>` | Sender address (default: `VOIDEN_MAIL_FROM` env) |
| `--mail-subject <text>` | Email subject (default: `VOIDEN_MAIL_SUBJECT` env or auto-summary) |
| `--smtp-host <host>` | SMTP server host (default: `VOIDEN_SMTP_HOST` env) |
| `--smtp-port <port>` | SMTP server port (default: `VOIDEN_SMTP_PORT` env) |
| `--smtp-secure` | Use TLS for SMTP (default: `VOIDEN_SMTP_SECURE` env) |
| `--smtp-user <user>` | SMTP username (default: `VOIDEN_SMTP_USER` env) |
| `--smtp-pass <pass>` | SMTP password (default: `VOIDEN_SMTP_PASS` env) |

### `session`

```
voiden-runner session status
voiden-runner session vars
voiden-runner session clear
```

`status` shows counts of stored variables and results. `vars` lists all currently
stored runtime variables and their values. `clear` wipes all session
state (results and runtime variables).

### `report`

```
voiden-runner report generate [options]
voiden-runner report clear
```

`generate` (alias `gen`) creates a combined report from all accumulated results
in the current session. `clear` wipes the results history only (runtime
variables are preserved).

**`report generate` options**

| Flag | Description |
|---|---|
| `-e, --env <path>` | `.env` file for SMTP configuration |
| `--csv <path>` | Export session results to a CSV file |
| `--junit <path>` | Export session results as a JUnit XML report (one `<testsuite>` per file; no headers or bodies) |
| `--html <path>` | Export session results as a standalone HTML report (includes headers and bodies) |
| `--output-json <file>` | Write session results to a JSON file (also attached to email if `--mail` is used) |
| `--mail` | Send HTML report to `VOIDEN_MAIL_TO` (attaches `--csv` and/or `--output-json` if provided) |
| `--mail-to <address>` | Send HTML report to this address |
| `--mail-from <address>` | Sender address |
| `--mail-subject <text>` | Email subject line |
| `--smtp-*` | All SMTP flags listed above |

### `plugin`

```
voiden-runner plugin install [names...] [--all]
voiden-runner plugin uninstall <name>
voiden-runner plugin enable  [name] [--all]
voiden-runner plugin disable [name] [--all]
voiden-runner plugin list
```

Plugin state is persisted to `~/.voiden/plugins.json` and survives across sessions.
Core plugins are **enabled by default** but can be disabled individually or all at once.
Community plugins must be installed before they can be enabled.

**`install` Options**

| Flag | Description |
|---|---|
| `--all` | Install all core plugins (makes them explicit in the store). Community plugins must be installed by name. |

**`enable` Options**

| Flag | Description |
|---|---|
| `--all` | Re-enable all disabled plugins (core and community). |

**`disable` Options**

| Flag | Description |
|---|---|
| `--all` | Disable all plugins (core and community). |

### `export openapi`

```
voiden-runner export openapi [path] [-o <file>] [--format yaml|json] [--title <title>] [--api-version <version>]
```

Builds an OpenAPI 3.1 spec from every `.void` file under `path` (default: the current folder). Each REST request becomes an operation:

- the URL's host, or a leading `{{variable}}` such as `{{baseUrl}}`, becomes a server; `{{name}}` in the path becomes a `{name}` path parameter
- path, query and header tables become parameters (disabled rows are left out)
- `json_body`, `xml_body`, multipart and form tables become the request body, with a schema inferred from the JSON example
- bearer, basic, API key and OAuth 2 auth blocks become security schemes
- saved `response` blocks become example responses
- the top-level folder becomes the operation's tag

Linked blocks are resolved the same way `run` resolves them. Requests OpenAPI can't express (WebSocket, gRPC, a path and method already exported by another file) are skipped with a warning on stderr, so `voiden-runner export openapi > openapi.yaml` stays a clean spec.

| Flag | Description |
|---|---|
| `-o, --output <file>` | Write the spec to a file instead of stdout. A `.json` file name selects JSON. |
| `-f, --format <format>` | `yaml` (default) or `json` |
| `--title <title>` | `info.title` (default: `Voiden API`) |
| `--api-version <version>` | `info.version` (default: `1.0.0`) |
| `--project-root <dir>` | Root that linked blocks resolve against (default: the exported folder) |

---

## Environment variables

Use `{{KEY}}` anywhere in a `.void` file — URL, headers, query params, body,
assertion expected values.

### Sources (lowest → highest priority)

1. **System environment** — `process.env`, including CI/CD platform variables
   (GitHub Actions secrets, GitLab CI variables, etc.) — always available, no
   flag needed
2. **`--env` file** — standard `.env` file, overrides system variables
3. **`--env-var` overrides** — per-run inline overrides, highest priority

### `--env` file format

Standard `KEY=VALUE` format only — one variable per line:

```env
# .env.staging
BASE_URL=https://staging.api.example.com
API_KEY=sk-staging-abc123
USER_ID=42
```

```bash
voiden-runner run ./requests/ --env .env.staging
```

### CI/CD — no `--env` file needed

CI/CD platform variables are injected into `process.env` automatically and are
available as `{{KEY}}` without any `--env` file:

```yaml
# GitHub Actions
- run: voiden-runner run tests/
  env:
    BASE_URL: ${{ vars.BASE_URL }}       # → {{BASE_URL}}
    API_KEY:  ${{ secrets.API_KEY }}     # → {{API_KEY}}

# GitLab CI — CI_* variables available automatically
api-tests:
  script: voiden-runner run tests/      # {{CI_COMMIT_SHA}}, {{API_KEY}} etc. just work
```

Available inside scripts as `voiden.env.get('KEY')`.

---

## Runtime variables

Runtime variables let requests **chain** — a value extracted from one response
becomes available in the next request as `{{process.KEY}}`.

### How it works

1. Add a **runtime-variables block** to a `.void` file (use `/runtime-variables`
   slash command in the Voiden app).
2. Each row maps a **variable name** to a **capture expression** — a
   `{{$res.xxx}}` or `{{$req.xxx}}` path into the request or response.
3. After the request completes, the runner evaluates every enabled row and
   stores the captured values **in memory** for the rest of the run.
4. In any subsequent request (same file or later files), use `{{process.KEY}}`
   to substitute the captured value.

### Capture expression syntax

| Expression | Captures |
|---|---|
| `{{$res.body.access_token}}` | JSON field from response body |
| `{{$res.body.data.items[0].id}}` | Nested path with array index |
| `{{$res.headers.X-Request-Id}}` | Response header |
| `{{$res.status}}` | HTTP status code |
| `{{$res.statusText}}` | HTTP status text |
| `{{$res.time}}` | Response time in ms |
| `{{$req.headers.Authorization}}` | Header from the sent request |
| `{{$req.url}}` | Final URL (after variable substitution) |

### Substitution syntax

Use `{{process.KEY}}` in URLs, headers, query params, body, and path params:

```
GET {{process.baseUrl}}/users/{{process.userId}}
Authorization: Bearer {{process.token}}
```

### Script access

Inside pre-request and post-response scripts:

```javascript
// Read a runtime variable
const token = voiden.variables.get('token')

// Write a runtime variable (available to all subsequent requests in this run)
voiden.variables.set('token', voiden.response.body.access_token)
```

### Persistence

By default, runtime variables are **persisted to disk** at `~/.voiden/.process.env.json`.
This allows you to share state across multiple `voiden-runner` commands.

- **To run completely stateless**, use the `--no-session` flag — no variables are loaded from disk, no variables flow between files, and nothing is saved after the run.
- **To clear variables**, use `voiden-runner session clear`.

The `.void` files themselves are never modified. This ensures that your source
files remain clean while still allowing for stateful execution chains.

### Example — auth chain

**1. `login.void`** — POST /auth/login

```
runtime-variables block:
  token  →  {{$res.body.access_token}}
  userId →  {{$res.body.user.id}}
```

**2. `get-profile.void`** — GET /users/{{process.userId}}

```
Authorization: Bearer {{process.token}}
```

Run them in order:

```bash
voiden-runner run login.void get-profile.void --env .env
```

The `token` and `userId` captured from `login.void` are automatically available
in `get-profile.void`.

---

## Data-driven runs

A data-driven run repeats requests once per row of a data file (`.csv`,
`.json` or `.yaml`). Each row's columns are read as `{{data.<column>}}` in
URLs, headers, query params, bodies and auth.

### The `data` block

The usual way is a `data` block in the `.void` file (type `/data` in the app
and attach the file with `@`). `run` picks it up with no extra flag: every
request in that file runs once per row, row by row, the same as **Run All** in
the app. Files without a data block run once.

```void
---
type: data
attrs:
  uid: …
  source: data/users.csv   # relative to the project root (the directory you run from)
  previewRow: 1            # the row a single Send uses in the app
---
```

```bash
voiden-runner run ./tests/ --env .env.ci
```

### `--data` as an override

`--data <file>` replaces every file's own data block for that run, for example
to run the same files against a staging data set in CI. Every `.void` file
runs for row 1, then every file runs again for row 2, and so on.

```bash
voiden-runner run login.void get-profile.void --env .env.ci --data users.csv
```

```
POST {{baseUrl}}/login
{ "username": "{{data.username}}", "password": "{{data.password}}" }
```

### CSV

The first line names the columns; every later line is one iteration.

```csv
name,username,password
Alice,alice,s3cret
Bob,bob,"pa,ss"
```

Standard CSV quoting applies: wrap a value in double quotes to include commas,
line breaks or quotes (written twice, `""`). Blank lines, and lines whose
values are all empty, are skipped. Every row must have as many values as the
header has columns.

A column called `name` (in any letter case) or `__name__` labels the row in
the output: in the terminal and in the test names of the JUnit report. A `name` column is still a value too (`{{data.name}}`), while
`__name__` is only a label, for when the label shouldn't be sent.

### JSON

An array with one object per iteration:

```json
[
  { "name": "Alice", "username": "alice", "userId": 1, "active": true },
  { "name": "Bob", "variables": { "username": "bob", "userId": 2, "active": false } },
  { "name": "Carol", "enabled": false, "username": "carol", "userId": 3 }
]
```

- `name` (or `__name__`) labels the row, as in CSV; `name` is also a value
  unless the row keeps its values under `variables`.
- A row shaped `{ "name", "variables": { … } }` takes its values from
  `variables`.
- A row with `"enabled": false` is skipped.
- Values that aren't strings are written as JSON, so `{{data.userId}}`
  becomes `1` and `{{data.active}}` becomes `true`.

### YAML

A `.yaml` or `.yml` file holds the same list as JSON, with the same rules:

```yaml
- name: Alice
  username: alice
  userId: 1
- name: Bob
  variables:
    username: bob
    userId: 2
```

### Reading the row in scripts

Pre-request and post-response scripts can read the current row through
`voiden.iteration` (needs the `voiden-scripting` plugin 1.3.0 or later):

```js
const { index, total, name, data } = voiden.iteration; // 1-based index
voiden.request.url += `?user=${data.username}`;
voiden.log(`row ${index}/${total}`);
```

Python gets `voiden.iteration.index / .total / .name / .data` and shell gets
`voiden.iteration.index`, `.total`, `.name` and `voiden.iteration.get <column>`
(also `VOIDEN_ITERATION_INDEX`, `_TOTAL` and `_NAME`). Values are strings, and
`name` is missing when the row has none. Without a data run `voiden.iteration`
is `undefined` (`None` in Python), so shared scripts keep working. It is
read-only, and requests sent with `voiden.sendRequest()` don't get the row.

### How it runs

- Row values are only read as `{{data.<column>}}`. They never change the
  environment, so `{{KEY}}`, `--env`, `--profile` and `--env-var` work exactly
  as they do without `--data`.
- A `{{data.<column>}}` the row doesn't have is reported as an unresolved
  variable, and the request isn't sent.
- Values are substituted as-is. Inside a JSON body, quote string values
  yourself (`"username": "{{data.username}}"`).
- Runtime variables captured in one iteration (`{{process.KEY}}`) are still
  set in the next, the same way they carry over from file to file. With
  `--no-session`, nothing carries over.
- `--bail` / `--stop-on-failure` stops the whole run, including the
  iterations that haven't started.
- An iteration passes when every request in it succeeded.

### Output

The terminal output groups results under `Iteration 1/3`, `Iteration 2/3`, …
headings, followed by the row's label when it has one (`Iteration 1/3 · Alice`),
and the summary adds a line counting passed and failed iterations:

```
────────────────────────────────────────────────────────────────
  Summary  6 requests  ·  5 passed  ·  1 failed  ·  842ms total
           3 iterations  ·  2 passed  ·  1 failed
────────────────────────────────────────────────────────────────
```

In `--json` / `--output-json` output each request has an `iteration` field
(the 1-based row number) and `summary.iterations` holds
`{ "total", "passed", "failed" }`. CSV reports get an `Iteration` column and
email reports show the iteration on each request. Results saved to the
session keep their iteration, so `report generate` shows it too.

---

## Inherited settings

Ancestor folders can hold a `.voiden-inherited.void` file with shared blocks —
headers, a query table, auth, options, cookies and other configuration — that
every `.void` file below it inherits. `voiden-runner` applies them with the
same rules as the Voiden app:

- The closest folder with a block type wins.
- A block type already present in the request file is never overridden by an
  inherited one — the request file wins completely.
- An auth block set to `inherit` or `none` uses the nearest inherited auth
  block instead.
- Request separators and linked block/file pointers are not inherited.

Inherited files are not run as requests when a directory is scanned.

```text
workspace/
  .voiden-inherited.void      # shared by every request in the workspace
  api/
    .voiden-inherited.void    # overrides the workspace one for api/ requests
    users/
      get-user.void
```

The app's default `.gitignore` excludes `.voiden-inherited.void` because it
often holds local values. For a CI run that should use inherited settings,
make sure the file is present in the checkout: force-add it once
(`git add -f .voiden-inherited.void`), or add `!.voiden-inherited.void` after
the ignore line in `.gitignore` so it can be committed normally. Once tracked,
the ignore rule no longer excludes it; alternatively copy the file into the
CI workspace before running.

---

## Sessions & Persistence

By default, `voiden-runner` operates in a **stateful session**. This means it
persists captured runtime variables and run results across multiple command
invocations until you explicitly clear them.

### 1. Persistent State
Captured variables stay active until you clear the session. This is ideal for
multi-step workflows:

```bash
voiden-runner run login.void        # captures token
voiden-runner run get-profile.void  # uses {{process.token}} automatically
```

### 2. Accumulated Results & Reporting

Every time you call `run`, the results are appended to a session results file.
This allows you to generate a single report for a series of separate runs.

```bash
voiden-runner run login.void
voiden-runner run users.void
voiden-runner run posts.void

# Generate a combined CSV report for all 3 runs
voiden-runner report generate --csv ./session-report.csv

# Email the combined report
voiden-runner report generate --mail-to qa@company.com

# Email with both CSV and JSON attached
voiden-runner report generate \
  --csv ./session-report.csv \
  --output-json ./session-report.json \
  --mail-to qa@company.com
```

### 3. Stateless runs

Use `--no-session` to run completely isolated — no state is loaded from disk,
no variables flow between files within the run, and nothing is saved after:

```bash
# Each file is fully isolated — no vars from disk, no cross-file var sharing
voiden-runner run ./tests/ --no-session
```

### Managing the Session

```bash
# See how many variables and results are stored
voiden-runner session status

# List all persisted runtime variables and their values
voiden-runner session vars

# Wipe everything (results and runtime variables)
voiden-runner session clear
```

---

## Plugins

All core plugins are **enabled by default** — no `plugin install` step is needed.
They can be disabled individually (`plugin disable <name>`) or all at once (`plugin disable --all`).
The `plugin install` command is only required for community plugins.

### `voiden-scripting`

Executes **pre-request** (`pre_script`) and **post-response** (`post_script`)
scripts embedded in the `.void` file.

**Languages supported in the runner:**

| Language | How it runs |
|---|---|
| JavaScript | In-process `AsyncFunction` — zero overhead |
| Python | `python3` subprocess (detected at startup; clear error if missing) |
| Shell (bash) | `bash` subprocess with temp file isolation |

**voiden API inside scripts**

| Property / Method | Description |
|---|---|
| `voiden.request.url` | Request URL (read/write in pre-script) |
| `voiden.request.method` | HTTP method (read/write in pre-script) |
| `voiden.request.headers` | Headers array `[{key, value}]` (read/write) |
| `voiden.request.body` | Request body string (read/write) |
| `voiden.request.queryParams` | Query params array (read/write) |
| `voiden.request.pathParams` | Path params array (read/write) |
| `voiden.response` | Response object (post-script only) |
| `voiden.response.status` | HTTP status code |
| `voiden.response.body` | Parsed response body |
| `voiden.response.headers` | Response headers `{key: value}` |
| `voiden.env.get('KEY')` | Read from `--env` file |
| `voiden.variables.get('KEY')` | Read a runtime variable |
| `voiden.variables.set('KEY', val)` | Write a runtime variable (available to next request) |
| `voiden.assert(actual, op, expected, msg?)` | Emit a pass/fail assertion |
| `voiden.log(level?, ...args)` | Emit a log line (`--verbose` to see them) |
| `voiden.cancel()` | Cancel the request from a pre-script |

**Assertion operators:** `==` `===` `!=` `!==` `>` `>=` `<` `<=`
`contains` `includes` `matches` (regex) `truthy` `falsy`
`eq` `neq` `gte` `lte` `greater` `less`

**Example — pre-script adds a timestamp header:**

```javascript
voiden.request.headers.push({ key: 'X-Run-Ts', value: String(Date.now()), enabled: true })
voiden.log('info', 'Added X-Run-Ts')
```

**Example — post-script asserts and captures a token:**

```javascript
const body = voiden.response.body
voiden.assert(voiden.response.status, '==', 200, 'status is 200')
voiden.assert(body.access_token, 'truthy', null, 'token present')
voiden.variables.set('token', body.access_token)
```

---

### `simple-assertions`

Evaluates assertion rows from an `assertions-table` block against the response.

**Field path syntax** (the `field` column):

| Path | Resolves to |
|---|---|
| `status` | HTTP status code |
| `statusText` | HTTP status text |
| `responseTime` | Response time in ms |
| `header.<Name>` | A response header value |
| `body.data.id` | JSON path into the parsed body |
| `body.items[0].name` | Array index access |

**Operators:** `equals` `notEquals` `contains` `notContains` `startsWith`
`endsWith` `greaterThan` `lessThan` `gte` `lte` `isEmpty` `isNotEmpty`
`isNull` `isNotNull` `matches` `exists` `notExists`

Assertion results appear under the request result line and in CSV/email reports.

---

### `voiden-faker`

Replaces `{{$faker.category.method(args)}}` patterns before the request is sent.

```
{{$faker.person.firstName()}}
{{$faker.internet.email()}}
{{$faker.string.uuid()}}
{{$faker.number.int({"min":1,"max":100})}}
```

---

### `voiden-advanced-auth`

Reads the `auth` block and injects authentication into the request.

**Auth types in the runner:** `bearer` `basic` `apiKey` (header or query)

OAuth 2.0, OAuth 1.0, AWS SigV4, Digest, NTLM — require the desktop app and
emit a warning when encountered in the runner.

`{{KEY}}` patterns in token/key/value fields are resolved from system env and the `--env` file.

---

### `voiden-graphql`

Rewrites `gqlquery` + `gqlvariables` blocks as a standard GraphQL-over-HTTP
POST (`Content-Type: application/json`, body `{query, variables}`).

---

## Output formats

### Default (human-readable)

```
  voiden-runner · 3 files · 5 plugins active
────────────────────────────────────────────────────────────────

[1/3] auth.void
  ✓  REST POST  https://api.example.com/auth  200 OK  342ms  1.2KB

[2/3] users.void
  ✓  REST GET   https://api.example.com/users  200 OK  128ms
       assertions: 3 passed
       ✓  status is 200
       ✓  body has items
       ✓  items count > 0

[3/3] delete-missing.void
  ✗  REST DELETE  https://api.example.com/users/999  404 Not Found  89ms
       assertions: 1 passed · 1 failed
       ✗  status is 200  (got 404, expected == 200)

────────────────────────────────────────────────────────────────
  Summary  3 requests  ·  2 passed  ·  1 failed  ·  559ms total
────────────────────────────────────────────────────────────────
```

### `--json`

Outputs results as JSON to stdout instead of the normal colored output. The terminal
output is completely replaced by the JSON — useful for piping directly to another tool.

```json
{
  "summary": { "total": 3, "passed": 2, "failed": 1, "totalDurationMs": 559, "activePlugins": ["..."] },
  "requests": [
    {
      "file": "/path/to/auth.void",
      "protocol": "rest", "method": "POST", "url": "...",
      "success": true, "status": 200, "durationMs": 342,
      "requestHeaders": { "Content-Type": "application/json" },
      "requestBody": "{\"email\":\"...\"}",
      "responseHeaders": { "content-type": "application/json" },
      "body": "{\"access_token\":\"...\"}",
      "reportEntries": []
    }
  ]
}
```

### `--output-json <file>`

Writes the same JSON structure to a file. Unlike `--json`, normal terminal output
is preserved. If `--mail` is also used, the JSON file is attached to the email.

```bash
# Save results to file — terminal output still shows normally
voiden-runner run auth.void --output-json result.json

# Combine: normal output + JSON file + email with JSON attached
voiden-runner run ./tests/ \
  --output-json results.json \
  --mail-to qa@company.com
```

### `--json` vs `--output-json`

| | `--json` | `--output-json <file>` |
|---|---|---|
| Output destination | stdout | file on disk |
| Terminal output | replaced by JSON | preserved (normal colored output) |
| Email attachment | — | yes, if `--mail` is also used |
| Use case | piping to other tools | saving to disk / attaching to email |

Both flags can be combined — the JSON goes to stdout AND to a file simultaneously.

---

## Reports — CSV, JUnit, HTML, JSON, and email

### CSV

```bash
# Write to a specific file
voiden-runner run ./tests/ --csv ./results/report.csv

# Write to the current directory (auto-generates filename: voiden-report-<timestamp>.csv)
voiden-runner run ./tests/ --csv .
```

CSV columns: `File`, `Protocol`, `Method`, `URL`, `Success`, `Status`,
`StatusText`, `DurationMs`, `SizeBytes`, `Error`, `RequestHeaders`,
`RequestBody`, `ResponseHeaders`, `ResponseBody`, `AssertionsPassed`,
`AssertionsFailed`, `AssertionDetail`

Results from a [`--data`](#data-driven-runs) run get an `Iteration` column
right after `File`.

### JUnit XML

```bash
# CI-friendly: one file per run
voiden-runner run ./tests/ --junit ./results/junit.xml

# Write to a directory (auto-generates filename: voiden-report-<timestamp>.xml)
voiden-runner run ./tests/ --junit ./results/
```

The report has one `<testsuite>` per `.void` file and one `<testcase>` per
request (`name` is `METHOD url`, plus the row's `name` in a [data-driven run](#data-driven-runs)
(`--data`, or a file with its own `data` block): `GET https://api.test/users (alice)`, or
`(iteration n)` for a row without a name. When several rows of a file have the same name, the
row number is kept too, `(admin, iteration 40)`, so you can tell which row failed. A secret that
is also in the row's name is masked as `****`. `classname` is the file, relative to the
working directory). When the request sits in a
section with a label (a request separator), the label comes first: `Login - GET https://api.test/ok`.
Each test case is exactly one of:

- **passed** — no child element
- **`<failure>`** — one or more assertions failed; the body lists each with its
  expected and actual values
- **`<error>`** — the request itself did not succeed: a network/runner error, or
  an unsuccessful response (non-2xx/3xx) that has no failed assertion to blame.
  An error takes precedence over a failure, so a test case is never counted twice.

Names are unique within a suite, because GitLab and some other tools keep only the first
test case with a given name, which could hide a failing repeat. When two requests in one file still
end up with the same name (the same method and URL with no labels, or the same label twice), the
later ones get ` #2`, ` #3`, and so on (this also covers two data rows with the same name).
A row name is shown on one line (newlines and tabs become spaces) and cut to 100 characters.
A name that is already unique is left as it is.

Request and response headers and bodies are never written to the JUnit file, so
it is safe to publish as a CI artifact; assertion values are truncated to 200
characters. The request URL (including any query string) is part of the test
name.

### HTML

```bash
voiden-runner run ./tests/ --html ./results/report.html
```

A request in a labelled section shows the label after the file name on its card, in this report
and in the `--mail` email.

Writes the same HTML report that `--mail` sends, minus the email attachment footer, to a file. Unlike
JUnit, it includes request and response headers and bodies (the same as `--csv`),
so treat it as sensitive if your requests carry credentials.

`--csv`, `--junit`, `--html` and `--output-json` can all be used in the same run.

### Email

```bash
# Send HTML report (no attachment required)
voiden-runner run ./tests/ \
  --env .env.ci \
  --mail-to qa@company.com

# Attach a CSV
voiden-runner run ./tests/ \
  --env .env.ci \
  --csv ./report.csv \
  --mail-to qa@company.com

# Attach both CSV and JSON
voiden-runner run ./tests/ \
  --env .env.ci \
  --csv ./report.csv \
  --output-json ./report.json \
  --mail-to qa@company.com
```

The HTML email is styled using the Voiden dark theme and includes:

- **Summary stats** — passed, failed, total, and total duration at a glance
- **Failed section** — all failed requests listed first, each with a red indicator
- **Passed section** — all passed requests listed after
- **Per-request cards** — each card shows method, URL, status code, and duration
- **▸ Request & Response dropdown** — expand any card to see the full request headers/body and response headers/body
- **Assertion results** — pass/fail per assertion shown inline on each card
- **Attachments** — CSV and/or JSON attached when `--csv` or `--output-json` is provided

**SMTP Configuration**

SMTP and mail settings are read from your `.env` file (passed via `--env`) or
the system environment.

| Variable | Description |
|---|---|
| `VOIDEN_MAIL_TO` | Default recipient address (used when `--mail` is passed without `--mail-to`) |
| `VOIDEN_MAIL_FROM` | Default sender address |
| `VOIDEN_MAIL_SUBJECT` | Default email subject |
| `VOIDEN_SMTP_HOST` | **Required** for email. SMTP server hostname (e.g. `smtp.gmail.com`) |
| `VOIDEN_SMTP_PORT` | SMTP port. Defaults to `587` (or `465` if secure) |
| `VOIDEN_SMTP_SECURE` | Set to `true` to use TLS/SSL (port 465) |
| `VOIDEN_SMTP_USER` | SMTP login username |
| `VOIDEN_SMTP_PASS` | SMTP login password |

---

## Exit codes

| Code | Condition |
|---|---|
| `0` | Run completed — unless `--fail-on-error` or `--bail`/`--stop-on-failure` is set |
| `1` | Any request failed and `--fail-on-error`, `--bail`, or `--stop-on-failure` is set |
| `1` | Usage error (bad flag, no files found, missing SMTP config, etc.) |

When exiting with code `1` due to failures, a final message is printed:

```
  ✗  Run failed — 3 requests failed. Exiting with code 1.
     (use this exit code in your shell script to abort on failure)
```

This exit code works universally — bash (`$?`), PowerShell (`$LASTEXITCODE`),
`set -e`, `&&`/`||` chains, GitHub Actions, GitLab CI, Jenkins, CircleCI, and
any other CI/CD system.

---

## CI/CD

Works on every CI/CD platform that supports Node.js — GitHub Actions, GitLab CI,
CircleCI, Jenkins, Azure Pipelines, Bitbucket Pipelines, and more. Install once,
run anywhere:

```bash
npm install -g @voiden/runner   # bash / macOS / Linux
npm install -g @voiden/runner   # PowerShell / Windows cmd — identical
```

**Windows (cmd.exe / PowerShell)**

```batch
:: cmd.exe
voiden-runner run tests\ --env .env.ci --stop-on-failure
if %ERRORLEVEL% neq 0 exit /b 1
```

```powershell
# PowerShell
voiden-runner run tests/ --env .env.ci --stop-on-failure
if ($LASTEXITCODE -ne 0) { exit 1 }
```

### GitHub Actions

```yaml
jobs:
  api-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '20' }

      - run: npm install -g @voiden/runner

      - name: Write env
        run: |
          echo "BASE_URL=${{ secrets.BASE_URL }}" >> .env.ci
          echo "API_KEY=${{ secrets.API_KEY }}"   >> .env.ci

      - name: Run tests
        run: |
          voiden-runner run ./tests/ \
            --env .env.ci \
            --stop-on-failure \
            --output-json results.json

      - uses: actions/upload-artifact@v4
        if: always()
        with: { name: api-test-results, path: results.json }
```

### GitLab CI

```yaml
api-tests:
  image: node:20
  script:
    - npm install -g @voiden/runner
    - echo "BASE_URL=$BASE_URL" >> .env.ci
    - echo "API_KEY=$API_KEY"   >> .env.ci
    - voiden-runner run ./tests/ --env .env.ci --stop-on-failure
```

### With scripting enabled

If your `.void` files use `voiden-scripting` blocks and you trust the content:

```bash
# JavaScript only (no Python/Shell risk)
voiden-runner run ./tests/ --env .env.ci --stop-on-failure

# With Python — ensure python3 is available in the runner image
# python3 --version   →  Python 3.x.x
voiden-runner run ./tests/ --env .env.ci --stop-on-failure
```

### Request chaining in CI

Variables captured via runtime-variable blocks are shared across all files in a
single `voiden-runner run` invocation:

```bash
# login.void captures {{token}}, get-users.void uses {{process.token}}
voiden-runner run login.void get-users.void create-post.void \
  --env .env.ci \
  --stop-on-failure
```

---

## Supported protocols

| Protocol | Block types |
|---|---|
| REST (HTTP/HTTPS) | `method`, `url`, `headers-table`, `query-table`, `json_body`, … |
| WebSocket (`ws://` / `wss://`) | `socket-request`, `surl`, `smethod` |
| gRPC (`grpc://` / `grpcs://`) | `socket-request`, `proto`, `headers-table` (metadata), `json_body` (message) |
| GraphQL | `gqlquery`, `gqlvariables` |

### gRPC

A request with a proto file, a service and a method calls that method: unary, or streaming in either direction.

- **Message:** the `json_body` block, with the field names of the `.proto` file. For client and bidirectional streaming, a JSON list sends one message per item.
- **Response:** `body` is the decoded message, or a list of messages when the method streams its response. `int64` values are strings and `bytes` are base64.
- **Status:** `status` is the gRPC code, so `0` is success. Without assertions any other code fails the request; with assertions they decide, so you can expect `status` to equal `5` (`NOT_FOUND`). `headers.grpc-message` has the server's message.
- **TLS and proxy:** `--insecure`, `--proxy`, `--no-proxy`, `NODE_EXTRA_CA_CERTS` and the client certificates in `.voiden/certificates.yaml` apply. The proxy itself must be `http://`.
- **Limits:** a call stops after 5 minutes, and a stream after 100,000 messages.

Without a proto file or a method, the runner only checks that the server can be reached and labels the result `connection check only`.
