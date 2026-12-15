---
name: voiden-release
description: Use on release day for a Voiden app version (beta or stable), or when asked "what's left before we tag", "release checklist", "publish the runner/mcp". Walks the plugin registry, app tag, npm packages (executors, runner, mcp), changelog and GitHub issues in the right order, with a check after each step.
---

# Voiden release checklist

A Voiden release touches several repos and npm packages. The order matters:
doing a step early or skipping one ships an app that loads stale plugins, or a
runner that crashes on install. Work through the steps in order and run the
check after each one before moving on.

Never push, tag, publish or create a GitHub release without the user's go-ahead
for that specific step.

## 0. Before you start

- Release branch is `beta` for prereleases (`X.Y.Z-beta.N`), `main` for stable.
- `git fetch && git status` — the branch is in sync with origin, and only the
  files meant for the release are staged. Don't sweep unrelated local edits
  into a release commit.
- Changelog entries exist for this version (see [[release-changelog]]):
  `apps/ui/src/data/changelog.json` and `apps/ui/src/core/whats-new/whats-new.json`.
- `apps/electron/package.json` (and the root `package.json`, if it carries a
  version) are bumped to the release version.

## 1. Plugins: release each changed plugin

Run [[plugin-release-check]] first. For every plugin whose code changed since
the last app release:

1. Bump `plugins/<name>/package.json` once for all unreleased changes (merge
   changelog entries into one bump; don't stack micro-versions).
2. Build it (see [[plugin-development]]): `build.mjs`, plus `build-runner.mjs`
   when the registry entry has `hasRunner: true`, plus `build-main.mjs` when it
   has `mainProcess: true`.
3. Create the GitHub release in the plugin's own repo, with the same assets as
   its previous release (`gh release view --repo <owner>/<repo>` to compare),
   including `src/skill.md` when the plugin ships one.

The plugin's GitHub release tag is the source of truth. The registry only
points at it.

Check: `gh release view --repo <owner>/<repo> --json tagName,assets` shows the
new tag with every asset.

## 2. Push the plugin registry BEFORE tagging the app

Update `plugins/plugin-registry/extensions.json` (`version`, and
`voidenVersion` if the minimum app version changed) for every plugin released
in step 1, then commit and push the `plugin-registry` repo.

Why first: the app build copies the registry into
`apps/electron/src/extensions.json` (`scripts/stage-bundled-plugins.mjs`) and
labels its bundled plugins with those versions. At startup the app skips any
plugin already cached at the same version. If you tag with the old registry,
the new plugin code ships under the old version number, and anyone who already
has that version cached keeps running the old code.

Check: the registry on GitHub (`gh api repos/VoidenHQ/plugin-registry/contents/extensions.json`)
shows the new versions.

## 3. Tag the app

Push the tag `vX.Y.Z[-beta.N]` from the release branch. `release-app.yml`
builds every platform, creates a **draft** GitHub release and runs the
package-manager jobs (`release-package-managers.yml`).

Check: the workflow run is green and the draft release has assets for every
platform.

## 4. Verify the built app before publishing the draft

Install the built app and check it with a throwaway profile and a scratch
project (see [[app-live-testing]]), never your real projects:

- About / version shows the release version.
- Every changelog item works as described.
- Plugins show the new versions (Settings → Extensions). If they show the
  previous versions, step 2 was missed.
- CLI items: check them with the CLI they name. The app's bundled
  `voiden run` and the npm `@voiden/runner` have different flags (see
  [[runner-sdk-development]]).

Publish the draft only once this passes.

## 5. npm packages: executors → runner → mcp

Publish order follows the dependency chain:
`@voiden/executors` → `@voiden/runner` → `@voiden/mcp`.

- **Bump executors whenever runner uses anything new from it.** Otherwise the
  published runner gets pinned to the old executors and crashes on start with
  an error like `does not provide an export named '<newFunction>'`.
- Run `release-runner.yml` (workflow_dispatch). It publishes executors if that
  version isn't on npm yet, pins runner's executors dependency to it, then
  publishes runner. Prereleases go to the `beta` dist-tag.
- Then run `release-mcp.yml`.
- **Never run a raw `npm publish` from a package that has a `workspace:*`
  dependency** (`@voiden/mcp` → `@voiden/runner` is one). npm publishes the
  literal `workspace:*` and every install breaks. Always go through the
  workflows; they pin the real version transiently before publishing.
- Workflows pinned to Node 20 must install `npm@11`, not `npm@latest`.
  npm@latest needs Node ≥ 22 and fails the job.

Check, from an empty directory:

```bash
npm view @voiden/runner@<version> dependencies
npx -y @voiden/runner@<version> --version
npx -y @voiden/mcp@<version> --help
```

## 6. Website changelog

Mirror the changelog entry on the website (see [[release-changelog]], part 3).

## 7. GitHub issues

For each issue shipped in this release:

- Set the milestone to the release (e.g. `2.5.1`). Prereleases also get the
  `BETA only` label.
- Once the GitHub release is published (not while it's a draft), comment
  "This ticket is included in the X.Y.Z-beta release." and close the issue.
- Leave issues that only partly shipped open, without the milestone.

## 8. Follow-ups

Write down anything found during verification as new issues instead of
holding the release for pre-existing bugs.
