#!/usr/bin/env node
// dsi-whatsapp — the published spelling of `pnpm floor` (ADR-0093 D3): status | on | off | pair | unpair [--bot <name>] [--slot k].
// No logic lives here. The shim calls floor-cli's exported main() EXPLICITLY: floor-cli's own
// isMain guard compares argv[1] with its URL and never fires from a shim — a shim that forgot
// this call would exit 0 silently. Points at dist/ — the COMPILED floor-cli (0.1.1): Node refuses to
// strip types from any file under node_modules (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING), so an
// installed package could never import ../src/*.ts. dist/ is built by prepack / prepublishOnly.
import { main } from '../dist/floor-cli.js';

main(process.argv.slice(2))
	.then((code) => {
		process.exitCode = code;
	})
	.catch((err) => {
		console.error(`[floor] fatal: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	});
