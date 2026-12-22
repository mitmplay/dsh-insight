import { describe, expect, it } from 'vitest';

import { doorFromStamp, doorName } from '../src/face-door.ts';

describe('doorName — floor 1 keeps the bare name, k ≥ 2 is suffixed (ADR-0137 D1/D2)', () => {
	it('slot 1 → dsi; slots 2–9 → dsi-k', () => {
		expect(doorName(1)).toBe('dsi');
		expect(doorName(2)).toBe('dsi-2');
		expect(doorName(9)).toBe('dsi-9');
	});
});

describe('doorFromStamp — the door of the floor the stamp names (ADR-0138 D1/D3)', () => {
	it('bare stamps (:5174 build / :5175 dev) → the dsi door, slot 1', () => {
		expect(doorFromStamp({ DSI_UI: 'http://127.0.0.1:5174' })).toEqual({ server: 'dsi', slot: 1 });
		expect(doorFromStamp({ DSI_UI: 'http://127.0.0.1:5175' })).toEqual({ server: 'dsi', slot: 1 });
	});

	it('a floor-2 stamp → dsi-2; slot 9 → dsi-9', () => {
		expect(doorFromStamp({ DSI_UI: 'http://127.0.0.1:5275' })).toEqual({ server: 'dsi-2', slot: 2 });
		expect(doorFromStamp({ DSI_UI: 'http://127.0.0.1:5974' })).toEqual({ server: 'dsi-9', slot: 9 });
	});

	it('a trailing slash is the same stamp (slotFromStamp already strips it)', () => {
		expect(doorFromStamp({ DSI_UI: 'http://127.0.0.1:5275/' })).toEqual({ server: 'dsi-2', slot: 2 });
	});

	it('no stamp, a blank, or a non-loopback stamp → null (never a default to floor 1)', () => {
		expect(doorFromStamp({})).toBeNull();
		expect(doorFromStamp({ DSI_UI: '' })).toBeNull();
		expect(doorFromStamp({ DSI_UI: 'http://host.internal:5174' })).toBeNull();
		expect(doorFromStamp({ DSI_UI: 'http://127.0.0.1:5176' })).toBeNull();
	});
});
