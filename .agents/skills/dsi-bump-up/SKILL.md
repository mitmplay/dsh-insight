---
name: dsi-bump-up
description: "Use when the user runs /dsi-bump-up or says to bump up the version / vrelease DeepSeek Insight (DSI) — releases the repo's FIVE publishable packages in one ritual: bumps each package.json when its folder changed OR it is stale on npm (root dsi + releases.md, always; packages/chat-bridge, telegram-bot, whatsapp-bot with their RELEASE.md and tag; packages/container-base with its constant, RELEASE.md and tag), syncs root package.json bots.telegram / bots.whatsapp exact pins (ADR-0118) when bots bump, raises dsi's caret range when container-base goes MINOR, commits all, pushes with tags, runs the dsi-sync skill to mirror to GitHub, and prints the operator-gated publish order chat-bridge → telegram-bot → whatsapp-bot → container-base → dsi (bots before root), every one with pnpm publish (never npm publish)."
---
# DSI Bump Up Release (vrelease) — the root and its four packages

Four-point release ritual for DSI. Run the points IN ORDER — each depends on
the previous one's output. The repo ships FIVE publishable packages with
INDEPENDENT versions (three by operator decision 2026-12-03; whatsapp-bot and
chat-bridge added 2026-12-10 — see the lesson below):

| Package | Folder | Version rule | Notes file | Tag |
|---|---|---|---|---|
| `@deepseek-insight/dsi` (root) | everything outside `packages/` | next PATCH; MINOR for a feature wave (ask) | `releases.md` | `v<version>` |
| `@deepseek-insight/chat-bridge` | `packages/chat-bridge/` | pre-1.0: MINOR features, PATCH fixes | `packages/chat-bridge/RELEASE.md` | `chat-bridge-v<version>` |
| `@deepseek-insight/telegram-bot` | `packages/telegram-bot/` | ADR-0093 D5: own semver, MINOR features, PATCH fixes | `packages/telegram-bot/RELEASE.md` | `telegram-bot-v<version>` |
| `@deepseek-insight/whatsapp-bot` | `packages/whatsapp-bot/` | same pre-1.0 rule | `packages/whatsapp-bot/RELEASE.md` | `whatsapp-bot-v<version>` |
| `@deepseek-insight/container-base` | `packages/container-base/` | ADR-0064 D3: MINOR features, PATCH fixes | `packages/container-base/RELEASE.md` | `container-base-v<version>` |

Goal: by the time a user types `npx @deepseek-insight/dsi@latest dsh --sync --zai --tg --wa`
they get the NEWEST of each — root by `@latest`, chat-bridge through the root's
dependency range, telegram-bot because `--tg` pins and aligns it against root
`package.json` `bots.telegram` (ADR-0118), whatsapp-bot because `--wa` pins and
aligns it against root `package.json` `bots.whatsapp` (ADR-0118).

## The lesson that made it five (2026-12-10) — a merged package is not a shipped one

A package reaches users ONLY through a publish: `--tg` and `--wa` install or align
their bot from npm using the exact `bots.telegram` / `bots.whatsapp` pins in root
`package.json` (ADR-0118), and the installed dsi requires chat-bridge from npm. This
ritual used to list three packages. whatsapp-bot was merged with `pair` and
`--bot` (ADR-0100, ADR-0105) and never bumped; npm kept a `0.1.1` built before
them, while the repo's own `package.json` also said `0.1.1`. The first live run
of `--wa` (ADR-0107, W3 evidence) installed that package and every bot came back
`unexpected argument "--bot"`. The version numbers agreed and the content did
not — which is why step 0 now asks npm, not only the git range.

## 0. Determine the range and WHICH packages changed

- Root {prev-vrelease}: `package.json` `"version"` (wins) or the last `chore: bump version` commit. {vrelease}: next PATCH unless an explicit target or a clear feature wave (then ask: minor?).
- Work range: `git log --oneline <prev-bump-commit>..HEAD` plus uncommitted changes (`git status -s`, `git diff`). Every bullet must trace to a real commit or hunk — never invent.
- **Per package, two questions — `touched?` and `stale?`** (repeat for chat-bridge, telegram-bot, whatsapp-bot, container-base; read each CURRENT version from its own `package.json`):
  - *touched?* — `git log --oneline <prev-bump-commit>..HEAD -- packages/<name>/` lists a commit, or the package has uncommitted changes.
  - *stale?* — `npm view @deepseek-insight/<name> version` equals the repo's version AND the package changed after that version was published: `git log --oneline <name>-v<version>..HEAD -- packages/<name>/` is non-empty (chat-bridge has no tag until its first bump under this skill: compare against `git log --oneline $(git log -1 --format=%h --diff-filter=A -- packages/chat-bridge/RELEASE.md)..HEAD -- packages/chat-bridge/src`).
  - A package that is **touched OR stale is bumped in THIS run** — a stale one is bumped even when the range did not touch it. Never republish an existing version to refresh it (npm refuses it); bump.
  - If `npm view` fails (offline, registry), say so and mark the column **unverified** — never assume a package is fresh because you could not look.
- Write the table back to the operator: package · current → next · touched / stale / unchanged / unverified. A package that is neither is not bumped and gets no notes.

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
- chat-bridge 0.1.0 → 0.1.1 — <one line> (published separately; the installed dsi requires it through its range)
- telegram-bot 0.4.0 → 0.4.1 — <one line> (pinned in root `package.json` `bots.telegram`; `--tg` installs/aligns it)
- whatsapp-bot 0.1.1 → 0.1.2 — <one line> (pinned in root `package.json` `bots.whatsapp`; `--wa` installs/aligns it)
- container-base 0.3.4 → 0.3.5 — <one line> (published separately; picked up through the caret range)
```

- PREPEND with a patch/edit anchored on the current first `## ` heading — never read the file and write it back whole (2026-12-03: a partial read truncated 926 lines of history in 635601ec; repaired in 03a1093b). After writing: `grep -c '^## '` must be old count + 1, and `git diff --stat` must show insertions only.
- Drop a heading with no entries. Bullets cover EVERYTHING after {prev-vrelease}: commits, uncommitted work, and user-visible release edits (the version bump itself is not a bullet).
- Name regression tests added with the work; the tests are the proof.
- The *Sub-packages* heading lists only the packages this run bumps (step 2.5), each with the arrow and one line; a package bumped because it was **stale** says so.

## 2.5 Sub-packages — bump ONLY the touched or stale ones (independent versions)

Order: chat-bridge, telegram-bot, whatsapp-bot, then container-base.

**chat-bridge, telegram-bot, whatsapp-bot** — the same four steps for each (`packages/<name>/`):
1. Bump `packages/<name>/package.json` `version` (pre-1.0: MINOR features, PATCH fixes; an explicit operator target wins).
2. Prepend the release to `packages/<name>/RELEASE.md` as `## <version>` — the FIRST `## ` heading MUST equal the new version (each package's `tests/publish/manifest.test.ts` pins it; the 0.3.3 constant-drift lesson as a test). Bullets trace to commits under that package only — for a stale package, every commit since its previous tag. State "publish is operator-gated" once, as the first entries do.
3. Gates, all green before the next package: `pnpm --dir packages/<name> test`, `pnpm --dir packages/<name> typecheck`, `pnpm --dir packages/<name> lint:package` (publint "All good!").
4. Tag: `git tag <name>-v<version>`.

**container-base** (`packages/container-base/`)
1. Bump `packages/container-base/package.json` `version` (ADR-0064 D3: MINOR for features, PATCH for fixes; an explicit operator target wins).
2. Bump the constant `CONTAINER_BASE_VERSION` in `packages/container-base/src/index.ts` to the same version — the manifest and the runtime export must never disagree (the 0.3.3 lesson).
3. Prepend the release to `packages/container-base/RELEASE.md` under a `## <version>` heading (newest first, above the runbook's older entries; keep the OPERATOR publish runbook intact below it). Bullets trace to commits touching `packages/container-base/` only.
4. Gates from the runbook step 1: package `test`, `build:package`, `lint:package` (all must pass) before committing.
5. Tag: `git tag container-base-v<version>`.

**The range and pin checks.**
- *container-base (approach A, the one coupling).* The root depends on `@deepseek-insight/container-base` with a caret range. A PATCH inside the range reaches users by itself; a MINOR does not (`^0.3.4` refuses `0.4.0`). After the bump, compare the new version with `dependencies['@deepseek-insight/container-base']` in the ROOT `package.json`: covered → nothing to do; NOT covered → rewrite the root range to `^<new version>` in THIS release, run `pnpm install --lockfile-only` (or `pnpm install`) so `pnpm-lock.yaml` follows, and say so in the root section's Sub-packages line ("root range raised ^0.3.4 → ^0.4.0"). Never widen silently and never use `<1`-style ranges.
- *chat-bridge.* The root declares `"@deepseek-insight/chat-bridge": "workspace:^"`. Nothing to edit: `pnpm pack` / `pnpm publish` rewrites it to `^<the workspace's version>` (verified 2026-12-10: `pnpm pack` → `"^0.1.0"`), so a MINOR is carried by the root's own publish. Never replace it with a literal range.
- *The two bots (ADR-0093 D1 + ADR-0118 D1).* Neither bot is EVER added to root `dependencies`, so installs without `--tg`/`--wa` download zero bot packages. Instead, root `package.json` carries exact version pins under `"bots": { "telegram": "<ver>", "whatsapp": "<ver>" }` (beside `"dsh"`). Whenever `packages/telegram-bot/package.json` or `packages/whatsapp-bot/package.json` bumps in this step, update `bots.telegram` / `bots.whatsapp` in root `package.json` to the exact new version (never `^`, `~`, or `latest`) in THIS release commit, and run `pnpm exec vitest run tests/unit/dsi-bot-door.test.ts` before committing — the lockstep test fails if root `bots.*` drifts from `packages/*-bot/package.json`.

## 3. Commit all & push

```bash
git add -A
git -c core.pager=cat diff --cached --stat   # eyeball before committing
git commit -m "chore: bump version {prev-vrelease} -> {vrelease}" \
  -m "<short theme>; sub-packages: chat-bridge a -> b, telegram-bot c -> d, whatsapp-bot e -> f, container-base g -> h" # only the ones bumped
git push
git push --tags   # the sub-package tags ride the release
```

- ONE release commit (root bump + `bots.*` pin sync + releases.md + every bumped sub-package's manifest, constant, notes, and any range raise). Check exit codes; report the commit hash and push result.
- If push is rejected (non-fast-forward), STOP and ask the user — never force-push.

## 4. Mirror — run the dsi-sync skill

Invoke the `dsi-sync` skill (repo copy: `.agents/skills/dsi-sync/`) and follow it fully: rsync to `~/github/deepseek-insight` (excluding `dev/` and `.git/`), verify the exclusions held, commit & push the mirror, and report its result. The release is not done until the mirror push settles.

## 5. Publish order — the OPERATOR's step, never the skill's

The executor NEVER runs `npm publish` or `pnpm publish` (not even `--dry-run` against the registry).
Users get the latest of each only if the publishes land in dependency order.

**⛔ The root is published with `pnpm publish`, never `npm publish`.** The root's
manifest carries `workspace:^`; pnpm rewrites it to a real range at pack time and
npm does not. The published `@deepseek-insight/dsi@0.18.0` declares
`"@deepseek-insight/chat-bridge": "workspace:^"` — a spec npm cannot resolve
(`npm view @deepseek-insight/dsi dependencies`, 2026-12-10). One rule, no
exceptions: `pnpm publish` for every package here.

**The workspace-protocol gate (before printing the block).** Pack the root and grep:

```bash
T=$(mktemp -d) && pnpm pack --pack-destination "$T" >/dev/null && tar -xzf "$T"/*.tgz -C "$T" package/package.json && grep -c 'workspace:' "$T/package/package.json"; rm -rf "$T"   # MUST print 0
```

A count above 0 → STOP, do not print the publish block, report it. Also read the
CURRENTLY published root manifest: when it still carries `workspace:`, tell the
operator that the installed-copy door (`--tg`, `--wa`) is broken until the next
root publish lands.

**⛔ Publish `telegram-bot` and `whatsapp-bot` BEFORE root `@deepseek-insight/dsi` (ADR-0118).**
Because `--tg` and `--wa` install and upgrade bots by exact version (`npm i -g @deepseek-insight/telegram-bot@<bots.telegram>`
and `@deepseek-insight/whatsapp-bot@<bots.whatsapp>`), publishing root `dsi` before a bumped bot lands on npm causes
`ETARGET` for every operator running `--tg` or `--wa` until the bot publish finishes. Always publish bumped bots before root `dsi`.

Print this block verbatim at the end, with the real versions (drop the lines of
packages this run did not bump):

```bash
cd packages/chat-bridge    && pnpm publish   # <version>  — first: the installed dsi requires it through its range
cd packages/telegram-bot   && pnpm publish   # <version>  — before dsi: --tg pins and installs bots.telegram from npm (ETARGET if published after dsi)
cd packages/whatsapp-bot   && pnpm publish   # <version>  — before dsi: --wa pins and installs bots.whatsapp from npm (ETARGET if published after dsi)
cd packages/container-base && pnpm publish   # <version>  — before dsi, so the caret range can resolve it
cd .                       && pnpm publish   # <root version> — last, and ONLY with pnpm (workspace: is rewritten here; bots.* pins must already be live on npm)
```

`pnpm publish --dry-run` first, each time, is the operator's own habit to keep.

## Report format

The step-0 table (package · current → next · touched / stale / unchanged / unverified), {prev-vrelease} → {vrelease}
for each bumped package, the release commit hash + push result, the tags pushed,
the range- and pin-check verdicts (`bots.*` synced / covered / raised to …), the workspace-protocol gate count
(0), the mirror sync result, and the publish-order block.
