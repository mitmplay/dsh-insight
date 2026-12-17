# @local/dsh-fs-read-guard — The Read Fence: the one-line blacklist

ADR-0128. A DSH bundle that swaps the harness's sandbox file backend for one that asks **one question** in front of every read through `ctx.fs`: *is this path on the deny list?* The list has one entry by default — `/etc/passwd`. **On the list → refused** with a typed error that says why: the path, its resolved form, "on the read-fence deny list", the denied paths, and where to remove an entry. **Everything else passes untouched** — byte-identical to no fence, nothing logged. One log line per refusal, deduplicated. Nobody is asked, nobody is messaged.

Why a blacklist and not a whitelist: a whitelist has to predict every path the harness itself reads (skill loaders, git-root walks, the instructions walk, registries) and gets that wrong in a way that breaks the floor; a one-item deny list cannot, by construction, refuse anything the harness needs (ADR-0127, kaput; RCA 2026-12-17).

## What it fences — and what it does not

| door | fenced? |
|---|---|
| `ctx.fs` reads of a **listed** path: `lstat`, `stat`, `readText`, `streamText`, `readBytes`, `readByteRange`, `listDir`, `watch` | **yes** — all eight, decided before the read (`lstat` is the GUI door's first call, so its refusal is the one the preview shows). Under enforce, the three metadata probes on a listed path are answered **truthfully**: the fence asks the backend, the caller learns only the answer. **`stat` / `lstat`:** an **absent** listed path answers exactly what an absent path answers (`undefined` / the backend's not-found), an **existing** one the four-part refusal — no size, no mtime, no existence confirmed. **`listDir`:** a listed directory that is **not there** gets the backend's own not-found, an **existing** one the four-part refusal — no names leak. In audit nothing is masked. Every other method refuses with the four-part message, existence or not. |
| `ctx.fs` reads of any **unlisted** path — the workspace, the harness's own skills, config, registries, `~/.dsi/settings.yaml`, everything | **no** — delegated unchanged, nothing logged. The harness never lands on the list, so it can never be blocked. |
| GUI file preview, `workspaceFiles.read*` / `stat` / file `changes` | **yes** for a listed path (they go through `ctx.fs`) |
| agent `read` / `read_image` of a listed path | **yes** |
| writes, edits, deletes, moves | untouched — the sandbox's own fence, verbatim |
| `bash` and every shell tool | **no** — a recorded give-up (`cat /etc/passwd` is not this fence's job) |
| `grep` / `glob` (`dsh-tool-fs-search`) | **no** — it spawns ripgrep through `ctx.subprocess`, not `ctx.fs`; recorded upstream |
| `workspaceFiles.search` | bounded to the workspace root by the process cwd, not by this fence |
| attachments (`~/.dsh/attachments/v1`) | not via `ctx.fs`; untouched |
| DSI's artifact route | unchanged (its own check) |

On a deployment whose default mode is **Full access** (`danger-full-access`) the fence steps aside entirely — the same alignment the sandbox gives writes.

## Config (the `fs-read-fence` row)

| key | default | meaning |
|---|---|---|
| `deny` | `/etc/passwd` | The list: canonical paths refused. A file or a directory (a directory entry denies everything beneath it). Absolute or `~/…`, literal, never a glob; a bad entry fails the row at mount with a message naming the key. On macOS `/etc/passwd` resolves to `/private/etc/passwd` — the fence compares canonical forms, so both spellings are refused. |
| `enforce` | `true` | `true` = **enforce**: log `denied` and refuse. `false` = **audit**: log `would-deny` and let the read through. |
| `dedupeWindowMs` | `60000` | How long one logged refusal covers repeats of the same (path, scope). The next line reports how many it held. |
| `logFile` | `<dsh home>/logs/read-fence.jsonl` | Where every emitted line is appended, one JSON object per line. A path (`~/…` allowed) or `false` for the logger alone. |

Nothing else is in force. No roots, no workspaces, no session folders, no temp areas, no derived harness paths — the list is the whole config.

### The accepted give-up

Everything not on the list is readable through a non-Full-access session: `~/.dsi/settings.yaml`, any file under the home, any file on the disk. That is recorded here on purpose, not hidden — the operator ruled "make it the simplest thing that works first"; adding a path to `deny` is one line.

## How to read the log

```bash
tail -f ~/.dsh/logs/read-fence.jsonl
grep '"event":"denied"' ~/.dsh/logs/read-fence.jsonl
```

Every emitted line goes to two places: `ctx.logger('dsh-fs-read-guard')`, and — because the web host exports no plugin log line to stderr or a file — the fence's own file, `~/.dsh/logs/read-fence.jsonl` (config: `logFile`). One JSON object per line, never file bytes:

```
[read-fence] mounted {"enforce":true,"defaultMode":"workspace-write","deny":["/private/etc/passwd"]}
{"ts":"2026-12-17T01:10:00.000Z","fence":"read-fence","event":"denied","method":"readBytes","requestedPath":"../../../etc/passwd","canonicalPath":"/private/etc/passwd","scopeId":null,"deny":["/private/etc/passwd"]}
{"ts":"…","fence":"read-fence","event":"denied",…,"suppressed":12}
```

`would-deny` = audit saw it and let it through; `denied` = enforce refused it; `masked` = enforce answered a metadata probe of an **absent** listed path as absent (the truth). `scopeId` is the workspace root the call carried (null when none). A healthy log holds `/etc/passwd` lines only — anything else means the list grew.

## The refusal, and how to answer it

```
[read-fence] "/etc/passwd" (resolved as "/private/etc/passwd") is on the read-fence deny list. Denied paths: "/etc/passwd". Remove the entry under "deny" in the fs-read-fence row of the fs-read-guard bundle.
```

To allow a listed path: remove its entry under `deny` in this bundle's `cordis.patch.yml`, or in the profile's own `cordis.patch.yml` as `- id: fs-read-fence / config: { … }` (a patch replaces the whole config — restate every key). Restart the host; the mount line lists the entries now in force. To add one: the same, the other way round.

## How to flip enforce

Set `enforce: false` on the `fs-read-fence` row and restart to audit (log only). Roll back the same way.

## When the bundle entry will not stay mounted

On dsh 0.3.0-alpha.1 the profile's reconcile was seen to drop a link-mounted bundle's entry from `dsh.profile.bundles` at chain start, and `dsh plugin add` of an already-present dependency never re-records it (it only appends entries for *new* dependencies). Symptom: `grep -c fs-read-guard ~/.dsh/profiles/web/package.json` → `1`, no `fs-read-fence` row in the dump, no mount line after a restart. Remedy — mount the swap from the **profile's user patch layer** (`~/.dsh/profiles/web/cordis.patch.yml`), which reconcile never rewrites, keeping the package as a plain `link:` dependency:

```yaml
- id: fs-sandbox
  name: '@deepseek-ai/dsh-fs-sandbox'
  disabled: true
- insert:
    - id: fs-read-fence
      name: '@local/dsh-fs-read-guard'
      config:
        enforce: true
        deny: ['/etc/passwd']
```

Do this **instead of** listing the bundle in `dsh.profile.bundles`, never both — two layers would insert two rows.

## Verify it is mounted

```
dsh --profile web --dump-config | grep -A1 'id: fs-read-fence'   # the row, with the bundle's name
dsh --profile web --dump-config | grep -A2 'id: fs-sandbox'      # disabled: true
```

A skipped patch fails **open**: the base row stays and the fence is simply absent, with one line on stderr at boot (`patch: name mismatch … skipping` or `entry not found`). A failing row fails **closed and visible**: everything that needs `fs` waits. Either way the dump above tells you which.

## Shape

`src/index.js` binds the fence to the two DSH packages it reuses (`dsh-fs-sandbox` for the backend, `dsh-fs` for `FsError` — each a peerDependency dsh resolves from the running installation). `src/fence.js` is the class; `src/roots.js` the deny list and the containment test; `src/refusal.js` the explained error, the log line and the deduper. Plain ESM, no build step; typed with JSDoc.