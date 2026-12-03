#!/usr/bin/env node
// dsi-telegram — the published spelling of `pnpm floor` (ADR-0093 D3): status | on | off [--slot k].
// No logic lives here. The shim calls floor-cli's exported main() EXPLICITLY: floor-cli's own
// isMain guard compares argv[1] with its URL and never fires from a shim — a shim that forgot
// this call would exit 0 silently. Node >= 22.19 strips the .ts types (D2): the tarball is the source.
import { main } from '../src/floor-cli.ts';

main(process.argv.slice(2))
	.then((code) => {
		process.exitCode = code;
	})
	.catch((err) => {
		console.error(`[floor] fatal: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	});

