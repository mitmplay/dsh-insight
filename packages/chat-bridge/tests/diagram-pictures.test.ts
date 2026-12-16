import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { MermaidImageError } from '../src/mermaid-image.ts';
import { diagramPictures } from '../src/diagram-pictures.ts';

const PNG = (n: number): Uint8Array => new Uint8Array([0x89, 0x50, 0x4e, 0x47, n]);
const A = 'graph TD\n  A-->B';
const B = 'sequenceDiagram\n  A->>B: hi';
const reply = (...sources: string[]): string => sources.map((s) => '```mermaid\n' + s + '\n```').join('\n\n');

/** A fake door: records the call order of text and pictures; a fake renderer scripted per source. */
function harness(script: Record<string, Uint8Array | Error>, opts: { sendPhoto?: (png: Uint8Array) => Promise<unknown> } = {}) {
	const calls: string[] = [];
	const sent: Uint8Array[] = [];
	const log = vi.fn((line: string) => calls.push(`log:${line}`));
	const out = {
		sendChunk: async (text: string) => {
			calls.push(`chunk:${text}`);
		},
		sendPhoto: vi.fn(async (png: Uint8Array) => {
			calls.push('photo');
			sent.push(png);
			return opts.sendPhoto ? opts.sendPhoto(png) : { messageId: 1 };
		})
	};
	const renderImage = vi.fn(async (source: string) => {
		const r = script[source];
		if (r instanceof Error) throw r;
		if (!r) throw new Error(`no script for ${source}`);
		return r;
	});
	const pictures = diagramPictures({ out, renderImage, log, prefix: '[telegram-bot]' });
	return { calls, sent, log, out, renderImage, pictures };
}

// Pins the Telegram behaviour of packages/telegram-bot/src/index.ts L340–354 as it stood on 2026-12-16
// (ADR-0125 D1, task 1.3-T): pictures that rendered are KEPT and SENT even when a later one failed;
// only the pointer FLAG is all-or-nothing.
describe('diagramPictures (ADR-0103 D5/D6/D7 via ADR-0125 D1)', () => {
	it('(1) no diagrams → picturePointers false, nothing rendered, send() sends nothing', async () => {
		const h = harness({});
		expect(await h.pictures.beforeFinal('plain text, no fence')).toEqual({ picturePointers: false });
		await h.pictures.send();
		expect(h.renderImage).not.toHaveBeenCalled();
		expect(h.out.sendPhoto).not.toHaveBeenCalled();
		expect(h.log).not.toHaveBeenCalled();
	});

	it('(2) two diagrams, both render → picturePointers true; send() sends two PNGs in document order', async () => {
		const h = harness({ [A]: PNG(1), [B]: PNG(2) });
		expect(await h.pictures.beforeFinal(reply(A, B))).toEqual({ picturePointers: true });
		await h.out.sendChunk('text');
		await h.pictures.send();
		expect(h.sent.map((p) => p[4])).toEqual([1, 2]);
		expect(h.renderImage.mock.calls.map((c) => c[0])).toEqual([A, B]);
		expect(h.log).not.toHaveBeenCalled();
	});

	it('(3) two diagrams, the second throws → picturePointers FALSE (text keeps BOTH sources); the PNG that rendered is still sent', async () => {
		const h = harness({ [A]: PNG(1), [B]: new MermaidImageError('parse', 'mermaid could not render the diagram: bad') });
		expect(await h.pictures.beforeFinal(reply(A, B))).toEqual({ picturePointers: false });
		await h.pictures.send();
		expect(h.sent.map((p) => p[4])).toEqual([1]);
		expect(h.log).toHaveBeenCalledTimes(1);
		expect(h.log.mock.calls[0]![0]).toBe('[telegram-bot] diagram not rendered, source sent as text (mermaid could not render the diagram: bad)');
	});

	it('(4) one failed render → exactly one log line carrying the error description', async () => {
		const h = harness({ [A]: new Error('Chrome is away') });
		await h.pictures.beforeFinal(reply(A));
		expect(h.log).toHaveBeenCalledTimes(1);
		expect(h.log.mock.calls[0]![0]).toBe('[telegram-bot] diagram not rendered, source sent as text (Chrome is away)');
	});

	it('(5) sendPhoto rejecting on the first PNG → one log line, the second PNG is still attempted, send() resolves', async () => {
		let n = 0;
		const h = harness({ [A]: PNG(1), [B]: PNG(2) }, {
			sendPhoto: async () => {
				n += 1;
				if (n === 1) throw Object.assign(new Error('flood'), { description: 'Too Many Requests: retry after 7' });
				return { messageId: 2 };
			}
		});
		await h.pictures.beforeFinal(reply(A, B));
		await expect(h.pictures.send()).resolves.toBeUndefined();
		expect(h.out.sendPhoto).toHaveBeenCalledTimes(2);
		expect(h.log).toHaveBeenCalledTimes(1);
		expect(h.log.mock.calls[0]![0]).toBe('[telegram-bot] diagram picture not sent (Too Many Requests: retry after 7)');
	});

	it('(7) the prefix dep names the door in every line; the default is [door]', async () => {
		const wa = harness({ [A]: new Error('x') });
		const pictures = diagramPictures({ out: wa.out, renderImage: wa.renderImage, log: wa.log, prefix: '[whatsapp-bot]' });
		await pictures.beforeFinal(reply(A));
		expect(wa.log.mock.calls[0]![0]).toBe('[whatsapp-bot] diagram not rendered, source sent as text (x)');
		const dflt = harness({ [A]: new Error('x') });
		const p2 = diagramPictures({ out: dflt.out, renderImage: dflt.renderImage, log: dflt.log });
		await p2.beforeFinal(reply(A));
		expect(dflt.log.mock.calls[0]![0]).toBe('[door] diagram not rendered, source sent as text (x)');
	});

	it('order: text first, then the pictures — the hook only queues; send() is the door\'s call after the text', async () => {
		const h = harness({ [A]: PNG(1) });
		await h.pictures.beforeFinal(reply(A));
		expect(h.calls).toEqual([]); // nothing went out yet
		await h.out.sendChunk('the text with its pointer line');
		await h.pictures.send();
		expect(h.calls).toEqual(['chunk:the text with its pointer line', 'photo']);
	});

	it('module gate — the source IMPORTS no platform library; its only imports are its two siblings (prose may name them)', () => {
		const text = readFileSync(join(import.meta.dirname, '../src/diagram-pictures.ts'), 'utf8');
		const froms = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
		expect(froms.sort()).toEqual(['./mermaid-image.ts', './mermaid-sources.ts']);
		expect(text).not.toMatch(/import\s*\(/); // no dynamic import of a platform library either
	});
});

