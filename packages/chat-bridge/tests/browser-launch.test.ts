import { describe, expect, it } from 'vitest';

import { canAutoOpenBrowser, pairUrlFor, type BrowserLaunchContext } from '../src/browser-launch.ts';

function ctx(over: Partial<BrowserLaunchContext> = {}): BrowserLaunchContext {
	return {
		platform: 'darwin',
		env: {},
		hasOpener: () => true,
		isOrbStackGuest: false,
		...over
	};
}

describe('pairUrlFor (ADR-0117 D4)', () => {
	it('rewrites 127.0.0.1 to localhost and appends ?bot=<encoded>', () => {
		expect(pairUrlFor('http://127.0.0.1:5174', 'whatsapp-1')).toBe('http://localhost:5174/pair?bot=whatsapp-1');
		expect(pairUrlFor('http://127.0.0.1:5201/', 'sales')).toBe('http://localhost:5201/pair?bot=sales');
	});

	it('preserves custom hostnames and URL-encodes bot names', () => {
		expect(pairUrlFor('http://dsi.local:5174/some/path', 'bot a/b')).toBe('http://dsi.local:5174/pair?bot=bot%20a%2Fb');
		expect(pairUrlFor('https://localhost:8443', 'whatsapp-1')).toBe('https://localhost:8443/pair?bot=whatsapp-1');
	});
});

describe('canAutoOpenBrowser (ADR-0117 D4)', () => {
	it('opens on desktop macOS, Windows, and Linux with display and opener', () => {
		const mac = canAutoOpenBrowser(ctx({ platform: 'darwin' }));
		expect(mac.open).toBe(true);
		if (mac.open) {
			expect(mac.cmd).toBe('open');
			expect(mac.args('http://localhost:5174/pair?bot=wa')).toEqual(['http://localhost:5174/pair?bot=wa']);
		}

		const win = canAutoOpenBrowser(ctx({ platform: 'win32' }));
		expect(win.open).toBe(true);
		if (win.open) {
			expect(win.cmd).toBe('cmd');
			expect(win.args('http://localhost:5174/pair?bot=wa')).toEqual(['/c', 'start', '', 'http://localhost:5174/pair?bot=wa']);
		}

		const lin = canAutoOpenBrowser(ctx({ platform: 'linux', env: { DISPLAY: ':0' } }));
		expect(lin.open).toBe(true);
		if (lin.open) {
			expect(lin.cmd).toBe('xdg-open');
			expect(lin.args('http://localhost:5174/pair?bot=wa')).toEqual(['http://localhost:5174/pair?bot=wa']);
		}

		const wayland = canAutoOpenBrowser(ctx({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }));
		expect(wayland.open).toBe(true);
	});

	it('refuses when DSI_NO_BROWSER is 1 or true', () => {
		expect(canAutoOpenBrowser(ctx({ env: { DSI_NO_BROWSER: '1' } }))).toEqual({ open: false, reason: 'DSI_NO_BROWSER is set' });
		expect(canAutoOpenBrowser(ctx({ env: { DSI_NO_BROWSER: 'true' } }))).toEqual({ open: false, reason: 'DSI_NO_BROWSER is set' });
		expect(canAutoOpenBrowser(ctx({ env: { DSI_NO_BROWSER: '0' } })).open).toBe(true);
	});

	it('refuses over SSH (SSH_CONNECTION, SSH_CLIENT, SSH_TTY)', () => {
		for (const key of ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) {
			const res = canAutoOpenBrowser(ctx({ platform: 'linux', env: { DISPLAY: ':0', [key]: '1' } }));
			expect(res, key).toEqual({ open: false, reason: 'SSH session detected' });
		}
	});

	it('refuses inside OrbStack Linux guests (marker file or ORBSTACK env) even if DISPLAY is set', () => {
		expect(canAutoOpenBrowser(ctx({ platform: 'linux', env: { DISPLAY: ':0' }, isOrbStackGuest: true }))).toEqual({
			open: false,
			reason: 'OrbStack Linux VM'
		});
		expect(canAutoOpenBrowser(ctx({ platform: 'linux', env: { DISPLAY: ':0', ORBSTACK: '1' } }))).toEqual({
			open: false,
			reason: 'OrbStack Linux VM'
		});
	});

	it('refuses on headless Linux without DISPLAY or WAYLAND_DISPLAY', () => {
		expect(canAutoOpenBrowser(ctx({ platform: 'linux', env: {} }))).toEqual({
			open: false,
			reason: 'headless Linux (no DISPLAY or WAYLAND_DISPLAY)'
		});
	});

	it('refuses when the platform opener is missing from PATH', () => {
		expect(canAutoOpenBrowser(ctx({ platform: 'darwin', hasOpener: () => false }))).toEqual({
			open: false,
			reason: 'browser opener "open" not found on PATH'
		});
		expect(canAutoOpenBrowser(ctx({ platform: 'linux', env: { DISPLAY: ':0' }, hasOpener: () => false }))).toEqual({
			open: false,
			reason: 'browser opener "xdg-open" not found on PATH'
		});
	});
});
