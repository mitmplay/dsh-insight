import { describe, expect, it, vi } from 'vitest';

import { LOG_PREFIX, onQr, qrMatrix, renderQr } from '../src/qr.ts';

function harness(render = (qr: string) => `[block for ${qr}]`) {
	const stdout = { write: vi.fn() };
	const log = vi.fn();
	const write = onQr({ log, stdout, render });
	return { stdout, log, write };
}

describe('qr — pairing render and version gate (W2 2.3-T)', () => {
	it('renderQr renders a real terminal block: many lines, block characters, no raw QR text', () => {
		const block = renderQr('2@abc,def,ghi,jkl,');
		expect(block.split('\n').length).toBeGreaterThan(8);
		expect(block).toMatch(/[█▄▀ ]/);
		expect(block).not.toContain('2@abc');
	});

	it('a fresh version writes the block to stdout and returns true', () => {
		const { stdout, write } = harness();
		expect(write('QR-A', 1)).toBe(true);
		expect(stdout.write).toHaveBeenCalledTimes(1);
		expect(stdout.write).toHaveBeenCalledWith('[block for QR-A]\n');
	});

	it('a stale version (lower or equal counter) writes nothing', () => {
		const { stdout, log, write } = harness();
		write('QR-A', 3);
		stdout.write.mockClear();
		log.mockClear();
		expect(write('QR-B', 2)).toBe(false);
		expect(write('QR-A', 3)).toBe(false);
		expect(write('QR-C', 1.5)).toBe(false);
		expect(stdout.write).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
	});

	it('each fresh version writes again, in order', () => {
		const { stdout, write } = harness();
		write('QR-A', 1);
		write('QR-B', 2);
		expect(write('QR-C', 3)).toBe(true);
		expect(stdout.write.mock.calls.map((c) => c[0])).toEqual(['[block for QR-A]\n', '[block for QR-B]\n', '[block for QR-C]\n']);
	});

	it('the log line carries [whatsapp-bot], the version and the raw QR string', () => {
		const { log, write } = harness();
		write('RAW-QR-STRING', 7);
		expect(log).toHaveBeenCalledTimes(1);
		const line = log.mock.calls[0]?.[0] as string;
		expect(line.startsWith(`${LOG_PREFIX} QR version 7`)).toBe(true);
		expect(line).toContain('RAW-QR-STRING');
		expect(line).toMatch(/Linked devices/);
	});

	it('qrMatrix returns a square N x N (21..177) matrix of 0/1 strings matching the real QR payload (ADR-0117 D2)', () => {
		const matrix = qrMatrix('2@abc,def,ghi,jkl,');
		expect(matrix.length).toBeGreaterThanOrEqual(21);
		expect(matrix.length).toBeLessThanOrEqual(177);
		for (const row of matrix) {
			expect(row).toHaveLength(matrix.length);
			expect(row).toMatch(/^[01]+$/);
		}
		// Standard QR 7x7 finder pattern starts with 7 dark modules on row 0
		expect(matrix[0]!.startsWith('1111111')).toBe(true);
		expect(matrix[0]!.endsWith('1111111')).toBe(true);
	});
});
