/**
 * host — how a WORKSPACE bundle reaches the harness's own packages.
 *
 * A local bundle is installed as a `link:` to its workspace directory, so a bare
 * `import '@deepseek-ai/dsh-tools'` inside it is resolved by Node from the
 * bundle's REAL path (the workspace) — where those packages do not exist — and
 * the plugin fails at activation. The harness's packages resolve from the
 * running installation, so we anchor a `createRequire` at the harness entry
 * (`process.argv[1]`, e.g. …/node_modules/@deepseek-ai/dsh/lib/bin.js).
 *
 * The launch path is not always the entry's real home. Under an fnm or npm
 * global prefix `bin/dsh` is a SYMLINK to `lib/node_modules/@deepseek-ai/dsh/lib/bin.js`
 * — and Node never follows it, so a lookup from `bin/` has nothing to walk up to
 * (RCA 2026-12-18 — The Anchor That Stopped at the Symlink). `anchorCandidates`
 * therefore tries, in order: the `hostAnchor` row override, the guarded realpath of
 * `argv[1]` (skipped, never thrown, when it cannot be taken), then the raw `argv[1]`
 * — which is already the right anchor in the npx cache and a project `.bin`
 * (ADR-0131 D1/D2).
 *
 * Never installs anything, never reads a token; dies loud naming the fix.
 */
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The packages this plugin needs from the host — the ones the shipped session_send_message itself imports. */
export const HOST_PACKAGES = ['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-brand', '@deepseek-ai/dsh-llm'];

/** Anchors tried in order: the preset row's override, then the running harness entry. */
export function anchorCandidates(hostAnchor) {
  const out = [];
  if (typeof hostAnchor === 'string' && hostAnchor.length > 0) out.push(hostAnchor);
  const argv1 = process.argv?.[1];
  if (typeof argv1 === 'string' && argv1.length > 0) {
    try {
      const real = realpathSync(argv1);
      if (real !== argv1) out.push(real); // the entry's real home — the symlink's target (ADR-0131 D1)
    } catch { /* not a real file — fall through to the raw path (ADR-0131 D2) */ }
    out.push(argv1);
  }
  return out;
}

/**
 * Resolve and load the host packages. Returns { defineTool, ToolArgsError, ToolContextUnavailableError, brandString, createUserMessage }.
 * @throws one error naming every anchor tried and the `hostAnchor` fix.
 */
export async function loadHost(hostAnchor) {
  const anchors = anchorCandidates(hostAnchor);
  if (anchors.length === 0) throw new Error('tool-dispatch: no host anchor — set \'hostAnchor\' in the preset row to the DSH installation (the directory that holds node_modules/@deepseek-ai)');
  const attempts = [];
  for (const anchor of anchors) {
    try {
      const req = createRequire(anchor);
      const mods = {};
      for (const name of HOST_PACKAGES) {
        const resolved = req.resolve(name);
        mods[name] = await import(/* @vite-ignore */ pathToFileURL(resolved).href);
      }
      return {
        defineTool: mods['@deepseek-ai/dsh-tools'].defineTool,
        ToolArgsError: mods['@deepseek-ai/dsh-tools'].ToolArgsError,
        ToolContextUnavailableError: mods['@deepseek-ai/dsh-tools'].ToolContextUnavailableError,
        brandString: mods['@deepseek-ai/dsh-brand'].brandString,
        createUserMessage: mods['@deepseek-ai/dsh-llm'].createUserMessage
      };
    } catch (err) {
      attempts.push(`${anchor} (${err instanceof Error ? err.message.split('\n')[0] : String(err)})`);
    }
  }
  throw new Error(
    `tool-dispatch: could not load ${HOST_PACKAGES.join(', ')} from the harness — anchors tried: ${attempts.join('; ')} — fix: set 'hostAnchor' in the preset row to the DSH installation's entry (e.g. ~/.npm/_npx/<hash>/node_modules/@deepseek-ai/dsh/lib/bin.js)`
  );
}
