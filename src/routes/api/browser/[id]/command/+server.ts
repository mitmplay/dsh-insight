/**
 * /api/browser/[id]/command — the grammar's THIRD door (ADR 2026-11-30 D1,
 * "The Grammar's Third Door"): a wire actor speaks the SAME tab grammar text
 * the panel omnibox and glass prompts speak. Body { input: string } is parsed
 * by parseTabCommand imported from $lib/browser/tab-grammar.js (the
 * both-doors rule: the grammar is imported, never copied — this file holds
 * no tab-grammar regex of its own). Ordinals resolve registry-side via
 * peek(id) + resolveTab (the ordinal's only authority); every arm forwards
 * to the EXISTING registry verbs — zero new verb semantics (D1).
 *
 * Arms: focus{url} → activate + navigate + pageInfo; focus → activate +
 * pageInfo; close → closeTab (ordinal or 'active'); open → openTab;
 * url-or-search → navigate the ACTIVE tab (URL_OK-shaped text rides
 * verbatim; anything else rides the search engine — the same split the
 * panel omnibox applies, ADR-0031 D2); query-active → pageInfo.
 *
 * Refusal vocabulary verbatim: BAD_INPUT 400 (the parser's error text),
 * NO_TARGET 404, NO_SESSION 404, CLOSED 409.
 */
import { json } from '@sveltejs/kit';

import { parseTabCommand } from '$lib/browser/tab-grammar.js';
import { browserRegistry, BrowserRegistryRefusal, resolveTab } from '$lib/server/browser/registry.js';

const URL_OK = /^https?:\/\/|^data:text\/html/;
const SEARCH_URL = 'https://www.google.com/search?q=';

export const POST = async (ctx: { params: { id: string }; request: Request }): Promise<Response> => {
	let body: { input?: unknown };
	try {
		body = (await ctx.request.json()) as typeof body;
	} catch {
		return json({ error: 'BAD_REQUEST' }, { status: 400 });
	}
	if (typeof body.input !== 'string') {
		return json({ error: 'BAD_INPUT', reason: 'input must be a grammar string' }, { status: 400 });
	}
	const cmd = parseTabCommand(body.input);
	if (cmd.kind === 'error') {
		return json({ error: 'BAD_INPUT', reason: cmd.error }, { status: 400 });
	}
	// ADR-0087 D2 + ADR-0088 D4 — the command response carries the receipt,
	// RECOMPUTED PER CALL from the glass's OWN mirror (frames advancing + the
	// target url decide live vs mirroring:start-page vs unattached; an
	// unresolved owner keeps ADR-0087's unverified). The command proceeds
	// whatever the receipt says — honesty never gates the action.
	let receipt: { panelAttached: boolean; visibility: string; rehomed?: boolean } = { panelAttached: false, visibility: 'unverified' };
	try {
		receipt = await browserRegistry.glassReceipt(ctx.params.id);
	} catch { /* unverified — a dead id confesses */ }
	const withReceipt = (payload: Record<string, unknown>) => json({ ...payload, ...receipt });
	try {
		if (cmd.kind === 'focus') {
			const entry = browserRegistry.peek(ctx.params.id);
			const res = resolveTab(entry, cmd.tabId);
			if (!res.ok) return json({ error: 'NO_TARGET', reason: res.error }, { status: 404 });
			await browserRegistry.activate(ctx.params.id, res.targetId);
			if (cmd.url) {
				const target = URL_OK.test(cmd.url) ? cmd.url : SEARCH_URL + encodeURIComponent(cmd.url);
				await browserRegistry.navigate(ctx.params.id, target, { waitLoad: true, targetId: res.targetId });
			}
			return withReceipt({ tabId: res.tabId, targetId: res.targetId, ...(await browserRegistry.pageInfo(ctx.params.id, res.targetId)) });
		}
		if (cmd.kind === 'close') {
			return withReceipt(await browserRegistry.closeTab(ctx.params.id, cmd.tabId));
		}
		if (cmd.kind === 'open') {
			const url = cmd.url ?? SEARCH_URL + encodeURIComponent(cmd.text ?? '');
			return withReceipt(await browserRegistry.openTab(ctx.params.id, url));
		}
		if (cmd.kind === 'url-or-search') {
			const target = URL_OK.test(cmd.text) ? cmd.text : SEARCH_URL + encodeURIComponent(cmd.text);
			await browserRegistry.navigate(ctx.params.id, target, { waitLoad: true });
			return withReceipt(await browserRegistry.pageInfo(ctx.params.id));
		}
		// query-active — the only kind left
		return withReceipt(await browserRegistry.pageInfo(ctx.params.id));
	} catch (err) {
		if (err instanceof BrowserRegistryRefusal) {
			return json(
				{ error: err.code, reason: err.message },
				{ status: err.code === 'NO_SESSION' || err.code === 'NO_TARGET' ? 404 : 409 }
			);
		}
		throw err;
	}
};
