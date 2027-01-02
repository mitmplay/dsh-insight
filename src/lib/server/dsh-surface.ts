/**
 * dsh-surface — the registry of every DSH-owned name DSI depends on beyond
 * the wire (ADR-0147 D1). One typed list the code itself must agree with:
 * tests/unit/dsh-surface-contract.test.ts walks every env access site in
 * src/, bin/, scripts/ and every flag literal on the dsh spawn/forward path,
 * and asserts BOTH directions — the code touches no name the registry lacks,
 * and the registry lists no name the code never touches (ADR-0147 D4). The
 * release audit (scripts/audit-dsh-deprecations.mjs, D3) lenses env.host,
 * cli.dsh and config against the host's upgrade guides, the wire against its
 * API READMEs. Pure data + types; no I/O; imports nothing from scripts/.
 *
 * THE WIRE IS NOT DEFINED HERE. DSH_METHODS lives in dsh-rpc.ts (its 8
 * importers and tests/unit/dsh-rpc.test.ts pin it there); this module only
 * re-exports the same reference as `wire`.
 *
 * Ownership rule (env.host vs env.dsi), ONE scope for the whole feature —
 * CODE directories only, `docs/` excluded (a changelog mention is not a
 * read). Measured 2026-12-25 in the host clone (~/agentic-ai/deepseek-harness)
 * with, per name:
 *   git grep -c -w <NAME> dsh-v0.4.0-alpha.1 -- packages bin apps lib scripts
 * Count > 0 ⇒ host (DSH reads it), else ⇒ dsi (DSI's own invention despite
 * the DSH_ prefix). Re-run when the ownership snapshot pin moves.
 *
 *   name                   count   bucket   note
 *   DSH_HOME                 676   host
 *   DSH_SESSION_ID            38   host     — DSI never reads it: comments only
 *                                            (src/lib/server/browser/entry-state.ts:281,
 *                                            conversation-resolver.ts:5,
 *                                            src/routes/api/browser/+server.ts:40) ⇒ NOT registered;
 *                                            a host retirement breaks nothing in DSI
 *   DSH_PROFILE               15   host
 *   DSH_VERSION                0   dsi      (6 hits in .gitlab-ci.yml — outside the code scope)
 *   DSH_PORT                   0   dsi
 *   DSH_BASE_URL               0   dsi
 *   DSH_HOST_PORT              0   dsi
 *   DSH_PATH                   0   dsi
 *   DSH_SETTINGS_PATH          0   dsi
 *   DSH_WEB_CMD                0   dsi
 *   DSH_WEB_VERSION            0   dsi
 *   DSH_PATCH_PATH             0   dsi
 *   DSH_HOST_INTROSPECT        0   dsi      (write-only: bin/lib/dev-mode.mjs:75)
 *   DSH_LIVE                   0   —        scoped out: a vitest gate set as an object
 *                                            literal (scripts/spike-dsh-wire.mjs:15) and read
 *                                            bracket-form under packages/ (chat-bridge/tests/
 *                                            mermaid-image.test.ts:203) — no access site in the
 *                                            guard's scan set ⇒ NOT registered
 *   DSH_REMOTE_MUX_WS_PATH     0   —        NOT an env var: a path constant (dsh-rpc.ts:403)
 *   DSH_DEFAULT_BASE_URL       0   —        NOT an env var: a constant (src/lib/config.ts:17)
 *
 * The four unregistered names were listed as "read" in PRD §1 (a bare
 * \bDSH_[A-Z0-9_]+\b grep cannot tell a constant or a comment from a read);
 * the reverse guard is what settled it — wave-1 note, 2026-12-25.
 */
import { DSH_METHODS } from './dsh-rpc';

/** Who reads the name: the DSH host (`host`) or DSI itself (`dsi`). */
export type DshSurfaceOwner = 'host' | 'dsi';

export interface DshSurface {
	/** The wire methods DSI dials — the SAME reference as dsh-rpc's DSH_METHODS. */
	wire: typeof DSH_METHODS;
	/** `DSH_*` environment names, by owner. Every access site in src/, bin/, scripts/ is listed here. */
	env: { host: string[]; dsi: string[] };
	/**
	 * Command-line flags, by the program that defines them:
	 *   dsh    — flags on the `dsh` launch line DSI builds or forwards (--port at
	 *            bin/dsi.mjs:671; --plugin and --profile are the `dsh plugin` verbs
	 *            bin/lib/plugin-chain.mjs:22-42 delegates to; --yes is npx's own
	 *            flag in that launch line, plugin-chain.mjs:229 / glass-browser-bootstrap.mjs:118)
	 *   chrome — Chromium switches at the glass-browser spawn site (bin/dsi-chassis.mjs:121, 250-260)
	 *   vite   — flags DSI passes the spawned Vite dev server (bin/dsi.mjs:935)
	 *   dsi    — flags bin/dsi.mjs and bin/lib parse for themselves and strip before the host spawn
	 *            (--voice since ADR-0156 and --tls since ADR-0158 D4 are stripped the same way)
	 *            (--plugin-restart  0  dsi  (bin/lib/plugin-chain.mjs:22-31 — parsed, never forwarded; found by the ABSENT row 2026-12-25))
	 *   caddy  — flags DSI passes the spawned Caddy: `run --config` (bin/dsi.mjs) and
	 *            `hash-password --plaintext` (bin/lib/tls-door.mjs) (ADR-0158 D7)
	 */
	cli: { dsh: string[]; chrome: string[]; vite: string[]; dsi: string[]; caddy: string[] };
	/** Config keys DSI reads from the host's settings file. Empty: DSI only resolves the settings.yaml path. */
	config: string[];
}

export const DSH_SURFACE: DshSurface = {
	wire: DSH_METHODS,
	env: {
		host: ['DSH_HOME', 'DSH_PROFILE'],
		dsi: [
			'DSH_BASE_URL',
			'DSH_HOST_INTROSPECT',
			'DSH_HOST_PORT',
			'DSH_PATCH_PATH',
			'DSH_PATH',
			'DSH_PORT',
			'DSH_SETTINGS_PATH',
			'DSH_VERSION',
			'DSH_WEB_CMD',
			'DSH_WEB_VERSION',
		],
	},
	cli: {
		dsh: ['--port', '--plugin', '--profile', '--yes'],
		chrome: [
			'--enable-automation',
			'--mute-audio',
			'--hide-scrollbars',
			'--no-first-run',
			'--remote-debugging-port',
			'--disable-dev-shm-usage',
			'--disable-renderer-backgrounding',
			'--disable-background-timer-throttling',
			'--disable-backgrounding-occluded-windows',
			'--disable-blink-features',
			'--autoplay-policy',
			'--window-size',
		],
		vite: ['--host'],
		dsi: [
			'--help',
			'--token',
			'--sync',
			'--sync-kills',
			'--blueprints',
			'--zai',
			'--ov',
			'--plugin-restart',
			'--tg',
			'--wa',
			'--dev',
			'--playwright-mcp',
			'--inspect',
			'--inspect-brk',
			'--tls',
			'--voice',
		],
		caddy: ['--config', '--plaintext'],
	},
	config: [],
};
