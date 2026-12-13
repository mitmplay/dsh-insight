/**
 * qr-svg — pure QR module matrix to single SVG <path> builder with 4-module quiet zone (ADR-0117 D3).
 *
 * Validates that `modules` is a non-empty square N x N grid of "0"/"1" strings and emits
 * one compact SVG path string offset by `quietZone` (default 4) so phone cameras scan reliably
 * on an explicit white surface regardless of dark mode.
 */

export interface QrSvgGeometry {
	viewBoxSize: number;
	path: string;
}

const ROW_BITS_RE = /^[01]+$/;

export function buildQrSvg(modules: readonly string[], quietZone = 4): QrSvgGeometry | null {
	if (!Array.isArray(modules) || modules.length === 0) return null;
	if (!Number.isInteger(quietZone) || quietZone < 0) return null;
	const n = modules.length;
	const parts: string[] = [];
	for (let r = 0; r < n; r++) {
		const row = modules[r];
		if (typeof row !== 'string' || row.length !== n || !ROW_BITS_RE.test(row)) return null;
		const y = r + quietZone;
		for (let c = 0; c < n; c++) {
			if (row.charCodeAt(c) === 49) {
				parts.push(`M${c + quietZone} ${y}h1v1h-1z`);
			}
		}
	}
	return {
		viewBoxSize: n + quietZone * 2,
		path: parts.join('')
	};
}

export function modulesToSvgPath(modules: readonly string[], quietZone = 4): string | null {
	return buildQrSvg(modules, quietZone)?.path ?? null;
}
