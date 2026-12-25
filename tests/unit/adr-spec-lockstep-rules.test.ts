import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECKLIST_DEFINITION } from '../../scripts/lib/agents-md-contract.mjs';
import { auditAdr, auditTree, extractSpecPaths, fileMapSection, parseAdrNumber } from '../../scripts/lib/adr-spec-lockstep.mjs';

// The lockstep's rules on fixtures (ADR-0147 D6): spaced and em-dashed spec
// names, code-fence citations, every clause, and the enforced/census split.
// The header string is the ONE constant, passed from the shared module.
const H = CHECKLIST_DEFINITION.header;
const SPEC = 'dev/specs/2026-12/2026-12-25 - A Spec With Spaces — And an Em Dash';
let root = '';
let specRoot = '';
const SPEC_REL = SPEC.slice('dev/specs/'.length);
const mk = (rel: string, text: string) => {
	const full = join(root, rel);
	mkdirSync(join(full, '..'), { recursive: true });
	writeFileSync(full, text);
};
/** A spec folder; checklist: string = that content, null = no checklist.md, undefined = a valid one. */
const spec = (opts: { checklist?: string | null } = {}) => {
	mkdirSync(join(specRoot, SPEC_REL), { recursive: true });
	if (opts.checklist === undefined) mk(`dev/specs/${SPEC_REL}/checklist.md`, `${H} A Spec With Spaces — And an Em Dash — fixture\n[ ] 1. item\n`);
	else if (opts.checklist !== null) mk(`dev/specs/${SPEC_REL}/checklist.md`, opts.checklist);
};
const adr = (n: number, opts: { cite?: boolean; fileMapChecklist?: boolean } = {}) => {
	const mapRow = opts.fileMapChecklist ? `| \`${SPEC}/checklist.md\` | the render | test |` : '| something | else | here |';
	return [
		`# ADR-${String(n).padStart(4, '0')} — Fixture`,
		'',
		opts.cite === false ? 'No spec here.' : `Companions: spec \`${SPEC}/\` (and its \`${SPEC}/design.md\`).`,
		'',
		'## 8. File map (implementation footprint)',
		'',
		'| File | Role | Pinned by |',
		'|---|---|---|',
		mapRow,
		'',
		'## 9. Consequences',
		'',
		'text',
	].join('\n');
};

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), 'adr-spec-lockstep-'));
	specRoot = join(root, 'dev/specs');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('parseAdrNumber', () => {
	it('(a) real-shaped names → the number; a file without one → null', () => {
		expect(parseAdrNumber('2026-12-25 - ADR-0147 — X.md')).toBe(147);
		expect(parseAdrNumber('2026-08-20 - The Lineage Pin.md')).toBeNull();
		expect(parseAdrNumber('2026-08-30 - ADR-0009 — The Prompt Macro.md')).toBe(9);
	});
});

describe('extractSpecPaths', () => {
	it('(b) returns the WHOLE spaced path, ignores an unbackticked mention, catches a token inside a code fence', () => {
		expect(extractSpecPaths(`see \`${SPEC}/\``)).toEqual([SPEC]);
		expect(extractSpecPaths('see dev/specs/2026-12/no-backticks/ plain')).toEqual([]);
		expect(extractSpecPaths(`Example:\n\`\`\`md\ncites \`${SPEC}/\`\n\`\`\``)).toEqual([SPEC]);
	});

	it('(b-brace) a brace in a folder segment is a pattern, not a citation; in the file part it normalises (ADR-0148 D4)', () => {
		expect(extractSpecPaths('see `dev/specs/{spec}/Tasks.md`')).toEqual([]); // ADR-0072 L141
		expect(extractSpecPaths('see `dev/specs/2026-10/{TODAY} - {File} Thin Shell/`')).toEqual([]); // ADR-0022 L43
		expect(extractSpecPaths('see `dev/specs/2026-11/2026-11-23 - The Baton Facet/evidence/baton-live-{1-agent-holds,2-released}.png`')).toEqual(['dev/specs/2026-11/2026-11-23 - The Baton Facet']); // ADR-0079 L230
		expect(extractSpecPaths('see `dev/specs/{spec}/…/x.md`')).toEqual([]); // a brace plus an ellipsis — either rule
	});

	it('normalises a cited FILE to its spec folder, trims slashes, dedupes, skips the bare root and … placeholders', () => {
		expect(extractSpecPaths(`\`${SPEC}/design.md\` and \`${SPEC}\` and \`dev/specs/\` and \`dev/specs/…/\` and \`dev/specs/2026-12\``)).toEqual([SPEC]);
	});
});

describe('fileMapSection', () => {
	it('runs from the ## 8 / File map heading to the next ## and is empty when absent', () => {
		const s = fileMapSection(adr(147, { fileMapChecklist: true }));
		expect(s).toContain('| File | Role |');
		expect(s).not.toContain('## 9.');
		expect(fileMapSection('# x\n## 8. File map\nrow\n## Glossary\n')).toBe('## 8. File map\nrow');
		expect(fileMapSection('# no map')).toBe('');
	});
});

describe('auditAdr — enforced (≥ 0147)', () => {
	it('(c) ≥ 0147 + valid spec → enforced, zero failures', () => {
		spec();
		const r = auditAdr({ filename: 'x - ADR-0147 — F.md', text: adr(147, { fileMapChecklist: true }), specRoot, header: H });
		expect(r).toMatchObject({ number: 147, set: 'enforced', paths: [SPEC], failures: [] });
		expect(r.rows[0]).toEqual({ path: SPEC, exists: true, checklist: true, fileMap: true });
	});

	it('(d) ≥ 0147 + missing folder → failure names the file and "spec folder missing"', () => {
		const r = auditAdr({ filename: 'x - ADR-0147 — F.md', text: adr(147), specRoot: join(root, 'elsewhere'), header: H });
		expect(r.set).toBe('enforced');
		expect(r.failures).toEqual([`x - ADR-0147 — F.md: spec folder missing — ${SPEC}`]);
	});

	it('(e) ≥ 0147 + bad header → the checklist.md clause; a missing checklist.md → the same clause', () => {
		spec({ checklist: '[✅] 0.5 a wave render, not the header\n' });
		const r = auditAdr({ filename: 'x - ADR-0147 — F.md', text: adr(147, { fileMapChecklist: true }), specRoot, header: H });
		expect(r.failures).toEqual([`x - ADR-0147 — F.md: checklist.md missing or header mismatch — ${SPEC}`]);
		spec({ checklist: null });
		expect(auditAdr({ filename: 'x - ADR-0147 — F.md', text: adr(147), specRoot, header: H }).failures[0]).toContain('checklist.md missing');
	});

	it('(f) ≥ 0147 + header ok + file map silent → the file-map clause', () => {
		spec();
		const r = auditAdr({ filename: 'x - ADR-0147 — F.md', text: adr(147, { fileMapChecklist: false }), specRoot, header: H });
		expect(r.failures).toEqual([`x - ADR-0147 — F.md: file map does not name checklist.md — ${SPEC}`]);
	});

	it('a header preceded by blank lines is valid; an ADR citing several specs checks all of them', () => {
		spec({ checklist: `\n\n${H} after blanks\n` });
		const other = 'dev/specs/2026-12/2026-12-26 - Another Spec';
		const text = `${adr(147, { fileMapChecklist: true })}\nalso \`${other}/\``;
		const r = auditAdr({ filename: 'x - ADR-0147 — F.md', text, specRoot, header: H });
		expect(r.paths).toEqual([SPEC, other]);
		expect(r.failures).toEqual([`x - ADR-0147 — F.md: spec folder missing — ${other}`]);
	});
});

describe('auditAdr — census (< 0147) never fails', () => {
	it('(g) the same three defects on ADR-0146 → census, rows carry the ✗, failures.length === 0', () => {
		const r = auditAdr({ filename: 'x - ADR-0146 — F.md', text: adr(146, { fileMapChecklist: false }), specRoot: join(root, 'elsewhere'), header: H });
		expect(r).toMatchObject({ number: 146, set: 'census', failures: [] });
		expect(r.rows[0]).toMatchObject({ exists: false, checklist: false, fileMap: false });
	});

	it('(h) 0146 listed in promoted → enforced', () => {
		const r = auditAdr({ filename: 'x - ADR-0146 — F.md', text: adr(146), specRoot, enforcedFrom: 147, promoted: [146], header: H });
		expect(r.set).toBe('enforced');
		expect(r.failures.length).toBeGreaterThan(0);
	});

	it('(i) an ADR with no spec path → none, whatever its number', () => {
		expect(auditAdr({ filename: 'x - ADR-0147 — F.md', text: adr(147, { cite: false }), specRoot, header: H }).set).toBe('none');
	});
});

describe('auditTree over a fixture tree', () => {
	it('(j) returns the noSpec count and keeps enforced and census apart', () => {
		spec();
		const adrRoot = join(root, 'dev/architectural-decission');
		mk('dev/architectural-decission/2026-12/2026-12-25 - ADR-0147 — Enforced.md', adr(147, { fileMapChecklist: true }));
		mk('dev/architectural-decission/2026-12/2026-12-25 - ADR-0146 — Census.md', adr(146, { fileMapChecklist: false }));
		mk('dev/architectural-decission/2026-12/2026-12-25 - The Unnumbered.md', adr(999, { cite: false }));
		mk('dev/architectural-decission/2026-12/notes.txt', 'not an ADR');
		const t = auditTree({ adrRoot, specRoot, header: H });
		expect(t.enforced.map((a) => a.number)).toEqual([147]);
		expect(t.census.map((a) => a.number)).toEqual([146]);
		expect(t.noSpec).toBe(1);
		expect(t.failures).toEqual([]);
	});
});
