/**
 * floor-registry/toast — transient viewport toast lifecycle (ADR-0120 D1/D5).
 *
 * Reactive toast state (`st.toast`) lives in the floor state home
 * (`floor-registry.svelte.ts`, ADR-0019 D2); the auto-dismiss timer and
 * monotonic sequence counter stay module-private here. Never persisted,
 * never touches the DOM — FloorToast.svelte renders `floor.toast`.
 */
import { st } from '$lib/services/panels/floor-registry.svelte';

export const FLOOR_TOAST_MS = 4000;

export interface FloorToastState {
	readonly id: number;
	readonly kind: 'file-not-found';
	readonly path: string;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 0;

export function showFloorToast(path: string, durationMs = FLOOR_TOAST_MS): void {
	if (toastTimer !== null) {
		clearTimeout(toastTimer);
		toastTimer = null;
	}
	toastSeq += 1;
	const id = toastSeq;
	st.toast = { id, kind: 'file-not-found', path };
	toastTimer = setTimeout(() => {
		if (st.toast?.id === id) dismissFloorToast();
	}, durationMs);
}

export function dismissFloorToast(): void {
	if (toastTimer !== null) {
		clearTimeout(toastTimer);
		toastTimer = null;
	}
	st.toast = null;
}

export function disposeFloorToast(): void {
	dismissFloorToast();
}
