import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

import { FLAT_REMOVE_REFUSAL, addWhatsAppBot, readWhatsAppBotsFromText, removeWhatsAppBot, upsertWhatsAppBot } from '../src/settings-edit.ts';

const Q = '"';

/** A fixture shaped like this operator's file: a leading comment, a telegram: section with two bots, the flat whatsapp: block last with two quoted numbers. */
const FIXTURE = [
	'# written by the operator — keep me',
	'chat:',
	'  input:',
	'    maxRows: 12   # trailing comment',
	'prompts:',
	'  tags: a very long single-line value that must never be wrapped by the editor even when it is far over eighty characters wide',
	'telegram:',
	'  token: ' + Q + '11:tg' + Q,
	'  bots:',
	'    - name: tg-ops',
	'      botToken: ' + Q + '1:a' + Q,
	'      allowUserIds:',
	'        - ' + Q + '7349902759' + Q,
	'    - name: tg-coder',
	'      botToken: ' + Q + '1:b' + Q,
	'      allowUserIds:',
	'        - ' + Q + '7349902759' + Q,
	'      agentPreset: bot-coder',
	'whatsapp:',
	'  agentPreset: bot-ops',
	'  allowJids:',
	'    - ' + Q + '6281211168915' + Q,
	'    - ' + Q + '628976600716' + Q,
	'  allowGroups: false',
	''
].join('\n');

type Doc = { telegram: { bots: unknown[] }; whatsapp: { bots: Array<Record<string, unknown>> }; sidebar?: unknown };
const parse = (t: string): Doc => YAML.parse(t) as Doc;

/** Everything in front of the `whatsapp:` line — what must survive byte for byte. */
function beforeWhatsApp(text: string): string {
	return text.slice(0, text.indexOf('whatsapp:'));
}

function entry(text: string, name: string): string {
	return text.slice(text.indexOf('- name: ' + name));
}

describe('settings-edit — text in, text out (ADR-0105 D4/D5)', () => {
	it('readWhatsAppBotsFromText: the flat fixture is the one lifted bot whatsapp; a list is its names; absent → none', () => {
		expect(readWhatsAppBotsFromText(FIXTURE)).toEqual({ names: ['whatsapp'], lifted: true });
		const list = upsertWhatsAppBot(FIXTURE, { name: 'sales', allowJids: ['6281'] });
		expect(readWhatsAppBotsFromText(list)).toEqual({ names: ['whatsapp', 'sales'], lifted: false });
		expect(readWhatsAppBotsFromText('chat: {}')).toEqual({ names: [], lifted: false });
	});

	it('upsert sales on the flat fixture → parses back; the lifted whatsapp entry keeps its three keys in order; telegram: untouched; the comment line still present', () => {
		const out = upsertWhatsAppBot(FIXTURE, { name: 'sales', allowJids: ['6281'] });
		expect(beforeWhatsApp(out)).toBe(beforeWhatsApp(FIXTURE)); // every byte before the section, comments included
		expect(out).toContain('# written by the operator — keep me');
		const doc = parse(out);
		expect(doc.telegram.bots).toEqual(parse(FIXTURE).telegram.bots);
		expect(doc.whatsapp.bots).toEqual([
			{ name: 'whatsapp', agentPreset: 'bot-ops', allowJids: ['6281211168915', '628976600716'], allowGroups: false },
			{ name: 'sales', allowJids: ['6281'], allowGroups: false }
		]);
		const wa = out.slice(out.indexOf('whatsapp:'));
		expect(wa.indexOf('agentPreset: bot-ops')).toBeLessThan(wa.indexOf('allowJids:')); // the flat key order rides along
		expect(wa).toContain('- ' + Q + '6281211168915' + Q); // and the quote style
		expect(wa).toContain('- ' + Q + '6281' + Q); // written as a quoted string, today's style
	});

	it('upsert sales again with allowJids only → the preset key is unchanged; with preset only → the list is unchanged; with neither → the entry text is unchanged', () => {
		const once = upsertWhatsAppBot(FIXTURE, { name: 'sales', allowJids: ['6281'], agentPreset: 'bot-coder' });
		const twice = upsertWhatsAppBot(once, { name: 'sales', allowJids: ['6282'] });
		expect(entry(twice, 'sales')).toContain('agentPreset: bot-coder');
		expect(entry(twice, 'sales')).toContain(Q + '6282' + Q);
		expect(entry(twice, 'sales')).not.toContain(Q + '6281' + Q);
		const thrice = upsertWhatsAppBot(twice, { name: 'sales', agentPreset: 'bot-sales' });
		expect(entry(thrice, 'sales')).toContain(Q + '6282' + Q);
		expect(entry(thrice, 'sales')).toContain('agentPreset: bot-sales');
		expect(upsertWhatsAppBot(thrice, { name: 'sales' })).toBe(thrice); // byte for byte
	});

	it('adding an existing name throws (addWhatsAppBot); upsert never adds an eighth bot', () => {
		expect(() => addWhatsAppBot(FIXTURE, { name: 'whatsapp' })).toThrow(/bot whatsapp is already declared — \/dsi-whatsapp --pair --bot whatsapp re-pairs it/);
		let t = FIXTURE;
		for (const n of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']) t = upsertWhatsAppBot(t, { name: n });
		expect(readWhatsAppBotsFromText(t).names).toHaveLength(7);
		expect(() => upsertWhatsAppBot(t, { name: 'a7' })).toThrow(/the floor is full — seven WhatsApp bots per floor/);
	});

	it('remove sales → the lifted whatsapp entry and the comment survive; remove the last entry → bots: []; remove whatsapp on the FLAT fixture throws the sentence', () => {
		const two = upsertWhatsAppBot(FIXTURE, { name: 'sales', allowJids: ['6281'] });
		const one = removeWhatsAppBot(two, 'sales');
		expect(one).toContain('# written by the operator — keep me');
		expect(beforeWhatsApp(one)).toBe(beforeWhatsApp(FIXTURE));
		expect(parse(one).whatsapp.bots).toEqual([{ name: 'whatsapp', agentPreset: 'bot-ops', allowJids: ['6281211168915', '628976600716'], allowGroups: false }]);
		const empty = removeWhatsAppBot(one, 'whatsapp');
		expect(empty.slice(empty.indexOf('whatsapp:'))).toBe('whatsapp:\n  bots: []\n'); // the last removal leaves an empty list
		expect(() => removeWhatsAppBot(FIXTURE, 'whatsapp')).toThrow(FLAT_REMOVE_REFUSAL);
		expect(FLAT_REMOVE_REFUSAL).toBe("unpair the section's only bot by removing the whatsapp: block by hand");
		expect(() => removeWhatsAppBot(two, 'ghost')).toThrow(/no bot named "ghost" — nothing to remove/);
	});

	it('an absent whatsapp: section is created at the end of the document; every output parses with YAML.parse', () => {
		const noWa = beforeWhatsApp(FIXTURE) + 'sidebar:\n  placement: right\n';
		const out = upsertWhatsAppBot(noWa, { name: 'sales', allowJids: ['6281'], agentPreset: 'x', allowGroups: true });
		expect(out.startsWith(noWa)).toBe(true); // appended after everything
		const doc = parse(out);
		expect(doc.whatsapp.bots).toEqual([{ name: 'sales', allowJids: ['6281'], allowGroups: true, agentPreset: 'x' }]);
		expect(doc.sidebar).toEqual({ placement: 'right' });
		const two = upsertWhatsAppBot(FIXTURE, { name: 'sales' });
		for (const t of [FIXTURE, two, out, removeWhatsAppBot(out, 'sales'), removeWhatsAppBot(two, 'sales')]) {
			expect(() => YAML.parse(t), t.slice(0, 40)).not.toThrow();
		}
	});
});

// ADR-0113 D10: the editor neither writes nor drops the two hand-edited keys (The Shared Inbox, 1.3-T).
describe('settings-edit — pair, add and off keep wakeupBot and the privateMessage of a bot exactly as written (ADR-0113 D10)', () => {
	const WAKE_LINE = '  wakeupBot: ' + Q + '@' + Q + '   # write it quoted — a bare @ does not parse';
	const MODE_LINE = '      privateMessage: mention   # only a message that starts with the wake word wakes this bot';
	const ME_JID = '1@s.whatsapp.net';
	/** A declared list: the section carries the wake character, the first bot a mode — both hand-written, both with a comment. */
	const DECLARED = ['telegram:', '  token: ' + Q + '11:tg' + Q, 'whatsapp:', WAKE_LINE, '  bots:', '    - name: one', '      allowJids:', '        - ' + Q + ME_JID + Q, MODE_LINE, ''].join('\n');
	const section = (t: string) => t.slice(t.indexOf('whatsapp:'));
	type Declared = { telegram: { bots: unknown[] }; whatsapp: { wakeupBot: unknown; bots: Array<Record<string, unknown>> } };
	/** Both keys survive: the section still parses with its value, and the text still carries key, value and comment. */
	function expectKept(t: string, bots: string[]) {
		const doc = parse(t) as Declared;
		expect(doc.whatsapp.wakeupBot).toBe('@');
		expect(doc.whatsapp.bots.map((b) => b.name)).toEqual(bots);
		expect(doc.whatsapp.bots[0]!.privateMessage).toBe('mention');
		// the editor re-renders an untouched line (the spaces before its comment are normalised), so the pin is key, value and comment:
		expect(section(t)).toContain('wakeupBot: ' + Q + '@' + Q);
		expect(section(t)).toContain('# write it quoted — a bare @ does not parse');
		expect(section(t)).toContain('privateMessage: mention');
		expect(section(t)).toContain('# only a message that starts with the wake word wakes this bot');
		expect(beforeWhatsApp(t)).toBe(beforeWhatsApp(DECLARED)); // nothing in front of the section moved
	}

	it('AC19 — upsert (re-pair): the declared bot keeps its mode, the section its wake character; a second bot is added without one', () => {
		const repaired = upsertWhatsAppBot(DECLARED, { name: 'one', allowJids: ['me@s.whatsapp.net'] });
		expectKept(repaired, ['one']);
		expect(parse(repaired).whatsapp.bots[0]!.allowJids).toEqual(['me@s.whatsapp.net']); // the pair did its own job …
		const added = upsertWhatsAppBot(repaired, { name: 'two', allowJids: ['me@s.whatsapp.net'] });
		expectKept(added, ['one', 'two']);
		expect(parse(added).whatsapp.bots[1]!.privateMessage).toBeUndefined(); // … and touched nothing else; a new bot gets no mode (absent = mention, ADR-0117 D6)
	});

	it('AC19 — add (the pair path for a new name) keeps both keys', () => {
		expectKept(addWhatsAppBot(DECLARED, { name: 'two', allowJids: ['me@s.whatsapp.net'] }), ['one', 'two']);
	});

	it('AC19 — off: removing the OTHER bot keeps the mode on its bot and the wake character on the section', () => {
		const two = upsertWhatsAppBot(DECLARED, { name: 'two', allowJids: ['me@s.whatsapp.net'] });
		expectKept(removeWhatsAppBot(two, 'two'), ['one']);
	});
});
