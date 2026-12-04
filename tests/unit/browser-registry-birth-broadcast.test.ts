/**
 * The Glass That Announces Itself (ADR 2026-11-30 D1, task 1.1-T): glass
 * birth is a server-side fact that must be ANNOUNCED, the mirror of the
 * death broadcast (browser-registry-death-broadcast.test.ts).
 * onBirth(listener) fires exactly once per successful open() — local and
 * chassis paths — with { id, ownerSessionId, headless }; a failed/refused
 * open fires nothing. The listener home is the process-global Set (HMR
 * rule): onBirth is REGISTRY-LEVEL, never stored on an entry.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { browserRegistry } from '$lib/server/browser/registry.js';

type GlassBirth = { id: string; ownerSessionId?: string; headless: boolean };

let port = 9551;
const opened: string[] = [];

async function openExtra(opts: Record<string, unknown> = {}): Promise<{ id: string }> {
	const info = await browserRegistry.open({ spawnMcp: false, headless: true, port: port++, ...opts });
	opened.push(info.id);
	return info;
}

afterEach(async () => {
	while (opened.length) await browserRegistry.close(opened.pop() as string);
	vi.unstubAllEnvs();
}, 120_000);

describe('registry birth broadcast (Glass That Announces Itself D1)', () => {
	it('a successful open fires onBirth once with { id, ownerSessionId, headless }', async () => {
		const births: GlassBirth[] = [];
		const off = browserRegistry.onBirth((b) => births.push(b));
		const info = await openExtra({ ownerSessionId: 'sess-owner-1' });
		expect(births).toHaveLength(1);
		expect(births[0]).toEqual({ id: info.id, ownerSessionId: 'sess-owner-1', headless: true });
		off();
	}, 120_000);

	it('an ownerless open still fires — ownerSessionId undefined is legal', async () => {
		const cb = vi.fn();
		const off = browserRegistry.onBirth(cb);
		const info = await openExtra();
		expect(cb).toHaveBeenCalledTimes(1);
		expect(cb).toHaveBeenCalledWith({ id: info.id, ownerSessionId: undefined, headless: true });
		off();
	}, 120_000);

	it('the unsubscribe handle detaches the listener', async () => {
		const cb = vi.fn();
		const off = browserRegistry.onBirth(cb);
		off();
		await openExtra();
		expect(cb).not.toHaveBeenCalled();
	}, 120_000);

	it('two opens fire the listener twice', async () => {
		const cb = vi.fn();
		const off = browserRegistry.onBirth(cb);
		await openExtra();
		await openExtra({ ownerSessionId: 'sess-owner-2' });
		expect(cb).toHaveBeenCalledTimes(2);
		off();
	}, 240_000);

	it('a refused open (unreachable chassis) fires nothing', async () => {
		vi.stubEnv('GLASS_CHASSIS_URL', 'http://127.0.0.1:1');
		const cb = vi.fn();
		const off = browserRegistry.onBirth(cb);
		await expect(browserRegistry.open({ spawnMcp: false, headless: true, port: port++ })).rejects.toThrow(/chassis/);
		expect(cb).not.toHaveBeenCalled();
		off();
	}, 120_000);

	it('a listener that throws cannot break the open path', async () => {
		const bomb = vi.fn(() => { throw new Error('listener bomb'); });
		const second = vi.fn();
		const offA = browserRegistry.onBirth(bomb);
		const offB = browserRegistry.onBirth(second);
		const info = await openExtra();
		expect(second).toHaveBeenCalledTimes(1);
		expect(second).toHaveBeenCalledWith(expect.objectContaining({ id: info.id }));
		offA();
		offB();
	}, 120_000);

	it('the onBirth listener home is process-global, not per-entry (source pin)', () => {
		// ADR-0095 1.2-T: the listener home moved with the ledger to entry-state.ts
		const src = readFileSync('src/lib/server/browser/entry-state.ts', 'utf8');
		expect(src).toContain('__DSI_BROWSER_BIRTH_LISTENERS__');
		expect(src).not.toContain('birthListeners?');
	});

	it('the openViaChassis path contains the fire call (source pin)', () => {
		// ADR-0095 1.7-T/1.8-T: the chassis open lives in birth-chassis.ts, the local open
		// and the re-home branch in birth-local.ts. The class is gone, so the three fire
		// sites are the same three calls without 'this.' - still exactly THREE.
		const chassisSrc = readFileSync('src/lib/server/browser/birth-chassis.ts', 'utf8');
		const localSrc = readFileSync('src/lib/server/browser/birth-local.ts', 'utf8');
		const chassis = chassisSrc.slice(chassisSrc.indexOf('async function openViaChassis'));
		// ADR-0087 1.2: the fire call now stamps the resolved conversationId.
		expect(chassis).toContain('announceBirth(entry, conversationId ?? undefined);');
		// exactly THREE fire sites in the whole registry: the local open, the
		// chassis open, and ADR-0088 D3's delayed re-home announce (the page
		// mounting in the same instant must see it — hence the setTimeout).
		const fires = (localSrc + chassis).match(/announceBirth\(/g) ?? [];
		expect(fires).toHaveLength(3);
		const rehomed = localSrc.slice(localSrc.indexOf('async function rehomedInfo('));
		expect(rehomed).toContain('announceBirth(entry, announceConversation ?? undefined);');
		expect(rehomed).toContain('setTimeout(');
	});
});
