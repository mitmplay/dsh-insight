/**
 * FloorToast component unit tests (ADR-0120 Wave 3 Task 3.1-T):
 *  - renders nothing when toast is null;
 *  - renders role=status, aria-live=polite, exact localized message, and path + title;
 *  - dismiss button click and Escape key fire ondismiss without blocking propagation;
 *  - no Escape trigger when toast is null or after unmount;
 *  - locale switch via locale-state.svelte reactively updates the toast copy.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FloorToast from '$lib/components/panels/FloorToast.svelte';
import type { FloorToastState } from '$lib/services/panels/floor-registry/toast.svelte';
import { setLocale } from '$lib/services/locale/locale-state.svelte';

const SAMPLE_TOAST: FloorToastState = {
	id: 1,
	kind: 'file-not-found',
	path: 'deepseek-insight/.worktrees/the-split-floor/Completion Notes.md'
};

function mountToast(toast: FloorToastState | null, ondismiss = vi.fn()) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(FloorToast, {
		target,
		props: { toast, ondismiss }
	});
	flushSync();
	return { target, instance, ondismiss };
}

const toastEl = (): HTMLElement | null =>
	document.querySelector('[data-testid="floor-toast"]');

describe('FloorToast (ADR-0120)', () => {
	beforeEach(async () => {
		document.body.innerHTML = '';
		await setLocale('en');
	});

	afterEach(async () => {
		await setLocale('en');
		document.body.innerHTML = '';
	});

	it('renders nothing when toast is null', () => {
		const { instance } = mountToast(null);
		expect(toastEl()).toBeNull();
		unmount(instance);
	});

	it('renders accessible status banner with localized message and path', () => {
		const { instance } = mountToast(SAMPLE_TOAST);
		const root = toastEl();
		expect(root).not.toBeNull();
		expect(root?.getAttribute('role')).toBe('status');
		expect(root?.getAttribute('aria-live')).toBe('polite');
		expect(root?.getAttribute('data-toast-kind')).toBe('file-not-found');

		const msg = root?.querySelector('[data-testid="floor-toast-message"]');
		expect(msg?.textContent?.trim()).toBe('File not found — it may have been moved or deleted');

		const pathEl = root?.querySelector('[data-testid="floor-toast-path"]');
		expect(pathEl?.textContent?.trim()).toBe(SAMPLE_TOAST.path);
		expect(pathEl?.getAttribute('title')).toBe(SAMPLE_TOAST.path);

		const btn = root?.querySelector('[data-testid="floor-toast-dismiss"]');
		expect(btn?.getAttribute('aria-label')).toBe('Dismiss');
		unmount(instance);
	});

	it('fires ondismiss when the dismiss button is clicked', () => {
		const { instance, ondismiss } = mountToast(SAMPLE_TOAST);
		const btn = document.querySelector('[data-testid="floor-toast-dismiss"]') as HTMLButtonElement;
		btn.click();
		expect(ondismiss).toHaveBeenCalledOnce();
		unmount(instance);
	});

	it('dismisses on Escape when active and ignores non-Escape keys', () => {
		const { instance, ondismiss } = mountToast(SAMPLE_TOAST);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		flushSync();
		expect(ondismiss).not.toHaveBeenCalled();

		// Must not stopPropagation so sibling Escape overlays (Loupe / ChordPalette) still hear it
		const siblingSpy = vi.fn();
		window.addEventListener('keydown', siblingSpy);
		try {
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
			flushSync();
			expect(ondismiss).toHaveBeenCalledOnce();
			expect(siblingSpy).toHaveBeenCalledOnce();
		} finally {
			window.removeEventListener('keydown', siblingSpy);
		}
		unmount(instance);
	});

	it('does not fire ondismiss on Escape when toast is null or after unmount', () => {
		const { instance: nullInst, ondismiss: nullDismiss } = mountToast(null);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		flushSync();
		expect(nullDismiss).not.toHaveBeenCalled();
		unmount(nullInst);

		const { instance: activeInst, ondismiss: activeDismiss } = mountToast(SAMPLE_TOAST);
		unmount(activeInst);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		flushSync();
		expect(activeDismiss).not.toHaveBeenCalled();
	});

	it('reactively updates copy when locale changes', async () => {
		const { instance } = mountToast(SAMPLE_TOAST);
		const readMsg = () =>
			document.querySelector('[data-testid="floor-toast-message"]')?.textContent?.trim();
		expect(readMsg()).toBe('File not found — it may have been moved or deleted');

		await setLocale('zh');
		flushSync();
		expect(readMsg()).toBe('未找到文件 — 可能已被移动或删除');

		await setLocale('id');
		flushSync();
		expect(readMsg()).toBe('Berkas tidak ditemukan — mungkin sudah dipindahkan atau dihapus');

		await setLocale('es');
		flushSync();
		expect(readMsg()).toBe('Archivo no encontrado — es posible que se haya movido o eliminado');

		unmount(instance);
	});
});
