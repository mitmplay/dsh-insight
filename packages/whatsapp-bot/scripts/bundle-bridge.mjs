#!/usr/bin/env node
// E1 (ADR-0098 D1 amendment): a face's dist/ is SELF-CONTAINED. tsconfig.build.json lifts rootDir to
// packages/ so the bridge's modules compile beside the face's (dist/telegram-bot/src, dist/chat-bridge/src).
// `paths` does not rewrite bare specifiers (probed), so this pass turns every
// '@deepseek-insight/chat-bridge/<m>.ts' into the relative dist/chat-bridge/src/<m>.js and fails if one
// survives. It also moves the face's own modules back to dist/ root: bin/ and `start` import dist/index.js.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const dist = join(import.meta.dirname, '..', 'dist');
const SCOPE = '@deepseek-insight/chat-bridge/';
const bridge = join(dist, 'chat-bridge', 'src');
const FACE = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).name.split('/')[1];
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));

// tolerant of a half-moved tree: only the face dir's presence says there is something to lift
const face = join(dist, FACE, 'src');
if (existsSync(face)) {
	for (const f of readdirSync(face)) renameSync(join(face, f), join(dist, f));
	rmSync(join(dist, FACE), { recursive: true });
}
if (!existsSync(bridge)) throw new Error(`bundle-bridge: ${bridge} missing — tsconfig.build.json must include ../chat-bridge/src`);

// one regex for the whole specifier: the scope prefix, the module name, the .ts the source wrote
const SPECIFIER = /@deepseek-insight\/chat-bridge\/([\w-]+)\.ts/g;
let rewritten = 0;
const js = walk(dist).filter((f) => f.endsWith('.js'));
for (const file of js) {
	const rel = './' + relative(dirname(file), bridge).replaceAll('\\', '/') + '/';
	const out = readFileSync(file, 'utf8').replace(SPECIFIER, (_m, name) => {
		rewritten++;
		return rel + name + '.js';
	});
	writeFileSync(file, out);
}
const survivors = js.filter((f) => readFileSync(f, 'utf8').includes('@deepseek-insight/chat-bridge'));
if (rewritten === 0 || survivors.length) {
	console.error(`bundle-bridge: a bridge specifier survived in ${dist}: ${survivors.join(', ') || 'none rewritten'}`);
	process.exit(1);
}
// stderr: `npm pack --json` runs prepack, and stdout must stay pure JSON (the manifest test parses it)
console.error(`bundle-bridge: rewrote ${rewritten} bridge specifiers`);
