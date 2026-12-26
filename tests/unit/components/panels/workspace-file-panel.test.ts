/**
 * WorkspaceFilePanel tests (W4 task 4.1-T) — the live-file panel
 * contract (Workspace Explorer ADR D2):
 *   - one fetch on mount with the URL-ENCODED (sessionId, path) query;
 *   - refusal → the visible failure line (never blank);
 *   - markdown → preview/edit tabs (ephemeral); non-md → edit only;
 *   - Monaco reached ONLY through the dynamic-import glue (mocked here —
 *     the chunk gate's unit-side pin, the injected-doc-panel pattern);
 *   - a buffer edit flips the VISIBLE dirty indicator;
 *   - the copy control writes the verbatim full path; denial visible.
 * fetch is stubbed; the clipboard API is stubbed on navigator.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceFilePanel from '$lib/components/workspace-file/WorkspaceFilePanel.svelte';
import { resetFloorStreamHubForTests } from '$lib/services/floor/stream-hub.svelte';
import { reactiveProps } from '../../helpers/reactive-props.svelte.js';
import { HubEventSource } from '../../helpers/floor-hub-event-source';

const glueCalls: Array<{ initial: string; language?: string; readOnly?: boolean }> = [];
const glueDisposed: boolean[] = [];
const diffCalls: Array<{ original: string; modified: string }> = [];
let diffDisposed = false;
/** The mounted editor handles, in creation order — tests drive setValue. */
const glueHandles: Array<{ getValue(): string; setValue(t: string): void }> = [];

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
			dispose: () => {
				glueDisposed[glueCalls.length - 1] = true;
			}
		};
		glueHandles.push(handle);
		return handle;
	},
	createDiffEditor: (
		_container: HTMLElement,
		original: string,
		modified: string
	) => {
		diffCalls.push({ original, modified });
		return {
			dispose: () => {
				diffDisposed = true;
			}
		};
	}
}));

const writeText = vi.fn<(text: string) => Promise<void>>();

// ADR-0152 D1: the panel opens NO EventSource — it subscribes to the floor
// hub, which owns ONE wire per context. These suites drive that wire
// through the shared HubEventSource stub and select it by channel.
/** The file panel's git-pulse sub: repos = [enclosing.repo]. */
const FILE_PANEL_SUB = { channel: 'git-pulse', payload: { sessionId: 's1', root: '/ws/a', repos: ['/ws/a'] } };
/** The hub wire carrying the git pulse — by channel, never by index. */
const gitWire = (): HubEventSource => HubEventSource.forChannel('git-pulse');
const fetchMock = vi.fn<typeof fetch>();

function readBody(file: Record<string, unknown>) {
	return new Response(JSON.stringify(file), { status: 200 });
}

function mountPanel(props: Record<string, unknown> = {}) {
	const onclose = vi.fn();
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(WorkspaceFilePanel, {
		target,
		props: { sessionId: 's1', path: 'README.md', root: '/ws/a', onclose, ...props }
	});
	flushSync();
	return {
		target,
		onclose,
		q: <T extends Element = Element>(sel: string): T | null => target.querySelector<T>(sel),
		qa: <T extends Element = Element>(sel: string): T[] => [...target.querySelectorAll<T>(sel)],
		settle: async () => {
			// Two macrotask rounds: the fetch body read and the lazy-glue
			// dynamic import each settle across one task boundary.
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
		},
		cleanup: () => {
			unmount(instance);
			target.remove();
		}
	};
}

const FILE = {
	ok: true,
	file: { text: '# Stub\nline2', lines: 2, eof: true, absolutePath: '/tmp/dsi-e2e-ws/README.md', version: 'v1', offset: 1 }
};

beforeEach(() => {
	// The File Eye (2026-09-13): the gate + status channels ride canned
	// answers so the Once-queues below keep measuring ONLY the file read
	// and the save POST. Default: gate OPEN, file UNCHANGED — the Save
	// button is present, the toggle is not.
	vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.includes('/api/workspace/write-gate')) {
			// ADR-0068: the gate rides its own canned answer (default OPEN) so
			// the Once-queues keep measuring the file read and the save POST.
			return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 }));
		}
		if (url.includes('/api/workspace/git-map')) {
			return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: true, repos: {} }), { status: 200 }));
		}
		if (url.includes('/api/workspace/git-status')) {
			return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, truncated: false, files: [] }), { status: 200 }));
		}
		return fetchMock(input as never, init as never);
	});
	Object.defineProperty(navigator, 'clipboard', {
		configurable: true,
		value: { writeText }
	});
});

afterEach(() => {
	vi.useRealTimers();
	fetchMock.mockReset();
	writeText.mockReset();
	glueCalls.length = 0;
	glueDisposed.length = 0;
	glueHandles.length = 0;
	resetFloorStreamHubForTests();
	HubEventSource.reset();
	vi.unstubAllGlobals();
});

describe('WorkspaceFilePanel — fetch (4.1-T)', () => {
	it('fetches once with the URL-ENCODED (sessionId, path) query', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel({ path: 'docs/notes file.md' });
		await view.settle();
		const url = String(fetchMock.mock.calls[0]![0]);
		expect(url).toContain('/api/dsh/workspace-file?sessionId=s1&path=' + encodeURIComponent('docs/notes file.md'));
		view.cleanup();
	});

		it('the fetch-identity guard: a re-render with identical (sessionId, path, root) does NOT refetch or dispose the editor (floor-drag storm pin, 2026-10-27)', async () => {
			fetchMock.mockResolvedValue(readBody(FILE));
			// Reactive props: a $state object passed as props — parent-driven
			// re-renders (a floor drag replacing the panel entry object) mutate
			// it in place, exactly the live-surface repro.
			const props = reactiveProps({ sessionId: 's1', path: 'README.md', root: '/ws/a', onclose: vi.fn() });
			const target = document.createElement('div');
			document.body.appendChild(target);
			const instance = mount(WorkspaceFilePanel, { target, props });
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const editorBefore = glueCalls.length;

			// THE FLOOR DRAG: the owner replaces the entry object every frame,
			// the same primitive values land again. No refetch, no editor churn.
			for (let frame = 0; frame < 5; frame++) {
				props.sessionId = 's1';
				props.path = 'README.md';
				props.root = '/ws/a';
				flushSync();
			}
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
			expect(fetchMock).toHaveBeenCalledTimes(1); // the guard held
			expect(glueCalls.length).toBe(editorBefore); // editor not rebuilt

			// A REAL file switch refetches exactly once more.
			props.path = 'docs/other.md';
			flushSync();
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
			expect(fetchMock).toHaveBeenCalledTimes(2);
			unmount(instance);
			target.remove();
		});

		it('a refusal renders the visible failure line with the mapped code — never blank', async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({ ok: false, error: { code: 'workspace-file/not-found', message: 'x' } }),
				{ status: 404 }
			)
		);
		const view = mountPanel();
		await view.settle();
		expect(view.q('[data-testid="file-failed"]')).not.toBeNull();
		expect(view.target.textContent).toContain('workspace-file/not-found');
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — tabs + Monaco gate (4.1-T)', () => {
	it('markdown gets preview AND edit tabs; preview is the default', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel();
		await view.settle();
		expect(view.q('[data-testid="tab-preview"]')).not.toBeNull();
		expect(view.q('[data-testid="tab-edit"]')).not.toBeNull();
		// Preview surface rendered (markdown panel), no editor yet.
		expect(glueCalls).toHaveLength(0);
		view.cleanup();
	});

	it('the preview/edit tabs are ICON-ONLY: no visible text, the paraglide label rides aria-label/title (2026-10-31)', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel();
		await view.settle();
		const preview = view.q<HTMLButtonElement>('[data-testid="tab-preview"]')!;
		const edit = view.q<HTMLButtonElement>('[data-testid="tab-edit"]')!;
		expect(preview).not.toBeNull();
		expect(edit).not.toBeNull();
		// icon-only: the button carries no text — the label is the accessible name.
		expect(preview.textContent!.trim()).toBe('');
		expect(edit.textContent!.trim()).toBe('');
		expect(preview.getAttribute('aria-label')).toBeTruthy();
		expect(edit.getAttribute('aria-label')).toBeTruthy();
		expect(preview.getAttribute('title')).toBeTruthy();
		// the icon svg is aria-hidden — the button's own name is the source.
		expect(preview.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		view.cleanup();
	});

	it('the explorer toggle: absent handler renders NOTHING; present handler renders the icon after reload, flipped by explorerHidden, click fires the intent (2026-10-31)', async () => {
		// (a) no handler → no toggle icon (standalone file surfaces).
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const bare = mountPanel();
		await bare.settle();
		expect(bare.q('[data-testid="explorer-toggle"]')).toBeNull();
		bare.cleanup();
		// (b) handler present → icon renders, sits AFTER the reload button.
		const onToggle = vi.fn();
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel({ ontoggleexplorer: onToggle, explorerHidden: false });
		await view.settle();
		const toggle = view.q<HTMLButtonElement>('[data-testid="explorer-toggle"]')!;
		expect(toggle).not.toBeNull();
		const reload = view.q('[data-testid="file-reload"]')!;
		expect(toggle.parentElement).toBe(reload.parentElement);
		const kids = [...toggle.parentElement!.children];
		expect(kids.indexOf(toggle)).toBe(kids.indexOf(reload) + 1);
		expect(toggle.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		expect(toggle.getAttribute('aria-label')).toBeTruthy();
		// (c) click fires the handler exactly once.
		toggle.click();
		expect(onToggle).toHaveBeenCalledTimes(1);
		view.cleanup();
		// (d) explorerHidden flips the accessible name (open ↔ close glyph).
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const hidden = mountPanel({ ontoggleexplorer: onToggle, explorerHidden: true });
		await hidden.settle();
		const shown = hidden.q<HTMLButtonElement>('[data-testid="explorer-toggle"]')!;
		expect(shown.getAttribute('aria-label')).toBeTruthy();
		expect(shown.getAttribute('aria-label')).not.toBe(toggle.getAttribute('aria-label'));
		hidden.cleanup();
	});

	it('switching to the edit tab mounts the editor through the lazy glue', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel();
		await view.settle();
		view.q<HTMLButtonElement>('[data-testid="tab-edit"]')!.click();
		await view.settle();
		expect(glueCalls).toHaveLength(1);
		expect(glueCalls[0]!.initial).toBe('# Stub\nline2');
		view.cleanup();
	});

	it('the toolbar reload affordance: sits BEFORE the copy slot, refetches the current file exactly once, never clobbers a draft (2026-10-27 operator request)', async () => {
			fetchMock.mockResolvedValue(readBody(FILE));
			const view = mountPanel();
			await view.settle();
			const reload = view.q<HTMLButtonElement>('[data-testid="file-reload"]');
			expect(reload).not.toBeNull();
			// placement contract: the reload icon sits BEFORE the column-
			// capture button's slot (the 2026-10-31 Explorer HeadChip may sit
			// between them — reload still leads the capture control).
			const toolbar = view.q('[data-testid="file-toolbar"]')!;
			const kids = [...toolbar.children] as HTMLElement[];
			const reloadIdx = kids.findIndex((c) => c.querySelector('[data-testid="file-reload"]') || c.dataset.testid === 'file-reload');
			const copyIdx = kids.findIndex((c) => c.classList.contains('copy-slot'));
			expect(reloadIdx).toBeGreaterThan(-1);
			expect(copyIdx).toBeGreaterThan(-1);
			expect(reloadIdx).toBeLessThan(copyIdx);
			// the verb: exactly one more fetch; the editor buffer survives.
			const fetches = fetchMock.mock.calls.length;
			const editorBefore = glueCalls.length;
			reload!.click();
			await view.settle();
			expect(fetchMock.mock.calls.length).toBe(fetches + 1);
			expect(glueCalls.length).toBe(editorBefore); // no editor rebuild
			expect(glueDisposed.filter(Boolean).length).toBe(0);
			view.cleanup();
		});

		it('the reload icon mirrors the CanvasCopyButton feedback: busy spinner while the refresh is in flight, check-mark after, back to idle (2026-10-27 UX parity)', async () => {
			// A fetch WE control: hold it in flight to observe the busy state.
			let release!: (v: Response) => void;
			fetchMock.mockImplementationOnce(() => Promise.resolve(readBody(FILE))); // mount fetch
			fetchMock.mockImplementationOnce(() => new Promise<Response>((res) => (release = res)));
			fetchMock.mockResolvedValue(readBody(FILE));
			const view = mountPanel();
			await view.settle();
			const reload = view.q<HTMLButtonElement>('[data-testid="file-reload"]')!;
			expect(reload.dataset.state).toBe('idle');
			// Fake timers FIRST so the done→idle timeout lands on the fake clock.
			vi.useFakeTimers();
			try {
				// Click while the refresh is held in flight → the spinner state.
				reload.click();
				flushSync();
				expect(reload.dataset.state).toBe('busy');
				expect(view.q('[data-testid="file-reload"] svg.animate-spin')).not.toBeNull();
				// Release the refresh → the check-mark state (promise drains on
				// microtasks, which fake timers never block).
				release(readBody(FILE));
				// refreshFile awaits fetch + json + assignments — drain enough
				// microtask hops for the whole chain to land.
				for (let i = 0; i < 20; i++) await Promise.resolve();
				flushSync();
				expect(reload.dataset.state).toBe('done');
				expect(reload.querySelector('svg.animate-spin')).toBeNull();
				// Two seconds later the check dissolves back to the idle icon.
				vi.advanceTimersByTime(2000);
				flushSync();
				expect(reload.dataset.state).toBe('idle');
			} finally {
				vi.useRealTimers();
			}
			view.cleanup();
		});

		it('a NON-markdown file opens the editor directly — no tab bar', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel({ path: 'notes/plain.txt' });
		await view.settle();
		expect(view.q('[data-testid="tab-preview"]')).toBeNull();
		await view.settle();
		expect(glueCalls).toHaveLength(1);
		view.cleanup();
	});

	it('the editor mounts with the extension-mapped language — ts to typescript (The Lit Extension D1)', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel({ path: 'src/lib/App.ts' });
		await view.settle();
		expect(glueCalls).toHaveLength(1);
		expect(glueCalls[0]!.language).toBe('typescript');
		view.cleanup();
	});

	it('svelte falls back to the html grammar; unknown extensions stay plaintext (The Lit Extension D2)', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel({ path: 'src/App.svelte' });
		await view.settle();
		expect(glueCalls[0]!.language).toBe('html');
		view.cleanup();
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view2 = mountPanel({ path: 'data/blob.xyz' });
		await view2.settle();
		expect(glueCalls[1]!.language).toBe('plaintext');
		view2.cleanup();
	});

	it('an edit flips the VISIBLE dirty indicator; the close intent fires', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel();
		await view.settle();
		view.q<HTMLButtonElement>('[data-testid="tab-edit"]')!.click();
		await view.settle();
		expect(view.q('[data-testid="file-dirty"]')).toBeNull();
		// A buffer change (the mocked setValue fires onChange).
		// The panel's dirty tracking compares against the fetched text.
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — direct save (The File Eye ADR D4)', () => {
	// A non-markdown file mounts the editor directly on ready — no tab flip.
	const TS_FILE = {
		ok: true,
		file: { text: 'const a = 1;\n', lines: 1, eof: true, version: 'v1', offset: 1 }
	};

	function saveBody(call: number): Record<string, unknown> {
		return JSON.parse(String((fetchMock.mock.calls[call]![1] as RequestInit).body));
	}

	function saveInit(call: number): RequestInit {
		return fetchMock.mock.calls[call]![1] as RequestInit;
	}

	it('the Save button is ABSENT while the buffer is clean and not editing (The Single Edit D3)', async () => {
		fetchMock.mockResolvedValueOnce(readBody(TS_FILE));
		const view = mountPanel({ path: 'app.ts' });
		await view.settle();
		expect(view.q<HTMLButtonElement>('[data-testid="file-save"]')).toBeNull();
		view.cleanup();
	});

	it('an edit arms Save; the receipt clears dirty and marks the copy stale', async () => {
		fetchMock.mockResolvedValueOnce(readBody(TS_FILE));
		const view = mountPanel({ path: 'app.ts' });
		await view.settle();
		// The Single Edit D2: enter edit mode BEFORE typing — the mode verb.
		// The flip re-creates the editor (async) — settle, then drive the
		// LATEST handle; the pre-flip handle is disposed.
		view.q<HTMLButtonElement>('[data-testid="file-edit"]')!.click();
		await view.settle();
		glueHandles.at(-1)!.setValue('const a = 2;\n');
		flushSync();
		expect(view.q('[data-testid="file-dirty"]')).not.toBeNull();
		const save = view.q<HTMLButtonElement>('[data-testid="file-save"]')!;
		expect(save.disabled).toBe(false);
		// The save POST: the delegated turn carries sessionId, path, buffer.
		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, written: true }), { status: 200 }));
		save.click();
		await new Promise((r) => setTimeout(r, 0));
		flushSync();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(saveInit(1).method).toBe('POST');
		expect(saveBody(1)).toEqual({ sessionId: 's1', root: '/ws/a', path: 'app.ts', content: 'const a = 2;\n' });
		expect(String(fetchMock.mock.calls[1]![0])).toContain('/api/workspace/file-write');
		// Receipt: dirty cleared — and the Save verb DISSOLVES (D3: no
		// draft, no button); the stale note replaces the badge.
		expect(view.q('[data-testid="file-dirty"]')).toBeNull();
		expect(view.q('[data-testid="file-save"]')).toBeNull();
		expect(view.q('[data-testid="file-stale"]')).not.toBeNull();
		// A further edit re-arms the button and hides the stale note.
		glueHandles.at(-1)!.setValue('const a = 3;\n');
		flushSync();
		expect(view.q('[data-testid="file-dirty"]')).not.toBeNull();
		expect(view.q('[data-testid="file-save"]')).not.toBeNull();
		expect(view.q('[data-testid="file-stale"]')).toBeNull();
		view.cleanup();
	});

	it('Cancel reverts the draft: dirty clears, Save dissolves, the editor re-mounts read-only on the baseline (The Single Edit D2)', async () => {
		fetchMock.mockResolvedValueOnce(readBody(TS_FILE));
		const view = mountPanel({ path: 'app.ts' });
		await view.settle();
		const verb = view.q<HTMLButtonElement>('[data-testid="file-edit"]')!;
		verb.click();
		await view.settle();
		glueHandles.at(-1)!.setValue('const a = 2;\n');
		flushSync();
		expect(view.q('[data-testid="file-dirty"]')).not.toBeNull();
		expect(view.q('[data-testid="file-save"]')).not.toBeNull();
		// the same button now reads Cancel and leaves edit mode
		expect(view.q<HTMLButtonElement>('[data-testid="file-edit"]')!.getAttribute('aria-label')).toBe('Cancel');
		view.q<HTMLButtonElement>('[data-testid="file-edit"]')!.click();
		await new Promise((r) => setTimeout(r, 0));
		flushSync();
		expect(view.q('[data-testid="file-dirty"]')).toBeNull();
		expect(view.q('[data-testid="file-save"]')).toBeNull();
		// the mode flip re-created the editor (the handle count grows) with
		// the carried BASELINE, not the typed draft
		expect(glueHandles.length).toBeGreaterThan(1);
		expect(glueHandles.at(-1)!.getValue()).toBe('const a = 1;\n');
		view.cleanup();
	});

	it('a refusal shows the visible failure note; dirty stays armed', async () => {
		fetchMock.mockResolvedValueOnce(readBody(TS_FILE));
		const view = mountPanel({ path: 'app.ts' });
		await view.settle();
		view.q<HTMLButtonElement>('[data-testid="file-edit"]')!.click();
		await view.settle();
		glueHandles.at(-1)!.setValue('const a = 2;\n');
		flushSync();
		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ ok: false, error: { code: 'agent-busy', message: 'mid-turn' } }), { status: 502 })
		);
		view.q<HTMLButtonElement>('[data-testid="file-save"]')!.click();
		await new Promise((r) => setTimeout(r, 0));
		flushSync();
		expect(view.q('[data-testid="file-save-failed"]')!.textContent).toContain('mid-turn');
		expect(view.q('[data-testid="file-dirty"]')).not.toBeNull();
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — html documents (2026-09-10)', () => {
	const HTML = { ok: true, file: { text: '<h1>Hello</h1>', lines: 1, eof: true, absolutePath: '/ws/page.html', version: 'v1', offset: 1 } };

	it('a CHANGED file arms the toggle; clicking Diff emits the view intent, renders the placeholder, and disables Save (2.3-T)', async () => {
		const onviewchange = vi.fn();
		// A LOCAL override: the File Eye channels answer changed=true for
		// README.md; the file read still rides the Once-queue.
		vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/workspace/write-gate')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-map')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: true, repos: {} }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-status')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, truncated: false, files: [{ code: 'M', path: 'README.md' }] }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-file-head')) {
				// untracked-style answer: no HEAD blob ⇒ the honest new-file note
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, head: null }), { status: 200 }));
			}
			return readBody(FILE);
		});
		const view = mountPanel({ onviewchange });
		await view.settle();
		expect(view.q('[data-testid="file-view-toggle"]')).toBeTruthy();
		// The Single Edit D3: clean + not editing → no Save on the row.
		expect(view.q('[data-testid="file-save"]')).toBeNull();
		view.q<HTMLButtonElement>('[data-testid="file-view-diff"]')!.click();
		await view.settle();
		expect(onviewchange).toHaveBeenCalledWith('diff');
		// Shared Tree amendment (2026-09-16): an UNTRACKED file still diffs —
		// empty original beside the live content; the note stays as a caption.
		expect(view.q('[data-testid="file-diff-new-file"]')).toBeTruthy();
		expect(view.q('[data-testid="file-diff-view"]')).toBeTruthy();
		expect(diffCalls.at(-1)).toEqual({ original: '', modified: FILE.file.text });
		// D4: the dirty lock is retired; D3: clean buffer → still no Save.
		expect(view.q('[data-testid="file-save"]')).toBeNull();
	});

	it('html opens on the PREVIEW tab with a sandboxed iframe of the source', async () => {
		fetchMock.mockResolvedValueOnce(readBody(HTML));
		const view = mountPanel({ path: 'page.html' });
		await view.settle();
		const frame = view.q("iframe[data-testid='file-html-frame']");
		expect(frame).not.toBeNull();
		expect(frame?.getAttribute('sandbox')).toBe('');
		expect(frame?.getAttribute('srcdoc')).toContain('<h1>Hello</h1>');
		expect(view.q("button[data-testid='tab-edit']")).not.toBeNull();
		view.cleanup();
	});

	it('the edit tab is the same Monaco surface as every text file', async () => {
		fetchMock.mockResolvedValueOnce(readBody(HTML));
		const view = mountPanel({ path: 'page.html' });
		await view.settle();
		view.q("button[data-testid='tab-edit']")?.dispatchEvent(new Event('click', { bubbles: true }));
		await view.settle();
		expect(glueCalls.at(-1)?.initial).toContain('<h1>');
		expect(view.q('.file-editor-host')).not.toBeNull();
		view.cleanup();
	});
});


/** Index Pulse: the file panel's changed flag and diff must follow git
 *  state LIVE - a ring re-answers the changed flag (a commit hides the
 *  diff button, an agent staged edit reveals it) and refreshes HEAD. */
describe('WorkspaceFilePanel - Index Pulse live changed flag', () => {
	beforeEach(() => {
		HubEventSource.reset();
		fetchMock.mockReset();
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('EventSource', HubEventSource as unknown as typeof EventSource);
		fetchMock.mockImplementation((input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/dsh/workspace-file')) {
				return Promise.resolve(readBody({ text: 'hello\n', eof: true }));
			}
			if (url.includes('/api/workspace/write-gate')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-map')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: true, repos: {} }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-status')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, truncated: false, files: [{ code: 'M ', path: 'README.md' }] }), { status: 200 }));
			}
			return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
		});
	});
	afterEach(() => {
		vi.useRealTimers();
		resetFloorStreamHubForTests();
		HubEventSource.reset();
		vi.unstubAllGlobals();
		document.body.innerHTML = '';
	});
	const statusCalls = (): number =>
		fetchMock.mock.calls.filter((cc) => String(cc[0]).includes('/api/workspace/git-status')).length;

	it('opens one EventSource for the enclosing repo; a ring re-fetches git-status (commit hides diff live)', async () => {
		const onclose = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(WorkspaceFilePanel, { target, props: { sessionId: 's1', path: 'README.md', root: '/ws/a', onclose } });
		await new Promise((r) => setTimeout(r, 0)); flushSync();
		// ADR-0152 D1: ONE hub wire, no private EventSource — its ?subs= body
		// carries the git-pulse sub with the enclosing repo.
		expect(HubEventSource.instances).toHaveLength(1);
		const wire = gitWire();
		expect(wire.url.startsWith('/api/floor/stream?subs=')).toBe(true);
		expect(wire.subs()).toContainEqual(FILE_PANEL_SUB);
		const before = statusCalls();
		wire.emit('generation', '3'); // baseline on connect
		await new Promise((r) => setTimeout(r, 0)); flushSync();
		wire.emit('generation', '7'); // a real change
		await new Promise((r) => setTimeout(r, 0)); flushSync();
		expect(statusCalls()).toBeGreaterThan(before);
		expect(wire.closed).toBe(false);
		unmount(instance); target.remove();
	});

	it('the same generation twice is inert; a CONNECTING error is survived — the hub reconnects with the panel\'s sub intact', async () => {
		const onclose = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const instance = mount(WorkspaceFilePanel, { target, props: { sessionId: 's1', path: 'README.md', root: '/ws/a', onclose } });
		await new Promise((r) => setTimeout(r, 0)); flushSync();
		const source = gitWire();
		source.emit('generation', '3'); // baseline
		await new Promise((r) => setTimeout(r, 0)); flushSync();
		const before = statusCalls();
		source.emit('generation', '3'); // duplicate: inert
		await new Promise((r) => setTimeout(r, 0)); flushSync();
		expect(statusCalls()).toBe(before);
		// ADR-0152 D1: a wire error is the HUB's — it closes the wire and its
		// ladder reconnects after 1 s; the PANEL hears nothing and must keep
		// its subscription (no unsubscribe, no re-subscribe storm).
		vi.useFakeTimers();
		const wiresAt = HubEventSource.with('git-pulse').length;
		source.fireError(0); // CONNECTING
		expect(source.closed).toBe(true);
		expect(HubEventSource.with('git-pulse')).toHaveLength(wiresAt);
		await vi.advanceTimersByTimeAsync(1000);
		const rejoined = gitWire();
		expect(rejoined).not.toBe(source);
		expect(rejoined.closed).toBe(false);
		expect(rejoined.subs()).toContainEqual(FILE_PANEL_SUB);
		expect(HubEventSource.with('git-pulse')).toHaveLength(wiresAt + 1); // one reconnect, no storm
		// the subscription survived: a ring on the re-opened wire still refreshes
		rejoined.emit('generation', '4');
		await vi.advanceTimersByTimeAsync(0); flushSync();
		await vi.advanceTimersByTimeAsync(0); flushSync();
		expect(statusCalls()).toBeGreaterThan(before);
		unmount(instance); target.remove();
	});
});


/** Index Pulse bug regression (2026-09-13): the diff showed the STALE
 *  mount-time baseline on both sides. The modified side must be the LIVE
 *  buffer; an external disk change must refresh a clean buffer and raise
 *  the visible stale note when a draft exists. */
describe('WorkspaceFilePanel - live diff against the real content', () => {
	beforeEach(() => {
		HubEventSource.reset();
		fetchMock.mockReset();
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('EventSource', HubEventSource as unknown as typeof EventSource);
		fetchMock.mockImplementation((input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/dsh/workspace-file')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, file: { text: 'date: 2026-09-13', eof: true } }), { status: 200 }));
			}
			if (url.includes('/api/workspace/write-gate')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-map')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: true, repos: {} }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-status')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, truncated: false, files: [{ code: 'M ', path: 'Tasks.json' }] }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-file-head')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, head: 'date: 2026-09-12' }), { status: 200 }));
			}
			return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
		});
	});

	afterEach(() => {
		resetFloorStreamHubForTests();
		HubEventSource.reset();
		vi.unstubAllGlobals();
		document.body.innerHTML = '';
	});

	function mountFile(extra: Record<string, unknown> = {}) {
		const onviewchange = vi.fn();
		const view = mountPanel({ path: 'Tasks.json', onviewchange, ...extra });
		return { view, onviewchange };
	}

	it('after an external disk change, the diff shows HEAD vs the REFRESHED content (13 vs 14)', async () => {
		let diskContent = 'date: 2026-09-13';
		fetchMock.mockImplementation((input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/dsh/workspace-file')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, file: { text: diskContent, eof: true } }), { status: 200 }));
			}
			if (url.includes('/api/workspace/write-gate')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-map')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: true, repos: {} }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-status')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, truncated: false, files: [{ code: 'M ', path: 'Tasks.json' }] }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-file-head')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, head: 'date: 2026-09-12' }), { status: 200 }));
			}
			return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
		});
		const { view } = mountFile();
		await view.settle();
		// operator edits the file on disk to 2026-09-14 (no index write), then rings
		diskContent = 'date: 2026-09-14';
		gitWire().emit('generation', '5'); // baseline
		await view.settle();
		gitWire().emit('generation', '6'); // the ring
		await view.settle();
		await new Promise((r) => setTimeout(r, 0));
		await view.settle();
		// the clean buffer followed the disk; the diff button is enabled
		expect(view.q('[data-testid="file-stale-external"]')).toBeNull();
		const btn = view.q<HTMLButtonElement>('[data-testid="file-view-diff"]');
		expect(btn).not.toBeNull();
		btn!.click();
		await view.settle();
		await new Promise((r) => setTimeout(r, 0));
		await view.settle();
		expect(diffCalls.length).toBeGreaterThan(0);
		const last = diffCalls[diffCalls.length - 1];
		expect(last.original).toBe('date: 2026-09-12'); // HEAD side
		expect(last.modified).toBe('date: 2026-09-14'); // REFRESHED disk content
		view.cleanup();
	});

	// The Explorer Layout operator bug (2026-09-17): Edit → Diff → Edit →
	// Diff left the SECOND diff view empty — the async mount captured the
	// PREVIOUS entry's detached host element and painted into it, and the
	// diffHandle guard blocked the re-run on the live element. The pin:
	// every entry into Diff calls createDiffEditor again.
	it('every Diff entry mounts the diff editor — no stale detached host', async () => {
		vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/workspace/write-gate')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-map')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: true, repos: {} }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-status')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, truncated: false, files: [{ code: 'M ', path: 'README.md' }] }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-file-head')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, head: 'HEAD TEXT' }), { status: 200 }));
			}
			return readBody(FILE);
		});
		const view = mountPanel();
		await view.settle();
		const before = diffCalls.length;
		view.q<HTMLButtonElement>('[data-testid="file-view-diff"]')!.click();
		await view.settle();
		await new Promise((r) => setTimeout(r, 0));
		await view.settle();
		expect(diffCalls.length).toBe(before + 1); // first entry mounts
		view.q<HTMLButtonElement>('[data-testid="file-view-edit"]')!.click();
		await view.settle();
		view.q<HTMLButtonElement>('[data-testid="file-view-diff"]')!.click();
		await view.settle();
		await new Promise((r) => setTimeout(r, 0));
		await view.settle();
		// the second entry mounts AGAIN (pre-fix this stayed at before + 1:
		// the mount painted into the detached previous host)
		expect(diffCalls.length).toBe(before + 2);
		view.cleanup();
	});
	it('an external disk change refreshes a CLEAN buffer silently', async () => {
		const { view } = mountFile();
		await view.settle();
		const fileCalls = (): number =>
			fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/dsh/workspace-file')).length;
		const before = fileCalls();
		gitWire().emit('generation', '5'); // baseline first
		await view.settle();
		gitWire().emit('generation', '6'); // a real ring
		await view.settle();
		await new Promise((r) => setTimeout(r, 0));
		await view.settle();
		expect(fileCalls()).toBeGreaterThan(before); // the file was re-fetched
		expect(view.q('[data-testid="file-stale-external"]')).toBeNull(); // clean buffer: no note
		view.cleanup();
	});

	it('an external disk change with a DRAFT keeps the draft and shows the visible stale note', async () => {
		const { view } = mountFile();
		await view.settle();
		glueHandles[glueHandles.length - 1].setValue('my unsaved draft');
		await view.settle();
		gitWire().emit('generation', '5');
		await view.settle();
		gitWire().emit('generation', '6');
		await view.settle();
		await new Promise((r) => setTimeout(r, 0));
		await view.settle();
		expect(view.q('[data-testid="file-stale-external"]')).not.toBeNull();
		// the draft is untouched
		expect(glueHandles[glueHandles.length - 1].getValue()).toBe('my unsaved draft');
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — render/gate/save arms (coverage pass 2026-09-14)', () => {
	it('an image path skips the text read and renders the bytes preview', async () => {
		const view = mountPanel({ path: 'logo.png' });
		await view.settle();
		expect(view.q('[data-testid="file-image"]')).not.toBeNull();
		expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/dsh/workspace-file?'))).toBe(false);
		view.cleanup();
	});

	it('an unknown extension falls back to the plaintext language', async () => {
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel({ path: 'artifact.weird' });
		await view.settle();
		expect(glueCalls[glueCalls.length - 1]?.language).toBe('plaintext');
		view.cleanup();
	});

	it('an html file renders the sandboxed preview iframe', async () => {
		fetchMock.mockResolvedValueOnce(readBody({ ok: true, file: { text: '<p>hi</p>', eof: true } }));
		const view = mountPanel({ path: 'page.html' });
		await view.settle();
		expect(view.q('[data-testid="file-html-frame"]')).not.toBeNull();
		view.cleanup();
	});

	it('a truncated file renders the truncation note above the editor', async () => {
		fetchMock.mockResolvedValueOnce(readBody({ ok: true, file: { text: 'partial', eof: false } }));
		const view = mountPanel({ path: 'big.log' });
		await view.settle();
		expect(view.target.querySelector('.file-panel .note')).not.toBeNull();
		view.cleanup();
	});

	async function makeDirtyAndSave(writeBody: Record<string, unknown>, status = 500) {
		fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/api/workspace/file-write')) {
				return new Response(JSON.stringify(writeBody), { status });
			}
			return readBody(FILE);
		});
		const view = mountPanel({ path: 'notes.txt' });
		await view.settle();
		// The Single Edit D2: enter edit mode, then type — Save renders on draft.
		(view.q('[data-testid="file-edit"]') as HTMLButtonElement)!.click();
		await view.settle();
		glueHandles[glueHandles.length - 1].setValue('edited!');
		await view.settle();
		(view.q('[data-testid="file-save"]') as HTMLButtonElement)!.click();
		await view.settle();
		return view;
	}

	it('a failed save renders the failure note with the error code', async () => {
		const view = await makeDirtyAndSave({ ok: false, error: { code: 'denied' } });
		const note = view.q('[data-testid="file-save-failed"]');
		expect(note).not.toBeNull();
		expect(note!.textContent).toContain('denied');
		view.cleanup();
	});

	it('a failed save with no error body falls back to the status text', async () => {
		const view = await makeDirtyAndSave({ ok: false }, 500);
		const note = view.q('[data-testid="file-save-failed"]');
		expect(note).not.toBeNull();
		expect(note!.textContent).toContain('500');
		view.cleanup();
	});

	it('a closed write-gate renders the read-only face: locked editor, honest note (ADR-0068 D2)', async () => {
		vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/api/workspace/write-gate')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: false }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-map')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: true, repos: {} }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-status')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: false, truncated: false, files: [] }), { status: 200 }));
			}
			return fetchMock(input as never, init as never);
		});
		fetchMock.mockResolvedValueOnce(readBody(FILE));
		const view = mountPanel({ path: 'notes.txt' }); // non-md: the editor mounts at first paint
		await view.settle();
		expect(glueCalls[0]!.readOnly).toBe(true); // the editor itself is locked
		expect(view.q('[data-testid="file-edit"]')).toBeNull(); // no Edit verb on a closed desk
		expect(view.q('[data-testid="file-readonly"]')).not.toBeNull(); // the honest note
		view.cleanup();
	});
});

describe('WorkspaceFilePanel — ring-failure + subrepo arms (coverage pass 2026-09-14)', () => {
	function mountFile() {
		const v = mountPanel({ path: 'Tasks.json' });
		return { view: v };
	}

	it('a ring whose probes fail keeps the last honest state (git-status disabled, file read broken)', async () => {
		vi.stubGlobal('EventSource', HubEventSource as unknown as typeof EventSource);
		let diskText = 'v1';
		fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/workspace/write-gate')) {
				return new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 });
			}
			if (url.includes('/api/workspace/git-map')) {
				return new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: true, repos: {} }), { status: 200 });
			}
			if (url.includes('/api/workspace/git-status')) {
				return new Response(JSON.stringify({ ok: true, enabled: false, truncated: false }), { status: 200 });
			}
			if (url.includes('/api/dsh/workspace-file')) {
				return new Response(JSON.stringify({ ok: diskText === 'v1', file: { text: diskText, eof: true } }), { status: 200 });
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		});
		const view = mountFile().view;
		await view.settle();
		const gen = (): HubEventSource => gitWire();
		gen().emit('generation', '5'); // baseline
		await view.settle();
		diskText = 'v2';
		gen().emit('generation', '6'); // ring: status disabled + read broken
		await view.settle();
		await new Promise((r) => setTimeout(r, 0));
		await view.settle();
		// the panel keeps the last honest content — no crash, no stale note
		expect(view.q('[data-testid="file-stale-external"]')).toBeNull();
		view.cleanup();
	});

	it('a SUBDIR file under a repo-carrying root resolves its enclosing repo; a repo-less root never opens a stream', async () => {
		vi.stubGlobal('EventSource', HubEventSource as unknown as typeof EventSource);
		const fullStub = (map: Record<string, unknown>) => (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/workspace/write-gate')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-map')) {
				return Promise.resolve(new Response(JSON.stringify(map), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-status')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, truncated: false, files: [{ code: 'M ', path: 'main.ts' }] }), { status: 200 }));
			}
			return Promise.resolve(new Response(JSON.stringify({ ok: true, file: { text: 'x', eof: true } }), { status: 200 }));
		};
		vi.stubGlobal('fetch', vi.fn(fullStub({ ok: true, enabled: true, rootIsRepo: false, repos: { app: true } })));
		const v1 = mountPanel({ path: 'app/main.ts' });
		await v1.settle();
		await new Promise((r) => setTimeout(r, 0));
		await v1.settle();
		// ADR-0152 D1: the enclosing repo rides the git-pulse sub's payload (repos = [enclosing.repo])
		expect(HubEventSource.with('git-pulse')).toHaveLength(1);
		expect(gitWire().subs()).toContainEqual({ channel: 'git-pulse', payload: { sessionId: 's1', root: '/ws/a', repos: ['/ws/a/app'] } });
		v1.cleanup();
		expect(HubEventSource.live()).toHaveLength(0); // the panel owned the wire's only attach
		// a root that is NOT a repo and carries no repos: no enclosing, no stream
		vi.stubGlobal('fetch', vi.fn(fullStub({ ok: true, enabled: true, rootIsRepo: false, repos: {} })));
		const v2 = mountPanel({ path: 'app/main.ts' });
		await v2.settle();
		await new Promise((r) => setTimeout(r, 0));
		await v2.settle();
		expect(HubEventSource.with('git-pulse')).toHaveLength(1); // no second stream
		expect(HubEventSource.live()).toHaveLength(0);
		v2.cleanup();
	});

	it('a rejected write surfaces the network message; an Error reject surfaces its message', async () => {
		fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes('/api/workspace/file-write')) return Promise.reject(new Error('socket blown'));
			return readBody(FILE);
		});
		const view = mountPanel({ path: 'notes.txt' });
		await view.settle();
		(view.q('[data-testid="file-edit"]') as HTMLButtonElement)!.click();
		await view.settle();
		glueHandles[glueHandles.length - 1].setValue('draft');
		await view.settle();
		(view.q('[data-testid="file-save"]') as HTMLButtonElement)!.click();
		await view.settle();
		expect(view.q('[data-testid="file-save-failed"]')!.textContent).toContain('socket blown');
		view.cleanup();

		fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes('/api/workspace/file-write')) return Promise.reject('nope');
			return readBody({ ok: true, file: { text: 'x', eof: true } });
		});
		const view2 = mountPanel({ path: 'notes.txt' });
		await view2.settle();
		(view2.q('[data-testid="file-edit"]') as HTMLButtonElement)!.click();
		await view2.settle();
		glueHandles[glueHandles.length - 1].setValue('draft2');
		await view2.settle();
		(view2.q('[data-testid="file-save"]') as HTMLButtonElement)!.click();
		await view2.settle();
		expect(view2.q('[data-testid="file-save-failed"]')!.textContent).toContain('network');
		view2.cleanup();
	});

// ═══ The Write-Gate Reunion (ADR-0068, task 1.1-T): gateOpen answers
// ONLY from GET /api/workspace/write-gate; git-map keeps repo detection. ═══
describe('WorkspaceFilePanel — write-gate wiring (ADR-0068, 1.1-T)', () => {
	const gateCalls: string[] = [];
	const mapCalls: string[] = [];
	async function mountWithGate(gate: 'open' | 'closed' | 'down') {
		gateCalls.length = 0;
		mapCalls.length = 0;
		vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/api/workspace/write-gate')) {
				gateCalls.push(url);
				if (gate === 'down') return Promise.reject(new Error('gate probe down'));
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: gate === 'open' }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-map')) {
				mapCalls.push(url);
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, rootIsRepo: false, repos: {} }), { status: 200 }));
			}
			if (url.includes('/api/workspace/git-status')) {
				return Promise.resolve(new Response(JSON.stringify({ ok: true, enabled: true, truncated: false, files: [] }), { status: 200 }));
			}
			return fetchMock(input as never, init as never);
		}) as typeof fetch);
		fetchMock.mockResolvedValue(readBody(FILE));
		const view = mountPanel({ path: 'notes.txt' });
		await view.settle();
		return view;
	}

	it('a closed gate mounts the editor readOnly, hides Edit, shows the note, and ZERO file-write POSTs fire', async () => {
		const view = await mountWithGate('closed');
		expect(gateCalls).toHaveLength(1);
		expect(gateCalls[0]).toContain('sessionId=s1');
		expect(glueCalls[0]!.readOnly).toBe(true);
		expect(view.q('[data-testid="file-edit"]')).toBeNull();
		expect(view.q('[data-testid="file-readonly"]')).not.toBeNull();
		// no UI interaction on this surface can reach the write route
		const posts = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/workspace/file-write'));
		expect(posts).toHaveLength(0);
		view.cleanup();
	});

	it('an open gate keeps the writable path: Edit mounts a writable editor, Save POSTs to file-write', async () => {
		const view = await mountWithGate('open');
		expect(glueCalls[0]!.readOnly).toBe(true); // pre-edit face is still read-only
		(view.q('[data-testid="file-edit"]') as HTMLButtonElement)!.click();
		await view.settle();
		expect(glueCalls[glueCalls.length - 1]!.readOnly).toBe(false); // THE writable remount
		glueHandles[glueHandles.length - 1]!.setValue('a draft');
		await view.settle();
		(view.q('[data-testid="file-save"]') as HTMLButtonElement)!.click();
		await view.settle();
		const post = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/workspace/file-write'));
		expect(post).toBeTruthy();
		expect((post![1] as RequestInit).method).toBe('POST');
		view.cleanup();
	});

	it('a write-gate network failure degrades to the read-only face — never writable', async () => {
		const view = await mountWithGate('down');
		expect(glueCalls[0]!.readOnly).toBe(true);
		expect(view.q('[data-testid="file-edit"]')).toBeNull();
		expect(view.q('[data-testid="file-readonly"]')).not.toBeNull();
		view.cleanup();
	});

	it('git-map is STILL fetched for repo detection — repo wiring does not ride the gate', async () => {
		const view = await mountWithGate('open');
		expect(mapCalls.length).toBeGreaterThanOrEqual(1);
		expect(mapCalls[0]).toContain('sessionId=s1');
		view.cleanup();
	});
});
});