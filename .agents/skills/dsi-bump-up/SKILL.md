---
name: dsi-bump-up
description: "Use when the user runs /dsi-bump-up or says to bump up the version / vrelease DeepSeek Insight (DSI) — releases the repo's THREE independent packages in one ritual: bumps each package.json only when its folder changed (root dsi + releases.md, always; packages/container-base with its constant, RELEASE.md and tag; packages/telegram-bot with its RELEASE.md and tag), raises dsi's caret range when container-base goes MINOR, commits all, pushes with tags, runs the dsi-sync skill to mirror to GitHub, and prints the operator-gated publish order telegram-bot → container-base → dsi."
---
# DSI Bump Up Release (vrelease) — three independent packages

Four-point release ritual for DSI. Run the points IN ORDER — each depends on
the previous one's output. The repo ships THREE publishable packages with
INDEPENDENT versions (operator decision 2026-12-03):

| Package | Folder | Version rule | Notes file | Tag |
|---|---|---|---|---|
| `@deepseek-insight/dsi` (root) | everything outside `packages/` | next PATCH; MINOR for a feature wave (ask) | `releases.md` | `v<version>` |
| `@deepseek-insight/container-base` | `packages/container-base/` | ADR-0064 D3: MINOR features, PATCH fixes | `packages/container-base/RELEASE.md` | `container-base-v<version>` |
| `@deepseek-insight/telegram-bot` | `packages/telegram-bot/` | ADR-0093 D5: own semver, same pre-1.0 rule | `packages/telegram-bot/RELEASE.md` | `telegram-bot-v<version>` |

Goal: by the time a user types `npx @deepseek-insight/dsi@latest dsh --sync --zai --tg`
they get the NEWEST of each — root by `@latest`, container-base through the
root's caret range, telegram-bot because `--tg` installs it unpinned.

## 0. Determine the range and WHICH packages changed

- Root {prev-vrelease}: `package.json` `"version"` (wins) or the last `chore: bump version` commit. {vrelease}: next PATCH unless an explicit target or a clear feature wave (then ask: minor?).
- Work range: `git log --oneline <prev-bump-commit>..HEAD` plus uncommitted changes (`git status -s`, `git diff`). Every bullet must trace to a real commit or hunk — never invent.
- Per package, read its CURRENT version from its own `package.json`, and decide "touched?":
  - container-base: `git log --oneline <prev-bump-commit>..HEAD -- packages/container-base/` (plus uncommitted changes under it)
  - telegram-bot: `git log --oneline <prev-bump-commit>..HEAD -- packages/telegram-bot/` (plus uncommitted changes under it)
  - previous sub-package bump commits: `git log --oneline --grep='sub-package' -- packages/<name>/` tell you each package's own {prev}.
- Write the table back to the operator: package · current → next · touched yes/no. A package that did NOT change is not bumped and gets no notes.

## 1. Bump up the root version

Edit `package.json` `"version"` from {prev-vrelease} to {vrelease}.

```bash
grep -n '"version"' package.json | head -2   # verify after the edit
```

## 2. releases.md — the {vrelease} section (root, always)

Open `releases.md` (create with a `# Releases` header if missing/empty).
Add a new section ABOVE any existing sections (newest first):

```markdown
## {vrelease}

Bumped from {prev-vrelease} — <one-line theme>.

### Features
- <feature> — <what it does, file/test references>

### Bug fixes
- <bug> — <root cause, the fix, regression test name>

### Sub-packages
- container-base 0.3.4 → 0.3.5 — <one line> (published separately; picked up through the caret range)
- telegram-bot 0.1.0 → 0.1.1 — <one line> (installed by `--tg`, unpinned)
```

- PREPEND with a patch/edit anchored on the current first `## ` heading — never read the file and write it back whole (2026-12-03: a partial read truncated 926 lines of history in 635601ec; repaired in 03a1093b). After writing: `grep -c '^## '` must be old count + 1, and `git diff --stat` must show insertions only.
- Drop a heading with no entries. Bullets cover EVERYTHING after {prev-vrelease}: commits, uncommitted work, and user-visible release edits (the version bump itself is not a bullet).
- Name regression tests added with the work; the tests are the proof.
- The *Sub-packages* heading lists only the packages this run bumps (step 2.5).

## 2.5 Sub-packages — bump ONLY the ones the range touched (independent versions)

For each touched package, in this order — telegram-bot, then container-base:

**telegram-bot** (`packages/telegram-bot/`)
1. Bump `packages/telegram-bot/package.json` `version` (pre-1.0: MINOR features, PATCH fixes; an explicit operator target wins).
2. Prepend the release to `packages/telegram-bot/RELEASE.md` as `## <version>` — the FIRST `## ` heading MUST equal the new version (`tests/publish/manifest.test.ts` pins it; the 0.3.3 lesson as a test). Bullets trace to commits under `packages/telegram-bot/` only. State "publish is operator-gated" once, as the 0.1.0 entry does.
3. Gates: `pnpm --dir packages/telegram-bot test` (all green), `typecheck` (exit 0), `lint:package` (publint "All good!").
4. Tag: `git tag telegram-bot-v<version>`.

**container-base** (`packages/container-base/`)
1. Bump `packages/container-base/package.json` `version` (ADR-0064 D3: MINOR for features, PATCH for fixes; an explicit operator target wins).
2. Bump the constant `CONTAINER_BASE_VERSION` in `packages/container-base/src/index.ts` to the same version — the manifest and the runtime export must never disagree (the 0.3.3 lesson).
3. Prepend the release to `packages/container-base/RELEASE.md` under a `## <version>` heading (newest first, above the runbook's older entries; keep the OPERATOR publish runbook intact below it). Bullets trace to commits touching `packages/container-base/` only.
4. Gates from the runbook step 1: package `test`, `build:package`, `lint:package` (all must pass) before committing.
5. Tag: `git tag container-base-v<version>`.

**The range check (approach A, the one coupling).** The root depends on
`@deepseek-insight/container-base` with a caret range. A PATCH inside the
range reaches users by itself; a MINOR does not (`^0.3.4` refuses `0.4.0`).
After the container-base bump, compare its new version with
`dependencies['@deepseek-insight/container-base']` in the ROOT `package.json`:
- covered → nothing to do;
- NOT covered (a MINOR, or a range that lags for any other reason) → rewrite the
  root range to `^<new version>` in THIS release, run `pnpm install --lockfile-only`
  (or `pnpm install`) so `pnpm-lock.yaml` follows, and say so in the root
  section's Sub-packages line ("root range raised ^0.3.4 → ^0.4.0"). Never widen
  silently and never use `<1`-style ranges.
telegram-bot is NEVER a root dependency (ADR-0093 D1) — no range to check.

## 3. Commit all & push

```bash
git add -A
git -c core.pager=cat diff --cached --stat   # eyeball before committing
git commit -m "chore: bump version {prev-vrelease} -> {vrelease}" \
  -m "<short theme>; sub-packages: container-base a -> b, telegram-bot c -> d"
git push
git push --tags   # the sub-package tags ride the release
```

- ONE release commit (root bump + releases.md + every bumped sub-package's manifest, constant, notes, and the range raise). Check exit codes; report the commit hash and push result.
- If push is rejected (non-fast-forward), STOP and ask the user — never force-push.

## 4. Mirror — run the dsi-sync skill

Invoke the `dsi-sync` skill (repo copy: `.agents/skills/dsi-sync/`) and follow it fully: rsync to `~/github/deepseek-insight` (excluding `dev/` and `.git/`), verify the exclusions held, commit & push the mirror, and report its result. The release is not done until the mirror push settles.

## 5. Publish order — the OPERATOR's step, never the skill's

The executor NEVER runs `npm publish` (not even `--dry-run` against the registry).
Users get the latest of each only if the publishes land in dependency order —
print this block verbatim at the end, with the real versions:

```bash
cd packages/telegram-bot   && npm publish   # <version>  — first: --tg installs it from npm
cd packages/container-base && npm publish   # <version>  — before dsi, so the caret range can resolve it
cd .                        && npm publish   # <root version> — last
```

`npm publish --dry-run` first, each time, is the operator's own habit to keep.

## Report format

The step-0 table (package · current → next · touched), {prev-vrelease} → {vrelease}
for each bumped package, the release commit hash + push result, the tags pushed,
the range-check verdict (covered / raised to …), the mirror sync result, and the
publish-order block.
