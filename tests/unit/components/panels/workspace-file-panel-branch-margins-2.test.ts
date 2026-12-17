/**
 * WorkspaceFilePanel — branch-margin tests, second pass (coverage
 * pass 2026-12-18). The arms the earlier suites leave dark:
 *   - setEditing from a PREVIEW tab (markdown lands on the raw tab
 *     carrying the fetched text; an html preview keeps its iframe — no
 *     editor exists yet, so the buffer carry reads the fetched text);
 *   - the full-path readout's marker arm (a settings home with NO
 *     '/.dsi' marker never collapses to '~');
 *   - the Index Pulse ring's refusal arms: a refused re-read keeps the
 *     last honest content; a refused / disabled git-status keeps the
 *     last changed answer; a files-less status is an empty list;
 *   - a refused git-map costs repo detection (no stream opens);
 *   - the diff view: a refused / disabled / unreachable HEAD fetch;
 *     an image has no diff host; a markdown preview diff takes the
 *     fetched text as the "to" side; a ring refreshes HEAD (changed,
 *     untracked → the new-file note, refused, unreachable);
 *   - the save guards: a second Save during a save is a no-op, a
 *     vanished editor (preview tab) refuses, a gate that closed
 *     mid-draft refuses even on a synthetic click.
 * fetch is stubbed; the Monaco glue is mocked (the chunk gate).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceFilePanel from '$lib/components/workspace-file/WorkspaceFilePanel.svelte';
import { appConfig, resetAppConfigForTests } from '$lib/services/config/app-config.svelte';
import { reactiveProps } from '../../helpers/reactive-props.svelte.js';

const glueCalls: Array<{ initial: string; language?: string; readOnly?: boolean }> = [];
const glueHandles: Array<{ getValue(): string; setValue(t: string): void }> = [];
const diffCalls: Array<{ original: string; modified: string }> = [];

vi.mock('$lib/components/common/settings-monaco', () => ({
	createTextEditor: (
		_container: HTMLElement,
		initial: string,
		onChange: () => void,
		options?: { language?: string; readOnly?: boolean }
	) => {
		glueCalls.push({ initial, language: options?.language, readOnly: options?.readOnly });
		let value = initial;
		const handle = {
			getValue: () => value,
			setValue: (t: string) => {
				value = t;
				onChange();
			},
			dispose: () => {}
		};
		glueHandles.push(handle);
		return handle;
	},
	createDiffEditor: (_container: HTMLElement, original: string, modified: string) => {
		diffCalls.push({ original, modified });
		return { dispose: () => {} };
	}
}));

/** Minimal EventSource stub (Index Pulse). */
class StubEventSource {
	static instances: StubEventSource[] = [];
	url: string;
	closed = false;
	handlers = new Map<string, Set<(e: { data?: string }) => void>>();
	onerror: (() => void) | null = null;
	readyState = 1;
	constructor(url: string) {
		this.url = url;
		StubEventSource.instances.push(this);
	}
	addEventListener(type: string, cb: (e: { data?: string }) => void): void {
		if (!this.handlers.has(type)) this.handlers.set(type, new Set());
		this.handlers.get(type)!.add(cb);
	}
	close(): void {
		this.closed = true;
	}
	emit(type: string, data?: string): void {
		for (const cb of this.handlers.get(type) ?? []) cb({ data });
	}
}

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response> | never;

/** Every URL goes to the per-test handler (see routes()). */
function stubFetch(handler: Handler) {
	vi.stubGlobal(
		'fetch',
		vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init))) as typeof fetch
	);
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const FILE = { ok: true, file: { text: 'const a = 1;', eof: true } };

function mountPanel(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(WorkspaceFilePanel, {
		target,
		props: { sessionId: 's1', path: 'notes.txt', root: '/ws/a', onclose: () => {}, ...props }
	});
	flushSync();
	const api = {
		target,
		q: <T extends Element = Element>(sel: string): T | null => target.querySelector<T>(sel),
		settle: async () => {
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
		},
		click: (sel: string) => {
			const el = api.q<HTMLButtonElement>(sel);
			if (!el) throw new Error('missing ' + sel);
			el.click();
			flushSync();
		},
		cleanup: () => {
			unmount(instance);
			target.remove();
		}
	};
	return api;
}

beforeEach(() => {
	resetAppConfigForTests();
	vi.stubGlobal('EventSource', StubEventSource as unknown as typeof EventSource);
});

afterEach(() => {
	glueCalls.length = 0;
	glueHandles.length = 0;
	diffCalls.length = 0;
	StubEventSource.instances.length = 0;
	resetAppConfigForTests();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

/** The canned gate answers (gate OPEN, root IS a repo), the read, and HEAD; a
 *  test's per-URL overrides win. */
function routes(overrides: Record<string, (url: string) => Response | Promise<Response>> = {}): Handler {
	return (url, init) => {
		for (const [needle, reply] of Object.entries(overrides)) {
			if (url.includes(needle)) return reply(url);
		}
		if (url.includes('/api/workspace/write-gate')) return json({ ok: true, enabled: true });
		if (url.includes('/api/workspace/git-map')) {
			return json({ ok: true, enabled: true, rootIsRepo: true, repos: {} });
		}
		if (url.includes('/api/workspace/git-status')) {
			return json({ ok: true, enabled: true, truncated: false, files: [] });
		}
		if (url.includes('/api/dsh/workspace-file')) return json(FILE);
		if (url.includes('/api/workspace/git-file-head')) return json({ ok: true, enabled: true, head: 'HEAD A' });
		if (url.includes('/api/workspace/file-write')) return json({ ok: true, written: true });
		return json({ ok: true });
	};
}

const readText = (): string => glueHandles[glueHandles.length - 1]!.getValue();
const writes = (): string[] =>
	(vi.mocked(fetch).mock.calls as unknown as Array<[RequestInfo | URL]>)
		.map((c) => String(c[0]))
		.filter((u) => u.includes('/api/workspace/file-write'));

describe('WorkspaceFilePanel — the fetch-identity key guard (ADR-0047)', () => {
	it('a value-equal re-run of the identity effect refetches nothing and disposes nothing', async () => {
		// Svelte skips same-primitive prop writes, so the value-equal re-run the
		// floor drag produces is reproduced with a boxed sessionId: a NEW prop
		// identity whose fetch key is the SAME string.
		const reads = (): number =>
			(vi.mocked(fetch).mock.calls as unknown as Array<[RequestInfo | URL]>)
				.map((c) => String(c[0]))
				.filter((u) => u.includes('/api/dsh/workspace-file')).length;
		stubFetch(routes());
		const props = reactiveProps({ sessionId: 's1', path: 'a.ts', root: '/ws/a', onclose: () => {} });
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(WorkspaceFilePanel, { target, props });
		flushSync();
		await new Promise((r) => setTimeout(r, 0));
		flushSync();
		await new Promise((r) => setTimeout(r, 0));
		flushSync();
		expect(reads()).toBe(1);
		expect(glueCalls).toHaveLength(1);

		props.sessionId = new String('s1') as unknown as string; // same key, new identity
		flushSync();
		await new Promise((r) => setTimeout(r, 0));
		flushSync();
		expect(reads()).toBe(1); // the guard: no refetch
		expect(glueCalls).toHaveLength(1); // and the editor was never rebuilt
		unmount(instance);
		target.remove();
	});
});

describe('WorkspaceFilePanel — setEditing from a preview tab', () => {
	it('markdown: Edit from the preview tab lands on the raw tab carrying the fetched text', async () => {
		stubFetch(routes());
		const view = mountPanel({ path: 'doc.md' });
		await view.settle();
		expect(glueCalls).toHaveLength(0); // the preview tab has no editor
		expect(view.q('[data-testid="tab-edit"]')).not.toBeNull();
		view.click('[data-testid="file-edit"]');
		await view.settle();
		expect(view.q<HTMLButtonElement>('[data-testid="tab-edit"]')!.getAttribute('aria-selected')).toBe('true');
		expect(glueCalls).toHaveLength(1);
		expect(glueCalls[0]!.initial).toBe('const a = 1;'); // the carry read the fetched text
		view.cleanup();
	});

	it('html: Edit keeps the sandboxed preview — there is no editor to make writable', async () => {
		stubFetch(routes());
		const view = mountPanel({ path: 'page.html' });
		await view.settle();
		expect(view.q('[data-testid="file-html-frame"]')).not.toBeNull();
		view.click('[data-testid="file-edit"]');
		await view.settle();
		expect(glueCalls).toHaveLength(0); // isMarkdown is false: the preview tab stays
		expect(view.q('[data-testid="file-html-frame"]')).not.toBeNull();
		expect(glueHandles).toHaveLength(0);
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — the full-path readout marker arm', () => {
	it('a real home collapses to ~; a settings home WITHOUT the /.dsi marker keeps the bare path', async () => {
		stubFetch(routes());
		appConfig().settingsHomes.dsi = '/home/op/.dsi';
		const collapsed = mountPanel({ root: '/home/op/.dsi/sub/', path: 'docs/x.md' });
		await collapsed.settle();
		expect(collapsed.target.textContent).toContain('~/.dsi/sub/docs/x.md');
		collapsed.cleanup();

		appConfig().settingsHomes.dsi = '/opt/tree'; // no marker → null home
		const bare = mountPanel({ root: '/home/op/other', path: 'docs/x.md' });
		await bare.settle();
		expect(bare.target.textContent).toContain('/home/op/other/docs/x.md');
		expect(bare.target.textContent).not.toContain('~/');
		bare.cleanup();
	});
});

describe('WorkspaceFilePanel — Index Pulse refusal arms', () => {
	it('a refused re-read keeps the last honest content (no stale note, buffer untouched)', async () => {
		let refused = false;
		stubFetch(
			routes({
				'/api/dsh/workspace-file': () => (refused ? json({ ok: false }) : json(FILE))
			})
		);
		const view = mountPanel();
		await view.settle();
		StubEventSource.instances[0]!.emit('generation', '5'); // connect baseline
		await view.settle();
		refused = true;
		StubEventSource.instances[0]!.emit('generation', '6');
		await view.settle();
		expect(readText()).toBe('const a = 1;');
		expect(view.q('[data-testid="file-stale-external"]')).toBeNull();
		view.cleanup();
	});

	it('a refused, a disabled, and a files-less git-status all keep the changed answer; a listing flips it', async () => {
		let status: unknown = { ok: false };
		stubFetch(
			routes({
				'/api/workspace/git-status': () => json(status)
			})
		);
		const view = mountPanel();
		await view.settle();
		const es = StubEventSource.instances[0]!;
		const ring = async (gen: string) => {
			es.emit('generation', gen);
			await view.settle();
		};
		await ring('5'); // baseline
		await ring('6'); // ok:false → keep (unchanged)
		status = { ok: true, enabled: false };
		await ring('7'); // disabled → keep
		status = { ok: true, enabled: true }; // no files array at all
		await ring('8');
		expect(view.q('[data-testid="file-view-diff"]')).toBeNull(); // changed stayed false
		status = { ok: true, enabled: true, files: [{ path: 'notes.txt' }] };
		await ring('9');
		expect(view.q('[data-testid="file-view-diff"]')).not.toBeNull(); // the toggle appears
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — a refused git-map', () => {
	it('costs repo detection only: no enclosing repo, no stream; the desk stays writable', async () => {
		stubFetch(routes({ '/api/workspace/git-map': () => json({ ok: false }) }));
		const view = mountPanel();
		await view.settle();
		expect(StubEventSource.instances).toHaveLength(0);
		expect(view.q('[data-testid="file-edit"]')).not.toBeNull();
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — the diff view margins', () => {
	const head = (reply: unknown) => routes({ '/api/workspace/git-file-head': () => json(reply) });

	it('a refused HEAD and a disabled git answer both leave the diff unmounted (no caption either)', async () => {
		stubFetch(head({ ok: false }));
		const refused = mountPanel({ view: 'diff' });
		await refused.settle();
		expect(diffCalls).toHaveLength(0);
		expect(refused.q('[data-testid="file-diff-new-file"]')).toBeNull();
		refused.cleanup();

		stubFetch(head({ ok: true, enabled: false }));
		const disabled = mountPanel({ view: 'diff' });
		await disabled.settle();
		expect(diffCalls).toHaveLength(0);
		disabled.cleanup();
	});

	it('an unreachable HEAD fetch degrades honestly: empty original, the new-file caption, diff still mounts', async () => {
		stubFetch(routes({ '/api/workspace/git-file-head': () => Promise.reject(new Error('down')) }));
		const view = mountPanel({ view: 'diff' });
		await view.settle();
		expect(diffCalls).toHaveLength(1);
		expect(diffCalls[0]!.original).toBe('');
		expect(diffCalls[0]!.modified).toBe('const a = 1;'); // the live editor buffer
		expect(view.q('[data-testid="file-diff-new-file"]')).not.toBeNull();
		view.cleanup();
	});

	it('an image has no diff host — the diff never mounts', async () => {
		stubFetch(routes());
		const view = mountPanel({ path: 'logo.png', view: 'diff' });
		await view.settle();
		expect(view.q('[data-testid="file-image"]')).not.toBeNull();
		expect(view.q('[data-testid="file-diff-view"]')).toBeNull();
		expect(diffCalls).toHaveLength(0);
		view.cleanup();
	});

	it('a markdown PREVIEW diff takes the fetched text as the "to" side (no editor exists)', async () => {
		stubFetch(routes({ '/api/dsh/workspace-file': () => json({ ok: true, file: { text: '# md', eof: true } }) }));
		const view = mountPanel({ path: 'doc.md', view: 'diff' });
		await view.settle();
		expect(glueCalls).toHaveLength(0);
		expect(diffCalls).toHaveLength(1);
		expect(diffCalls[0]).toEqual({ original: 'HEAD A', modified: '# md' });
		view.cleanup();
	});

	it('a ring refreshes HEAD: changed → remount; refused / disabled / unreachable → keep; untracked → the empty original', async () => {
		let reply: () => Response | Promise<Response> = () => json({ ok: true, enabled: true, head: 'HEAD A' });
		stubFetch(routes({ '/api/workspace/git-file-head': () => reply() }));
		const view = mountPanel({ view: 'diff' });
		await view.settle();
		expect(diffCalls).toHaveLength(1);
		const es = StubEventSource.instances[0]!;
		const ring = async (gen: string) => {
			es.emit('generation', gen);
			await view.settle();
		};
		await ring('5'); // baseline
		reply = () => json({ ok: true, enabled: true, head: 'HEAD B' });
		await ring('6');
		expect(diffCalls).toHaveLength(2);
		expect(diffCalls[1]!.original).toBe('HEAD B');
		reply = () => json({ ok: false });
		await ring('7');
		reply = () => json({ ok: true, enabled: false });
		await ring('8');
		reply = () => Promise.reject(new Error('down'));
		await ring('9');
		expect(diffCalls).toHaveLength(2); // every refusal kept the last honest before-version
		expect(view.q('[data-testid="file-diff-new-file"]')).toBeNull();
		reply = () => json({ ok: true, enabled: true, head: null }); // untracked
		await ring('10');
		expect(diffCalls).toHaveLength(3);
		expect(diffCalls[2]!.original).toBe('');
		expect(view.q('[data-testid="file-diff-new-file"]')).not.toBeNull();
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — the save guards', () => {
	async function draft(view: ReturnType<typeof mountPanel>) {
		view.click('[data-testid="file-edit"]');
		await view.settle();
		glueHandles[glueHandles.length - 1]!.setValue('a draft');
		await view.settle();
	}

	it('a second Save while the first is in flight is a no-op — ONE file-write POST', async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		stubFetch(
			routes({
				'/api/workspace/file-write': async () => {
					await gate;
					return json({ ok: true, written: true });
				}
			})
		);
		const view = mountPanel();
		await view.settle();
		await draft(view);
		const save = view.q<HTMLButtonElement>('[data-testid="file-save"]')!;
		save.click();
		flushSync();
		expect(writes()).toHaveLength(1);
		expect(view.q<HTMLButtonElement>('[data-testid="file-save"]')!.disabled).toBe(true);
		view.click('[data-testid="file-save"]'); // saving → refused by the guard
		expect(writes()).toHaveLength(1);
		release();
		await view.settle();
		expect(view.q('[data-testid="file-stale"]')).not.toBeNull(); // saved receipt
		view.cleanup();
	});

	it('a draft whose editor was swapped for the preview tab has nothing to POST — Save refuses', async () => {
		stubFetch(routes());
		const view = mountPanel({ path: 'doc.md' });
		await view.settle();
		await draft(view);
		expect(view.q('[data-testid="file-dirty"]')).not.toBeNull();
		view.click('[data-testid="tab-preview"]'); // the editor dies; the draft flag survives
		await view.settle();
		expect(glueCalls).toHaveLength(1);
		expect(view.q('[data-testid="file-save"]')).not.toBeNull();
		view.click('[data-testid="file-save"]');
		await view.settle();
		expect(writes()).toHaveLength(0);
		view.cleanup();
	});

	it('a gate that closes mid-draft disarms Save — even a synthetic click on the disabled verb refuses', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let open = true;
		stubFetch(routes({ '/api/workspace/write-gate': () => json({ ok: true, enabled: open }) }));
		const view = mountPanel();
		await view.settle();
		await draft(view);
		open = false;
		vi.advanceTimersByTime(30_000); // the heartbeat re-asks the gate
		await view.settle();
		const save = view.q<HTMLButtonElement>('[data-testid="file-save"]')!;
		expect(save.disabled).toBe(true);
		expect(view.q('[data-testid="file-readonly"]')).not.toBeNull();
		save.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await view.settle();
		expect(writes()).toHaveLength(0);
		view.cleanup();
	});
});
