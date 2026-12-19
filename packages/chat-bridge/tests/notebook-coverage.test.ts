import { describe, expect, it } from 'vitest';

import * as notebook from '../src/notebook.ts';

describe('notebook — public surface (coverage)', () => {
	it('exports exactly the ADR-0133 contract', () => {
		expect(Object.keys(notebook).sort()).toEqual(
			[
				'DEFAULT_HARD_STOP_PERCENT',
				'DEFAULT_ROTATE_AT_PERCENT',
				'FAILED_LINE',
				'NOTEBOOK_HEADER',
			'NOTEBOOK_USAGE',
				'ROTATED_LINE',
				'ROTATED_REPLY',
				'WRITE_STATE_PROMPT',
				'appendNotebookLog',
				'contextLoad',
				'k',
				'loadLine',
				'notebookLogPath',
				'parseCtxArg',
				'parseNotebookArg',
				'parseNotebookSettings',
				'rotateNotebook'
			].sort()
		);
	});
});
