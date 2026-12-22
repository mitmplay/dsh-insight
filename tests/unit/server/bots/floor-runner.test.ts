import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
	BOT_CLI_MAX_BUFFER,
	BOT_CLI_TIMEOUT_MS,
	buildBotCliArgs,
	faceLocalEnv,
	resolveBotCli,
	runBotFloorCli,
	validateBotRequest
} from '$lib/server/bots/floor-runner';

describe('floor-runner — Face bot CLI validation and execution (ADR-0122 D2)', () => {
	describe('validateBotRequest', () => {
		it('defaults verb to status when omitted or input is empty', () => {
			expect(validateBotRequest('whatsapp', undefined)).toEqual({ ok: true, value: { face: 'whatsapp', verb: 'status' } });
			expect(validateBotRequest('telegram', {})).toEqual({ ok: true, value: { face: 'telegram', verb: 'status' } });
			expect(validateBotRequest('whatsapp', null)).toEqual({ ok: true, value: { face: 'whatsapp', verb: 'status' } });
		});

		it('ADR-0132 D1: probe is an accepted verb on both faces and is forwarded as verb probe with its bot/slot', () => { // 1.6
			for (const face of ['whatsapp', 'telegram'] as const) {
				expect(validateBotRequest(face, { verb: 'probe' })).toEqual({ ok: true, value: { face, verb: 'probe' } });
				expect(validateBotRequest(face, { verb: 'probe', bot: 'ops', slot: 2 })).toEqual({ ok: true, value: { face, verb: 'probe', bot: 'ops', slot: 2 } });
				expect(buildBotCliArgs({ face, verb: 'probe', bot: 'ops', slot: 2 })).toEqual(['probe', '--bot', 'ops', '--slot', '2']);
			}
		});

		it('accepts all 5 WhatsApp verbs and pair options', () => {
			for (const verb of ['status', 'on', 'off', 'pair', 'unpair'] as const) {
				const res = validateBotRequest('whatsapp', { verb, bot: 'whatsapp-1', slot: 2 });
				expect(res).toEqual({ ok: true, value: { face: 'whatsapp', verb, bot: 'whatsapp-1', slot: 2 } });
			}
			const pairRes = validateBotRequest('whatsapp', {
				verb: 'pair',
				bot: 'sales',
				allow: ['6599990001', '6599990002'],
				preset: 'bot-ops',
				slot: 2
			});
			expect(pairRes).toEqual({
				ok: true,
				value: {
					face: 'whatsapp',
					verb: 'pair',
					bot: 'sales',
					allow: ['6599990001', '6599990002'],
					preset: 'bot-ops',
					slot: 2
				}
			});
		});

		it('rejects pair, unpair, allow, and preset on Telegram', () => {
			for (const verb of ['pair', 'unpair']) {
				const res = validateBotRequest('telegram', { verb, bot: 'ops' });
				expect(res.ok).toBe(false);
				if (!res.ok) expect(res.error).toContain('telegram');
			}
			expect(validateBotRequest('telegram', { verb: 'on', allow: ['6599990001'] }).ok).toBe(false);
			expect(validateBotRequest('telegram', { verb: 'on', preset: 'bot-ops' }).ok).toBe(false);
		});

		it('rejects allow and preset on non-pair WhatsApp verbs', () => {
			expect(validateBotRequest('whatsapp', { verb: 'status', allow: ['6599990001'] }).ok).toBe(false);
			expect(validateBotRequest('whatsapp', { verb: 'on', preset: 'bot-ops' }).ok).toBe(false);
		});

		it('rejects shell metacharacters in bot/preset, out-of-range slots, bad allow numbers, and bad faces', () => {
			expect(validateBotRequest('slack', {}).ok).toBe(false);
			expect(validateBotRequest('whatsapp', ['bad']).ok).toBe(false);
			expect(validateBotRequest('whatsapp', 'bad').ok).toBe(false);
			for (const badBot of ['foo;rm', '$(id)', 'Bot1', '1bot', '', 'a b']) {
				expect(validateBotRequest('whatsapp', { verb: 'on', bot: badBot }).ok).toBe(false);
			}
			for (const badSlot of [0, 10, -1, 1.5, '2']) {
				expect(validateBotRequest('whatsapp', { verb: 'status', slot: badSlot }).ok).toBe(false);
			}
			for (const badAllow of [['+6599990001'], ['012345'], ['abc'], ['123'], '6599990001']) {
				expect(validateBotRequest('whatsapp', { verb: 'pair', bot: 'sales', allow: badAllow }).ok).toBe(false);
			}
			expect(validateBotRequest('whatsapp', { verb: 'pair', bot: 'sales', preset: 'Bad;rm' }).ok).toBe(false);
		});
		it('ADR-0133 Amendment 2 (D14): cadence on both faces needs bot + chat + every (task optional), validates the three, and refuses them on every other verb', () => {
			for (const face of ['whatsapp', 'telegram'] as const) {
				expect(validateBotRequest(face, { verb: 'cadence', bot: 'ops', chat: '7349902759', every: '1h', task: 'reply with the word PING only' })).toEqual({
					ok: true,
					value: { face, verb: 'cadence', bot: 'ops', chat: '7349902759', every: '1h', task: 'reply with the word PING only' }
				});
				// a WhatsApp jid is a chat id; OFF is normalised; without a task the key is absent (the bot refuses an arm, not the runner)
				expect(validateBotRequest(face, { verb: 'cadence', bot: 'ops', chat: '6281123456@s.whatsapp.net', every: 'OFF' })).toEqual({
					ok: true,
					value: { face, verb: 'cadence', bot: 'ops', chat: '6281123456@s.whatsapp.net', every: 'off' }
				});
				for (const input of [{ verb: 'cadence', bot: 'ops', chat: '7' }, { verb: 'cadence', bot: 'ops', every: '1h' }, { verb: 'cadence', chat: '7', every: '1h' }]) {
					const res = validateBotRequest(face, input);
					expect(res.ok, JSON.stringify(input)).toBe(false);
					if (!res.ok) expect(res.error).toMatch(/^cadence needs (every|chat|bot)/);
				}
				for (const bad of [{ chat: '7 3' }, { chat: 7 }, { every: 'hourly' }, { every: 3600000 }, { task: '  ' }, { task: 'x'.repeat(1001) }]) {
					expect(validateBotRequest(face, { verb: 'cadence', bot: 'ops', chat: '7', every: '1h', ...bad }).ok, JSON.stringify(bad)).toBe(false);
				}
				// the existing verbs are untouched: the cadence args are refused on every one of them
				for (const verb of ['status', 'probe', 'on', 'off'] as const) {
					expect(validateBotRequest(face, { verb, bot: 'ops', chat: '7' }).ok).toBe(false);
				}
			}
			expect(validateBotRequest('whatsapp', { verb: 'pair', bot: 'sales', every: '1h' }).ok).toBe(false);
			expect(buildBotCliArgs({ face: 'telegram', verb: 'cadence', bot: 'ops', chat: '7349902759', every: '1h', task: 'reply with the word PING only' })).toEqual([
				'cadence', '--bot', 'ops', '--chat', '7349902759', '--every', '1h', '--task', 'reply with the word PING only'
			]);
		});

		it('ADR-0133 Amendment 2 (D17): ctx on both faces needs bot + chat only — every/task are refused — and the argv is ctx --bot --chat', () => {
			for (const face of ['whatsapp', 'telegram'] as const) {
				expect(validateBotRequest(face, { verb: 'ctx', bot: 'ops', chat: '7349902759' })).toEqual({ ok: true, value: { face, verb: 'ctx', bot: 'ops', chat: '7349902759' } });
				expect(validateBotRequest(face, { verb: 'ctx', bot: 'ops', chat: '6281123456@s.whatsapp.net' }).ok).toBe(true); // a jid is a chat id
				for (const input of [{ verb: 'ctx', chat: '7' }, { verb: 'ctx', bot: 'ops' }, { verb: 'ctx', bot: 'ops', chat: '7', every: '1h' }, { verb: 'ctx', bot: 'ops', chat: '7', task: 'x' }, { verb: 'ctx', bot: 'ops', chat: '7 3' }]) {
					const res = validateBotRequest(face, input);
					expect(res.ok, JSON.stringify(input)).toBe(false);
					if (!res.ok) expect(res.error).toMatch(/ctx needs|only supported|invalid chat/);
				}
				// every earlier verb still validates exactly as before
				for (const verb of ['status', 'probe', 'on', 'off'] as const) expect(validateBotRequest(face, { verb, bot: 'ops' }).ok, verb).toBe(true);
				expect(validateBotRequest(face, { verb: 'cadence', bot: 'ops', chat: '7', every: 'off' }).ok).toBe(true);
			}
			expect(buildBotCliArgs({ face: 'telegram', verb: 'ctx', bot: 'ops', chat: '7349902759', slot: 2 })).toEqual(['ctx', '--bot', 'ops', '--chat', '7349902759', '--slot', '2']);
		});
	});

	describe('buildBotCliArgs', () => {
		it('produces exact shell-free argv arrays for every verb', () => {
			expect(buildBotCliArgs({ face: 'whatsapp', verb: 'status' })).toEqual(['status']);
			expect(buildBotCliArgs({ face: 'whatsapp', verb: 'on', bot: 'whatsapp-1' })).toEqual(['on', '--bot', 'whatsapp-1']);
			expect(buildBotCliArgs({ face: 'telegram', verb: 'off', bot: 'ops', slot: 3 })).toEqual(['off', '--bot', 'ops', '--slot', '3']);
			expect(
				buildBotCliArgs({
					face: 'whatsapp',
					verb: 'pair',
					bot: 'sales',
					allow: ['6599990001'],
					preset: 'bot-ops',
					slot: 2
				})
			).toEqual(['pair', '--bot', 'sales', '--allow', '6599990001', '--preset', 'bot-ops', '--slot', '2']);
			expect(buildBotCliArgs({ face: 'whatsapp', verb: 'unpair', bot: 'sales' })).toEqual(['unpair', '--bot', 'sales']);
		});
	});

	describe('faceLocalEnv', () => {
		it('stamps Face loopback DSI_UI and DSI_CONFIG_PATH', () => {
			const explicit = faceLocalEnv({ DSI_UI: 'http://127.0.0.1:5274', PORT: '5274', PATH: '/usr/bin' }, '/Users/op/.dsi/settings.yaml');
			expect(explicit.DSI_UI).toBe('http://127.0.0.1:5274');
			expect(explicit.DSI_CONFIG_PATH).toBe('/Users/op/.dsi/settings.yaml');
			expect(explicit.PATH).toBe('/usr/bin');

			const fromPort = faceLocalEnv({ PORT: '5201' }, '/tmp/settings.yaml');
			expect(fromPort.DSI_UI).toBe('http://127.0.0.1:5201');
			expect(fromPort.DSI_CONFIG_PATH).toBe('/tmp/settings.yaml');

			const fallback = faceLocalEnv({}, '/tmp/settings.yaml');
			expect(fallback.DSI_UI).toBe('http://127.0.0.1:5174');
		});

		it('ADR-0136 D4 (Task 2.4-T): stamps DSI_HOME — the typed value byte-for-byte, else the one resolver (bare → ~/.dsi)', () => {
			const typed = faceLocalEnv({ DSI_HOME: '/Users/op/.dsi-2' }, '/tmp/settings.yaml');
			expect(typed.DSI_HOME).toBe('/Users/op/.dsi-2');
			const prev = process.env.DSI_HOME;
			delete process.env.DSI_HOME;
			try {
				expect(faceLocalEnv({}, '/tmp/settings.yaml').DSI_HOME).toBe(join(homedir(), '.dsi'));
			} finally {
				if (prev !== undefined) process.env.DSI_HOME = prev;
			}
		});
	});

	describe('resolveBotCli', () => {
		it('prefers PATH binary over repo dist/floor-cli.js, then falls back, then returns null', () => {
			const fromPath = resolveBotCli('whatsapp', {
				which: (bin) => (bin === 'dsi-whatsapp' ? '/opt/homebrew/bin/dsi-whatsapp' : null),
				exists: () => true,
				cwd: '/repo'
			});
			expect(fromPath).toEqual({ command: '/opt/homebrew/bin/dsi-whatsapp', prefixArgs: [] });

			const fromRepo = resolveBotCli('telegram', {
				which: () => null,
				exists: (p) => p === '/repo/packages/telegram-bot/dist/floor-cli.js',
				cwd: '/repo',
				execPath: '/usr/local/bin/node'
			});
			expect(fromRepo).toEqual({
				command: '/usr/local/bin/node',
				prefixArgs: ['/repo/packages/telegram-bot/dist/floor-cli.js']
			});

			const missing = resolveBotCli('whatsapp', {
				which: () => null,
				exists: () => false,
				cwd: '/repo'
			});
			expect(missing).toBeNull();
		});
	});

	describe('runBotFloorCli', () => {
		it('returns ok=true and verbatim stdout on exit 0 with Face env and timeout/buffer bounds', async () => {
			const exec = vi.fn(async () => ({
				exitCode: 0,
				stdout: 'slot 2  whatsapp-1  paired  up  pid 32047  http://127.0.0.1:5274\n',
				stderr: ''
			}));
			const res = await runBotFloorCli('whatsapp', { verb: 'status', slot: 2 }, {
				which: () => '/usr/local/bin/dsi-whatsapp',
				env: { PORT: '5274' },
				settingsPath: '/Users/op/.dsi/settings.yaml',
				exec
			});
			expect(res).toEqual({
				ok: true,
				exitCode: 0,
				output: 'slot 2  whatsapp-1  paired  up  pid 32047  http://127.0.0.1:5274',
				stderr: ''
			});
			expect(exec).toHaveBeenCalledWith(
				'/usr/local/bin/dsi-whatsapp',
				['status', '--slot', '2'],
				expect.objectContaining({
					timeout: BOT_CLI_TIMEOUT_MS,
					maxBuffer: BOT_CLI_MAX_BUFFER,
					env: expect.objectContaining({
						DSI_UI: 'http://127.0.0.1:5274',
						DSI_CONFIG_PATH: '/Users/op/.dsi/settings.yaml'
					})
				})
			);
		});

		it('returns errorCode=invalid-args without invoking exec on bad input', async () => {
			const exec = vi.fn();
			const res = await runBotFloorCli('telegram', { verb: 'pair', bot: 'ops' }, {
				which: () => '/usr/local/bin/dsi-telegram',
				exec
			});
			expect(res.ok).toBe(false);
			expect(res.errorCode).toBe('invalid-args');
			expect(exec).not.toHaveBeenCalled();
		});

		it('returns errorCode=cli-missing with install hint when binary is absent', async () => {
			const wa = await runBotFloorCli('whatsapp', { verb: 'status' }, { which: () => null, exists: () => false });
			expect(wa.ok).toBe(false);
			expect(wa.errorCode).toBe('cli-missing');
			expect(wa.output).toContain('dsi web --wa');

			const tg = await runBotFloorCli('telegram', { verb: 'status' }, { which: () => null, exists: () => false });
			expect(tg.ok).toBe(false);
			expect(tg.errorCode).toBe('cli-missing');
			expect(tg.output).toContain('dsi web --tg');
		});

		it('surfaces non-zero CLI refusal with verbatim output and errorCode=exec-error', async () => {
			const res = await runBotFloorCli(
				'whatsapp',
				{ verb: 'pair', bot: 'whatsapp-1' },
				{
					which: () => '/usr/local/bin/dsi-whatsapp',
					exec: async () => ({
						exitCode: 1,
						stdout: 'not pairing: bot whatsapp-1 is already paired',
						stderr: ''
					})
				}
			);
			expect(res).toEqual({
				ok: false,
				exitCode: 1,
				output: 'not pairing: bot whatsapp-1 is already paired',
				stderr: '',
				errorCode: 'exec-error'
			});
		});

		it('reports timeout cleanly with errorCode=timeout', async () => {
			const res = await runBotFloorCli(
				'whatsapp',
				{ verb: 'unpair', bot: 'sales' },
				{
					which: () => '/usr/local/bin/dsi-whatsapp',
					exec: async () => ({
						exitCode: null,
						stdout: 'stopping sales...',
						stderr: '',
						timedOut: true
					})
				}
			);
			expect(res.ok).toBe(false);
			expect(res.exitCode).toBeNull();
			expect(res.errorCode).toBe('timeout');
			expect(res.output).toContain('timed out');
			expect(res.output).toContain('stopping sales...');
		});

		it('executes real shell-free execFile via defaultExec and probes PATH via defaultWhich', async () => {
			// Exercise defaultWhich without throwing regardless of host PATH contents
			const probe = resolveBotCli('whatsapp', { exists: () => false });
			expect(probe === null || typeof probe.command === 'string').toBe(true);

			const dir = mkdtempSync(join(tmpdir(), 'dsi-floor-runner-'));
			try {
				const distDir = join(dir, 'packages', 'whatsapp-bot', 'dist');
				mkdirSync(distDir, { recursive: true });
				const script = join(distDir, 'floor-cli.js');
				writeFileSync(
					script,
					"const args = process.argv.slice(2); if (args[0] === 'off') { console.error('refused'); process.exit(2); } console.log(JSON.stringify({ args, ui: process.env.DSI_UI, cfg: process.env.DSI_CONFIG_PATH }));",
					'utf8'
				);
				const okRes = await runBotFloorCli('whatsapp', { verb: 'status', slot: 2 }, {
					which: () => null,
					cwd: dir,
					env: { PORT: '5201', PATH: process.env.PATH },
					settingsPath: join(dir, 'settings.yaml')
				});
				expect(okRes.ok).toBe(true);
				expect(okRes.exitCode).toBe(0);
				const payload = JSON.parse(okRes.output) as { args: string[]; ui: string; cfg: string };
				expect(payload.args).toEqual(['status', '--slot', '2']);
				expect(payload.ui).toBe('http://127.0.0.1:5201');
				expect(payload.cfg).toBe(join(dir, 'settings.yaml'));

				const failRes = await runBotFloorCli('whatsapp', { verb: 'off', bot: 'sales' }, {
					which: () => null,
					cwd: dir,
					env: { PATH: process.env.PATH },
					settingsPath: join(dir, 'settings.yaml')
				});
				expect(failRes.ok).toBe(false);
				expect(failRes.exitCode).toBe(2);
				expect(failRes.errorCode).toBe('exec-error');
				expect(failRes.output).toContain('refused');
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});
	});
});
