import { join } from 'node:path';
import { homedir } from 'node:os';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { statusUrl, telegramPortForSlot } from '../src/slot.ts';
import {
	DEFAULT_PROFILE,
	DEFAULT_USAGE,
	DISPATCH_BUNDLE,
	DISPATCH_PRESETS,
	PRESET_BUNDLE,
	main,
	mountSource,
	parseArgs,
	profileDirFor,
	runProbe,
	type FaceConfig,
	type FloorEffects
} from '../src/floor-plan.ts';

// 1.4-T — the probe verb (ADR-0132 D1). A real loopback server stands in for DSI's /api/dsh/presets;
// the profile's mounts arrive through the readProfileDeps seam, so no test reads a home.
const HOME = homedir(); // mountSource compares against the runtime home — read here, never typed

let server: Server | null = null;
let url = '';
let answer: { status: number; body: unknown } = { status: 200, body: { ok: true, presets: [] } };

beforeAll(async () => {
	server = createServer((req, res) => {
		if (req.url !== '/api/dsh/presets') {
			res.statusCode = 404;
			res.end('nope');
			return;
		}
		res.statusCode = answer.status;
		res.setHeader('content-type', 'application/json');
		res.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
	});
	await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as { port: number }).port;
	// Only the stamp's tail (5x74/5x75) decides the slot; an ephemeral port is no stamp, so the tests pass --slot. The probe dials DSI_UI verbatim.
	url = `http://127.0.0.1:${port}`;
});
afterAll(async () => {
	await new Promise((resolve) => server!.close(resolve));
});

const TG: FaceConfig = {
	pkgName: 'telegram-bot',
	portForSlot: telegramPortForSlot,
	statusUrlFor: statusUrl,
	botsFor: () => [
		{ name: 'whezagl-bot', index: 0, preset: 'bot-ops' },
		{ name: 'coder-bot', index: 1, preset: 'bot-coder' },
		{ name: 'chat-bot', index: 2, preset: 'local-chat' }
	]
};

const BUNDLES = {
	'@local/dsh-telegram-presets': `link:${HOME}/.dsi/bundles/dsh-telegram-presets`,
	'@local/dsh-local-chat-preset': `file:${HOME}/.dsi/bundles/dsh-local-chat-preset`,
	'@local/dsh-tool-dispatch': `link:${HOME}/.dsi/bundles/dsh-tool-dispatch`
};

/** A floor with canned effects; `deps` undefined = the face has no readProfileDeps seam at all. */
function world(init: { env?: Record<string, string | undefined>; deps?: Record<string, string> | null } = {}) {
	const said: string[] = [];
	const asked: string[] = [];
	const e: FloorEffects = {
		env: init.env ?? { DSI_UI: url },
		probe: async () => ({ kind: 'down' }),
		spawnBot: () => {
			throw new Error('probe must never spawn');
		},
		psCommand: () => null,
		kill: () => {},
		isAlive: () => false,
		sleep: async () => {},
		now: () => 0,
		logPathFor: () => '',
		...(init.deps === undefined ? {} : { readProfileDeps: (dir: string) => {
			asked.push(dir);
			return init.deps!;
		} }),
		say: (line) => said.push(line)
	};
	return { e, said, asked };
}

const PRESETS = [
	{ id: 'bot-ops', name: 'Ops', description: null, isDefault: false },
	{ id: 'local-chat', name: 'Chat', description: null, isDefault: false },
	{ id: 'standard', name: 'Standard', description: null, isDefault: true }
];

const HEAD = 'bot · preset · listed · broken · mounted from · host message';

describe('probe — the blueprint health table (ADR-0132 D1)', () => {
	it('(a) every declared bot: listed, not broken, mounted from the shelf bundles, no host message; the dispatch row gets its own line', async () => {
		answer = { status: 200, body: { ok: true, presets: PRESETS } };
		const w = world({ deps: BUNDLES });
		expect(await runProbe(w.e, 1, TG)).toBe(0);
		expect(w.said).toEqual([
			HEAD +
				'\nwhezagl-bot · bot-ops · yes · no · ~/.dsi/bundles/dsh-telegram-presets · —' +
				'\ncoder-bot · bot-coder · no · no · ~/.dsi/bundles/dsh-telegram-presets · —' +
				'\nchat-bot · local-chat · yes · no · ~/.dsi/bundles/dsh-local-chat-preset · —',
			'@local/dsh-tool-dispatch (dispatch row of bot-ops) · ~/.dsi/bundles/dsh-tool-dispatch'
		]);
		expect(w.asked).toEqual([profileDirFor('web')]);
	});

	it('(b) a preset the host does not list is `listed: no` — nothing else in the row changes', async () => {
		answer = { status: 200, body: { ok: true, presets: PRESETS.filter((p) => p.id !== 'bot-ops') } };
		const w = world({ deps: BUNDLES });
		expect(await runProbe(w.e, 1, TG, 'coder-bot')).toBe(0);
		expect(w.said).toEqual([HEAD + '\ncoder-bot · bot-coder · no · no · ~/.dsi/bundles/dsh-telegram-presets · —']); // not bot-ops → no dispatch line
	});

	it('(c) a host `broken` makes `broken: yes` and the message is the host text with the path stripped; broken: \'\' is not broken', async () => {
		answer = { status: 200, body: { ok: true, presets: [{ ...PRESETS[0]!, broken: 'tool-dispatch (@local/dsh-tool-dispatch): could not load /a/b/c.js' }, PRESETS[2]!] } };
		const w = world({ deps: BUNDLES });
		await runProbe(w.e, 1, TG, 'whezagl-bot');
		expect(w.said[0]!.split('\n')[1]).toBe('whezagl-bot · bot-ops · yes · yes · ~/.dsi/bundles/dsh-telegram-presets · tool-dispatch (@local/dsh-tool-dispatch): could not load c.js');
		answer = { status: 200, body: { ok: true, presets: [{ ...PRESETS[0]!, broken: '' }, PRESETS[2]!] } };
		const e = world({ deps: BUNDLES });
		await runProbe(e.e, 1, TG, 'whezagl-bot');
		expect(e.said[0]!.split('\n')[1]).toBe('whezagl-bot · bot-ops · yes · no · ~/.dsi/bundles/dsh-telegram-presets · —');
	});

	it('(d) a `link:` outside ~/.dsi/bundles is printed verbatim with `stale link`; a range spec is verbatim with no note', async () => {
		answer = { status: 200, body: { ok: true, presets: PRESETS } };
		const w = world({ deps: { '@local/dsh-telegram-presets': 'link:/elsewhere/x', '@local/dsh-local-chat-preset': '^1.0.0' } });
		await runProbe(w.e, 1, TG);
		expect(w.said).toEqual([
			HEAD +
				'\nwhezagl-bot · bot-ops · yes · no · link:/elsewhere/x — stale link · —' +
				'\ncoder-bot · bot-coder · no · no · link:/elsewhere/x — stale link · —' +
				'\nchat-bot · local-chat · yes · no · ^1.0.0 · —',
			'@local/dsh-tool-dispatch (dispatch row of bot-ops) · —' // the dispatch bundle is not in the profile
		]);
		expect(mountSource('file:/elsewhere/y', HOME)).toEqual({ mountedFrom: 'file:/elsewhere/y', staleLink: false }); // only a link can be stale
		expect(mountSource(undefined, HOME)).toEqual({ mountedFrom: '—', staleLink: false });
	});

	it('(e) DSI down → the one-line note, exit 0, nothing else said and no profile read', async () => {
		const w = world({ env: { DSI_UI: 'http://127.0.0.1:5199' }, deps: BUNDLES }); // slot 9, nothing listens there
		expect(await runProbe(w.e, 1, TG)).toBe(0);
		expect(w.said).toEqual(['probe: DSI_UI http://127.0.0.1:5199 did not answer — /api/dsh/presets']);
		expect(w.asked).toEqual([]);
		for (const bad of [{ status: 503, body: { error: 'down' } }, { status: 200, body: 'not json' }, { status: 200, body: { ok: true } }]) {
			answer = bad;
			const x = world({ deps: BUNDLES });
			expect(await runProbe(x.e, 1, TG)).toBe(0);
			expect(x.said).toHaveLength(1);
			expect(x.said[0]).toMatch(/^probe: DSI_UI \S+ did not answer — \/api\/dsh\/presets \(/);
		}
	});

	it('DSI_UI unset → `probe: DSI_UI is unset`; a non-stamp without --slot names the flag; --slot k overrides the slot', async () => {
		answer = { status: 200, body: { ok: true, presets: PRESETS } };
		const none = world({ env: {}, deps: BUNDLES });
		expect(await runProbe(none.e, null, TG)).toBe(0);
		expect(none.said).toEqual(['probe: DSI_UI is unset']);
		const stump = world({ env: { DSI_UI: 'http://127.0.0.1:5180' }, deps: BUNDLES }); // 5180 is no floor stamp
		await runProbe(stump.e, null, { ...TG, botsFor: () => { throw new Error('must not be asked'); } });
		expect(stump.said).toEqual(['probe: DSI_UI http://127.0.0.1:5180 is not a floor stamp — pass --slot k']);
		const forced = world({ deps: BUNDLES });
		expect(await runProbe(forced.e, 4, TG, 'chat-bot')).toBe(0);
		expect(forced.said).toEqual([HEAD + '\nchat-bot · local-chat · yes · no · ~/.dsi/bundles/dsh-local-chat-preset · —']);
	});

	it('an undeclared --bot gets the refusal on/off give (exit 0); a profile that cannot be read → mounted from — plus a note', async () => {
		answer = { status: 200, body: { ok: true, presets: PRESETS } };
		const w = world({ deps: BUNDLES });
		expect(await runProbe(w.e, 1, TG, 'nobody')).toBe(0);
		expect(w.said).toEqual(['no bot named "nobody" — declared: whezagl-bot, coder-bot, chat-bot (ADR-0100 D1)']);
		const gone = world({ deps: null });
		await runProbe(gone.e, 1, TG, 'whezagl-bot', 'other');
		expect(gone.asked).toEqual([profileDirFor('other')]);
		expect(gone.said).toEqual([HEAD + '\nwhezagl-bot · bot-ops · yes · no · — · —', '@local/dsh-tool-dispatch (dispatch row of bot-ops) · —', 'profile other: package.json not read — mount source unknown']);
		const noSeam = world(); // a face without the seam is honest too
		await runProbe(noSeam.e, 1, TG, 'coder-bot');
		expect(noSeam.said).toEqual([HEAD + '\ncoder-bot · bot-coder · no · no · — · —', 'profile web: package.json not read — mount source unknown']);
	});

	it('(f) parseArgs: probe takes an optional --bot, --slot and --profile; --profile elsewhere is unexpected', () => {
		expect(parseArgs(['probe', '--bot', 'a'])).toEqual({ verb: 'probe', slot: null, bot: 'a' });
		expect(parseArgs(['probe'])).toEqual({ verb: 'probe', slot: null, bot: null });
		expect(parseArgs(['probe', '--slot=2', '--profile=web'])).toEqual({ verb: 'probe', slot: 2, bot: null, profile: 'web' });
		expect(parseArgs(['probe', '--bot', 'a', '--profile', 'dev'])).toEqual({ verb: 'probe', slot: null, bot: 'a', profile: 'dev' });
		expect(() => parseArgs(['probe', '--profile', '../x'])).toThrow(/--profile needs a profile name/);
		expect(() => parseArgs(['probe', '--profile'])).toThrow(/--profile needs a profile name/);
		expect(() => parseArgs(['status', '--profile', 'web'])).toThrow(/unexpected argument/);
		expect(DEFAULT_USAGE).toBe('usage: floor <status|probe|on|off|cadence|ctx> --bot name [--slot k]'); // ADR-0133 Amendment 2 (D14/D17): cadence (the write) + ctx (the read)
	});

	it('(g) main dispatches probe to runProbe (slot, bot and profile through), spawns nothing, and exits 0 even on a usage error', async () => {
		answer = { status: 200, body: { ok: true, presets: PRESETS } };
		const w = world({ deps: BUNDLES });
		expect(await main(['probe', '--bot', 'chat-bot', '--profile', 'lab', '--slot', '4'], w.e, TG)).toBe(0);
		expect(w.asked).toEqual([profileDirFor('lab')]);
		expect(w.said).toEqual([HEAD + '\nchat-bot · local-chat · yes · no · ~/.dsi/bundles/dsh-local-chat-preset · —']);
		const bad = world({ deps: BUNDLES });
		expect(await main(['probe', '--force', '--slot', '1'], bad.e, TG)).toBe(0);
		expect(bad.said[0]).toMatch(/^unexpected argument "--force" — usage:/);
		expect(await main(['status', '--force'], bad.e, TG)).toBe(1); // every other verb is unchanged
	});

	it('the preset → bundle map is the constant the PRD names, and the dispatch row belongs to bot-ops alone', () => {
		expect(PRESET_BUNDLE).toEqual({
			'bot-ops': '@local/dsh-telegram-presets',
			'bot-coder': '@local/dsh-telegram-presets',
			'bot-std': '@local/dsh-telegram-presets',
			'local-chat': '@local/dsh-local-chat-preset'
		});
		expect(DISPATCH_BUNDLE).toBe('@local/dsh-tool-dispatch');
		expect(DISPATCH_PRESETS).toEqual(['bot-ops']);
		expect(DEFAULT_PROFILE).toBe('web');
		expect(profileDirFor('web')).toBe(join(homedir(), '.dsh', 'profiles', 'web'));
	});
});
