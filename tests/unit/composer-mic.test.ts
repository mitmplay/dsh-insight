/**
 * Composer × MicButton (ADR-0158 D3, Task 2.3-T): the pure insert at the caret, and source
 * pins on Composer.svelte — no tests/unit file mounts Composer directly (grep 2027-01-02);
 * the real mount is covered by tests/live/desk-mic.spec.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { insertTextAtSelection } from '$lib/services/chat/dictation-service.svelte';

const source = readFileSync(join(import.meta.dirname, '../../src/lib/components/composer/Composer.svelte'), 'utf8');

/** The text of `handleDictation`, from its signature to the first line that is just a closing brace. */
function handlerBody(): string {
	const start = source.indexOf('async function handleDictation(');
	expect(start).toBeGreaterThanOrEqual(0);
	const end = source.indexOf('\n\t}\n', start);
	return source.slice(start, end);
}

describe('insertTextAtSelection (AC17)', () => {
	it('inserts at the caret: hello world + X at 5 → helloX world, caret 6', () => {
		const el = document.createElement('textarea');
		el.value = 'hello world';
		el.selectionStart = 5;
		el.selectionEnd = 5;
		expect(insertTextAtSelection('hello world', el, 'X')).toEqual({ value: 'helloX world', caret: 6 });
	});

	it('Composer\'s handler dispatches an input event after the value lands (source pin)', () => {
		const body = handlerBody();
		const valueLands = body.indexOf('value = next.value');
		const inputFires = body.indexOf("dispatchEvent(new Event('input', { bubbles: true }))");
		expect(valueLands).toBeGreaterThanOrEqual(0);
		expect(inputFires).toBeGreaterThan(valueLands);
	});
});

describe('Composer.svelte source pins (AC18)', () => {
	it('<MicButton appears exactly once, after the <AttachmentManager line, disabled while sending or streaming', () => {
		const mounts = source.split('<MicButton').length - 1;
		expect(mounts).toBe(1);
		expect(source.indexOf('<MicButton')).toBeGreaterThan(source.indexOf('<AttachmentManager'));
		expect(source).toContain('<MicButton disabled={sending || isStreaming} ontext={handleDictation} onnotice={(notice) => (micNotice = notice)} />');
	});

	it('the ontext handler calls insertTextAtSelection and never reaches the dispatch path', () => {
		const body = handlerBody();
		expect(body).toContain('insertTextAtSelection(');
		expect(body).not.toMatch(/submit|send\(|onSend/);
	});
});

// ADR-0158 D3 (amended 2027-01-02): the Mic's line floats above the textarea — never inline in the button row.
it('the Mic notice is rendered by the composer, in the floating layer before the help card; the button reports it through onnotice', () => {
	const src = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'lib', 'components', 'composer', 'Composer.svelte'), 'utf8');
	const wrapper = src.indexOf('class="relative flex-1"');
	const notice = src.indexOf('data-testid="mic-popover"');
	const card = src.indexOf('<CommandHelpCard');
	expect(wrapper).toBeGreaterThan(-1);
	expect(notice).toBeGreaterThan(wrapper);
	expect(card).toBeGreaterThan(notice);
	expect(src).toContain('onnotice={(notice) => (micNotice = notice)}');
	expect(src.slice(notice, notice + 200)).toContain('absolute bottom-full');
	const mic = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'lib', 'components', 'composer', 'sibling', 'MicButton.svelte'), 'utf8');
	expect(mic).not.toContain('data-testid="mic-popover"');
	expect(mic).toContain('onnotice?.(line === null ? null : t(line))');
});
