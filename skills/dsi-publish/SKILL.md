---
name: dsi-publish
description: "Use when the user runs /dsi-publish or says to publish / npm-publish DeepSeek Insight (DSI) — publishes @deepseek-insight/dsi to npm with PNPM, never npm (the manifest's workspace:^ must be rewritten to a real range), after a machine sanity check and a pack gate; run after dsi-bump-up, once the version is bumped and committed."
---

# DSI Publish (verified ritual)

Publish `@deepseek-insight/dsi` to npm with the machine sanity-checked FIRST —
so a shadowed build tool fails a 5-second probe, not the publish gate.
Run AFTER `dsi-bump-up` (the version must already be bumped and committed).

⛔ **The root is published with `pnpm publish`, never `npm publish`.** The root
manifest declares `"@deepseek-insight/chat-bridge": "workspace:^"`; pnpm rewrites
it to a real range (`^0.2.0`) at pack time, npm copies it verbatim. Published
with npm, the package cannot be installed by anyone: `dsi@0.18.0` and `dsi@0.19.0`
both went out with `workspace:^` (2026-12-07, 2026-12-09), and `pnpm add` answers
`ERR_PNPM_WORKSPACE_PKG_NOT_FOUND`. npm refuses to republish a version, so each
such publish costs a version number and a `/dsi-bump-up` run to repair.

## 0. Preconditions

- Repo: `~/agentic-ai/deepseek-insight`, clean tree (`git status -s` empty).
- Version in `package.json` equals the latest `chore: bump version` commit
  (if not, run `/dsi-bump-up` first — never publish an unbumped version).
- `npm whoami` prints your account (log in with `npm login` if not).

## 1. Tool sanity gate ⛔ (the pnpm-from-another-planet guard)

A stray global install can shadow the real pnpm (RCA 2026-11-04: a
Linux-ARM binary at `~/node_modules/.bin/pnpm` won every PATH race and
killed the publish with exit 126).

```sh
which pnpm                 # expect: /Users/<you>/Library/pnpm/pnpm (or corepack)
pnpm --version             # expect: a number, no error
file "$(which pnpm)"       # expect: Mach-O / shell script — NEVER "ELF"
```

Any ELF answer, `~/node_modules/.bin` path, or "cannot execute binary file"
→ STOP: remove the stray install (verify its contents first: it should
contain only the bad package), `hash -r`, re-run this gate. Never chmod a
"cannot execute binary file" — a Linux binary is not a permission problem.

## 2. Build (the publish hook will run it anyway — fail here, loudly)

```sh
env -u DSI_HOME -u DSH_HOME pnpm run build
test -f build/index.js && echo 'build ok'   # prepublishOnly runs it again; this is the dry run
```

## 2.5 The workspace-protocol gate ⛔ (before the publish)

Pack the root exactly as the registry will receive it and count `workspace:`:

```sh
cd ~/agentic-ai/deepseek-insight
T=$(mktemp -d) && env -u DSI_HOME -u DSH_HOME pnpm pack --pack-destination "$T" >/dev/null \
  && tar -xzf "$T"/*.tgz -C "$T" package/package.json \
  && grep -c 'workspace:' "$T/package/package.json"; rm -rf "$T"
```

It MUST print `0`. Anything else → STOP, do not publish, report the count.
Also read the packed chat-bridge range (`jq -r '.dependencies["@deepseek-insight/chat-bridge"]'
` on the same file): it must be `^<a version that is already on npm>` — the
sub-packages publish first (`/dsi-bump-up` step 5 prints the order).

## 3. Publish — pnpm, never npm, homes unset

⛔ **Prefix every publish with `env -u DSI_HOME -u DSH_HOME`.** Each package's `prepublishOnly` runs its own test suite, and a terminal that is a floor's child inherits the live `DSI_HOME=~/.dsi` / `DSH_HOME=~/.dsh` — then `tests/notebook.test.ts` reads the REAL home and fails (2026-12-29: the first `chat-bridge` 0.15.0 publish died `1 failed | 19 passed` on exactly that row; the same suite is 20/20 with the homes unset). The registry then never sees the package. Same prefix for the sub-packages.

```sh
cd ~/agentic-ai/deepseek-insight
env -u DSI_HOME -u DSH_HOME pnpm publish --dry-run    # the operator's own habit; read the file list once
env -u DSI_HOME -u DSH_HOME pnpm publish              # prompts for the npm OTP — an interactive terminal, never an agent
```

The publish is **OTP-gated** on this account (`ERR_PNPM_OTP_NON_INTERACTIVE` from any non-interactive shell): an agent prepares everything up to this block and hands it over; the operator types the code. One code per `pnpm publish`.

- `pnpm publish` for every DSI package, the root and the four under `packages/`
  (one rule, no exceptions; the sub-packages carry no `workspace:` today, but
  the root's lesson is not worth re-learning per package).
- No `--access public` is needed: the package is already public on npm (an
  existing package keeps its access) and `package.json` has no `publishConfig`.
- Check exit code; on failure read the error block before retrying —
  a failed prepublishOnly is usually the tool gate (step 1), not the registry.
- First publish of a NEW version must come from a committed tree: if the
  bump commit is missing, stop and finish `dsi-bump-up` first.
- If a version was already published with a broken manifest, do not retry it:
  npm refuses the same version. Mark it (`npm deprecate @deepseek-insight/dsi@<version>
  "broken manifest — use <next>"`), run `/dsi-bump-up`, publish the next one.

## 4. Verify

```sh
npm view @deepseek-insight/dsi version            # expect the just-published version
npm view @deepseek-insight/dsi dependencies --json | grep -c 'workspace:'   # MUST print 0
npm view @deepseek-insight/dsi dependencies | grep chat-bridge   # a real range, e.g. ^0.2.0
```

The registry can lag a few minutes; `+ @deepseek-insight/dsi@<version>`
in the publish output is the primary proof. A registry answer that still
contains `workspace:` means the version went out through npm: it is broken,
do not call the release done — deprecate it and publish the next version.

## 5. Mirror

Run `/dsi-sync` — the release is not done until the GitHub mirror push
settles (a real release never reports "no changes").

## Report

End with: version published, push result (`+ @deepseek-insight/dsi@x.y.z`), the
pack-gate count (0), the registry check result INCLUDING the published
manifest's `workspace:` count (0), mirror sync result.
