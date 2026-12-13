import { describe, expect, it } from 'vitest';

import { buildQrSvg, modulesToSvgPath } from '$lib/utils/qr-svg';

describe('qr-svg — pure QR module matrix to SVG path builder (ADR-0117 D3)', () => {
	it('computes viewBoxSize = N + 2*quietZone (default 4 -> N + 8) and exact single-module path coordinates', () => {
		const single = buildQrSvg(['1']);
		expect(single).toEqual({ viewBoxSize: 9, path: 'M4 4h1v1h-1z' });

		const twoByTwo = buildQrSvg(['10', '01'], 4);
		expect(twoByTwo).toEqual({ viewBoxSize: 10, path: 'M4 4h1v1h-1zM5 5h1v1h-1z' });

		const zeroQuiet = buildQrSvg(['01', '10'], 0);
		expect(zeroQuiet).toEqual({ viewBoxSize: 2, path: 'M1 0h1v1h-1zM0 1h1v1h-1z' });
	});

	it('supports standard 21x21 QR grid and returns empty path for all-zero grid', () => {
		const zeros = Array.from({ length: 21 }, () => '0'.repeat(21));
		expect(buildQrSvg(zeros)).toEqual({ viewBoxSize: 29, path: '' });
		expect(modulesToSvgPath(['10', '01'])).toBe('M4 4h1v1h-1zM5 5h1v1h-1z');
	});

	it('returns null on empty, non-square, invalid-char, or negative/fractional quietZone input', () => {
		expect(buildQrSvg([])).toBeNull();
		expect(buildQrSvg(['10', '1'])).toBeNull();
		expect(buildQrSvg(['101', '010'])).toBeNull();
		expect(buildQrSvg(['12', '01'])).toBeNull();
		expect(buildQrSvg(['1'], -1)).toBeNull();
		expect(buildQrSvg(['1'], 1.5)).toBeNull();
		expect(modulesToSvgPath(['bad'])).toBeNull();
	});
});
