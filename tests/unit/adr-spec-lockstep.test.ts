import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHECKLIST_DEFINITION } from '../../scripts/lib/agents-md-contract.mjs';
import { auditTree, BACKLOG_PROMOTED, ENFORCED_FROM, formatRow } from '../../scripts/lib/adr-spec-lockstep.mjs';

// The planning-chain lockstep over the REAL tree (ADR-0147 D6). Enforced ADRs
// (≥ 0147, or promoted) must hold a gate-valid companion spec; older ones are a
// census — printed, never failed. Resolve from process.cwd() (the vitest root).
const tree = auditTree({
	adrRoot: resolve(process.cwd(), 'dev/architectural-decission'),
	specRoot: resolve(process.cwd(), 'dev/specs'),
	header: CHECKLIST_DEFINITION.header,
});

describe('adr-spec-lockstep — the real tree', () => {
	it('every enforced ADR holds a gate-valid companion spec', () => {
		expect(tree.failures, tree.failures.join('\n')).toEqual([]);
	});

	it('census — pre-0147 ADRs and their checklists (report only)', () => {
		console.log('census (ADR | set | spec | folder | checklist | file map):');
		for (const entry of tree.census) console.log(formatRow(entry));
		console.log(`census: ${tree.census.length} ADRs cite a spec; ${tree.noSpec} ADRs cite none; enforced: ${tree.enforced.map((a) => a.number).join(', ')}`);
		expect(tree.census.every((r) => r.set === 'census')).toBe(true);
		expect(tree.census.length).toBeGreaterThan(0);
	});

	it('ADR-0147 is enforced and cites this spec', () => {
		const a = tree.enforced.find((e) => e.number === 147);
		expect(a, 'ADR-0147 not in the enforced set').toBeDefined();
		expect(a!.paths).toContain('dev/specs/2026-12/2026-12-25 - The Used Surface');
		expect(a!.rows.every((r) => r.exists && r.checklist && r.fileMap), JSON.stringify(a!.rows)).toBe(true);
	});

	it('ENFORCED_FROM is 0147 and the backlog promoted list is explicit', () => {
		expect(ENFORCED_FROM).toBe(147);
		expect(BACKLOG_PROMOTED).toEqual([]);
		expect(Object.isFrozen(BACKLOG_PROMOTED)).toBe(true);
	});
});
