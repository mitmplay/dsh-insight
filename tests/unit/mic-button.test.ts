/**
 * MicButton (ADR-0158 D3, Task 2.2-T): mounted with svelte's `mount()` over a stubbed dictation
 * service and a stubbed `window.isSecureContext`. Copy is read back from the catalogs — no English is hardcoded.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as m from '$lib/paraglide/messages';

const svc = vi.hoisted(() => ({
	state: 'idle' as string,
	seconds: 0,
	status: null as { on: boolean; detail: string } | null,
	start: vi.fn(async () => {}),
	stop: vi.fn(),
	cancel: vi.fn(),
	refreshStatus: vi.fn(async () => {}),
	opts: null as null | { onText: (t: string) => void; onFailure: (r: string) => void }
}));

vi.mock('$lib/services/chat/dictation-service.svelte', async (importOriginal) => {
	const orig = await importOriginal<typeof import('../../src/lib/services/chat/dictation-service.svelte')>();
	return {
		...orig,
		createDictationService: (opts: { onText: (t: string) => void; onFailure: (r: string) => void }) => {
			svc.opts = opts;
			return {
				get state() { return svc.state; },
				get seconds() { return svc.seconds; },
				get status() { return svc.status; },
				start: svc.start,
				stop: svc.stop,
				cancel: svc.cancel,
				refreshStatus: svc.refreshStatus
			};
		}
	};
});

import MicButton from '$lib/components/composer/sibling/MicButton.svelte';

const KEYS = ['micIdle', 'micRecording', 'micTranscribing', 'micVoiceOff', 'micInsecureOrigin', 'micPermissionRefused', 'micFailedTooLong', 'micFailedEmpty', 'micFailedSilent', 'micFailedBudget', 'micFailedEngine', 'micFailedModel', 'micFailedGeneric'];

let instance: ReturnType<typeof mount> | undefined;

function setSecure(value: boolean): void {
	Object.defineProperty(window, 'isSecureContext', { value, configurable: true });
}

const notice = vi.fn();

function render(props: { ontext: (text: string) => void; disabled?: boolean }): HTMLButtonElement {
	instance = mount(MicButton, { target: document.body, props: { ...props, onnotice: notice } });
	return document.querySelector('[data-testid="mic-button"]') as HTMLButtonElement;
}

/** The last line the Mic reported upward (the composer floats it — the button renders no text itself). */
const popover = (): string => {
	const calls = notice.mock.calls as [string | null][];
	return calls.length === 0 ? '' : (calls[calls.length - 1][0] ?? '');
};

beforeEach(() => {
	setSecure(true);
	svc.state = 'idle';
	svc.seconds = 0;
	svc.status = null;
	svc.opts = null;
	svc.start.mockClear();
	svc.stop.mockClear();
	svc.refreshStatus.mockClear();
	notice.mockClear();
});

afterEach(() => {
	if (instance !== undefined) unmount(instance);
	instance = undefined;
	document.body.replaceChildren();
});

describe('MicButton (AC15)', () => {
	it('an insecure origin → the button is disabled and the popover is the micInsecureOrigin string, which names dsi dsh --tls', () => {
		setSecure(false);
		render({ ontext: () => {} });
		flushSync();
		const button = document.querySelector('[data-testid="mic-button"]') as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(popover()).toBe(m.micInsecureOrigin());
		expect(popover()).toContain('dsi dsh --tls');
		expect(button.title).toBe(m.micIdle());
		expect(svc.start).not.toHaveBeenCalled();
	});

	it('voice off → the popover is the micVoiceOff string with the detail, which names dsi dsh --voice', async () => {
		svc.status = { on: false, detail: 'model missing at /x' };
		render({ ontext: () => {} });
		await tick();
		expect(popover()).toBe(m.micVoiceOff({ detail: 'model missing at /x' }));
		expect(popover()).toContain('dsi dsh --voice');
		expect(svc.refreshStatus).toHaveBeenCalled();
	});

	it('a failure model-missing → the popover is the micFailedModel string; the transcript goes out through ontext', () => {
		const ontext = vi.fn();
		const button = render({ ontext });
		expect(popover()).toBe('');
		flushSync(() => svc.opts!.onFailure('model-missing'));
		expect(popover()).toBe(m.micFailedModel());
		flushSync(() => svc.opts!.onText('halo'));
		expect(ontext).toHaveBeenCalledWith('halo');
		expect(popover()).toBe('');
		button.click();
		expect(svc.start).toHaveBeenCalledTimes(1);
	});
});

describe('the catalogs (AC16)', () => {
	it('the twelve mic* keys exist in each of the four catalogs', () => {
		for (const loc of ['en', 'id', 'zh', 'es']) {
			const catalog = JSON.parse(readFileSync(join(import.meta.dirname, '../../messages', loc + '.json'), 'utf8')) as Record<string, string>;
			for (const key of KEYS) expect(catalog[key], loc + '.' + key).toBeTypeOf('string');
		}
	});

	it('no hardcoded English in the component (no text node of four or more letters)', () => {
		const source = readFileSync(join(import.meta.dirname, '../../src/lib/components/composer/sibling/MicButton.svelte'), 'utf8');
		expect(source.match(/>[A-Za-z ]{4,}</g)).toBeNull();
		for (const key of KEYS) expect(source).toContain('m.' + key);
	});
});
