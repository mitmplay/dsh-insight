#!/usr/bin/env node
// The `dsi` CLI. `dsi web` serves the SvelteKit production build (adapter-node
// output) without rebuilding — the same split as `dsh web`: `pnpm run build`
// prepares the artifacts, this launcher only runs them. The build is resolved
// relative to this file, not the cwd, so a globally installed or npx-run
// package serves its own bundled build from any directory.
// `--zai` (on `dsi dsh --sync` / `dsi dsh --blueprints`) bootstraps a fresh DSH install:
// it adds the ZAI provider and the default model as patch entries in the
// active profile's ~/.dsh/profiles/<profile>/cordis.patch.yml — the file the
// host composes entry config from (idempotent — existing entries win). The
// legacy flat ~/.dsh/settings.yaml is DSH's import-tombstoned past; the
// standalone `dsi zai` command was
// decommissioned — the flag does the same work before anything boots.
// `--tg` / `--wa` (on `dsi dsh --sync`) and `dsi dsh --blueprints` write the Face
// MCP door row (mcp-server-dsi) into the active profile's cordis.patch.yml, so
// the operator's own desk session answers /dsi-telegram and /dsi-whatsapp
// (ADR-0129 The Desk Door, 2026-12-17). Idempotent — an existing row wins.
// `dsi dsh --token <token>` copies a dsh launch token into DSI's config
// ($DSI_CONFIG_PATH or ~/.dsi/settings.yaml, key dsh.authToken — the same
// file scripts/dsh-web-synced.sh keeps fresh). `dsi dsh --sync` runs that
// script AND serves the dsi build — one foreground pair, one Ctrl-C.
// `--dev` serves the Vite dev server instead of the build (sources only).
// `dsi dsh --sync-kills` sweeps orphans a lost previous run left behind.
// `dsi dsh --ov` (or --sync --ov, or --blueprints --ov) installs the OpenViking
// memory plugin into
// the active dsh profile by delegating to `dsh plugin ... add` (idempotent).
// DSH_PATH (2026-11-11): point --sync at a DSH SOURCE CHECKOUT instead of
// the published npm pin — `DSH_PATH=~/agentic-ai/deepseek-harness pnpm dsi
// dsh --sync` synthesizes the DSH_WEB_CMD launcher (`pnpm --dir <path> dsh`)
// the sync script already honors, so an npm release that has not landed yet
// cannot block the floor. An explicit DSH_WEB_CMD wins. DSH_VERSION=x.y.z
// (same day) downgrades to a specific npm version instead — DSH_PATH wins
// if both are set.

import { spawn, spawnSync } from 'node:child_process';
import { portInUse, probeHost, waitPortListening } from './lib/port-probe.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';


import { mirrorSkills } from './lib/mirror-skills.mjs';
import { dshLauncherCmd, parsePluginArgs, takeoverFloorPorts, hostBounceDecision, floorUiPort, parseDevFloorPids, launchUrl, tokenFromSettings } from './lib/plugin-chain.mjs';
import { parseDevArg, devModeEnv, modeFromBoolean, resolveBounceMode, extractInspectArgs, parseInspectArgsFromEnv } from './lib/dev-mode.mjs';
import { brainBannerLines } from './lib/mcp-banner.mjs';
import { addZaiProvider as addZaiPatch, zaiPatchPath } from './lib/zai-patch.mjs';
// ADR-0129 The Desk Door: the door flag owns its door — --tg/--wa (on --sync)
// and --blueprints write the mcp-server-dsi row into the active profile so the
// operator's OWN desk session answers /dsi-telegram and /dsi-whatsapp.
import { addFaceDoorRows, planFaceDoor, slotsPresent } from './lib/face-door-patch.mjs';
// ADR-0150 D1–D6: the two browser rows the bootstrap writes itself — the
// `browse` CLI's MCP row and the glass client row — on --sync and --blueprints.
import { addBrowseRow, planBrowseDoor, resolveBrowseCommand } from './lib/browse-patch.mjs';
import { addGlassRow } from './lib/glass-patch.mjs';
// ADR-0136 D2/D4: the one resolver of the floor's home — stamped into every child beside DSI_UI.
import { dsiHome, harnessHome } from '@deepseek-insight/chat-bridge/home.js';
import { ensureGlassBrowser } from './lib/glass-browser-bootstrap.mjs';
import { acquireFloorLock, decideDevAdmission, findLiveDevHolder, lockPathForSlot, releaseFloorLock } from './lib/floor-lock.mjs';
import { wireFloorTeardown } from './lib/floor-teardown.mjs';
import { parseProcs, sweepOrphans } from './lib/floor-sweep.mjs';
import { ensureTelegramBot, startTelegramBot, parseTg } from './lib/telegram-door.mjs';
// ADR-0107: the WhatsApp face of the same door — --wa[=<name>].
import { ensureWhatsAppBot, startWhatsAppBots, parseWa } from './lib/whatsapp-door.mjs';
import { settingsDoc } from './lib/bot-door.mjs';
import { ensureVoice, voiceHint } from './lib/voice-shelf.mjs';
import { TLS_PORT, caddyBin, caddyDir, caddyfilePath, ensureTls, stopLeftoverCaddy } from './lib/tls-door.mjs';
import { applySlotHomes, applySlotSugar, parseSlot, slotPorts } from './lib/slot-sugar.mjs';
import { isDevFloorAlive, devFloorPid, floorCommand, readFloorEnv } from './lib/dev-floor-procs.mjs';
import { dsiConfigPath, dsiTemplatePath, ensureDsiConfig, ensureDsiToken, readTlsBlock, setDshAuthToken } from './lib/dsi-config.mjs';
import { runOvPlugin } from './lib/ov-plugin.mjs';
import { ensureBlueprints, waitForBlueprints, REQUIRED_BLUEPRINTS } from './lib/blueprint-shelf.mjs';
import { applyDshPathSugar, applyDshVersionSugar, browserOpenUrl, dshWebVersion, dshPackageCached, dsiVersion, warnIfFirstRunDownload, hostPortFromArgs } from './lib/host-launch.mjs';
import { parseWebTargetArgs, resolveHostTarget } from './lib/host-target.mjs';
import { canAutoOpenBrowser, defaultBrowserLaunchContext } from '@deepseek-insight/chat-bridge/browser-launch.js';

// Layman-facing help: wrapped near 76 columns, continuation lines indented,
// the recommended one-liner first. --zai is optional on purpose — no GLM
// account, no problem, the flag can simply be dropped.
const USAGE = [
	'usage: dsi <command>',
	'',
	'  Recommended first run (fetches and serves the latest DSI):',
	'',
	'      npx @deepseek-insight/dsi@latest dsh --sync --zai',
	'',
	'  One command, one window: it starts the DSH host AND the DSI page',
	'  together in the foreground — one Ctrl-C stops both. Every flag, once —',
	'  the same flag means the same thing on any command that accepts it:',
	'',
	'      --sync   sync the one-time launch token into ~/.dsi/settings.yaml,',
	'               then serve host + page as one pair',
	'      --zai    bootstrap the GLM (Z.AI) provider into the active profile',
	'               ~/.dsh/profiles/<profile>/cordis.patch.yml',
	'               before anything boots. No GLM account? Skip it — drop this',
	'               flag and keep whatever provider you already configured:',
	'',
	'      npx @deepseek-insight/dsi@latest dsh --sync',
	'',
	'      DSI_SLOT=<k>  one digit for the whole floor (ADR-0094 D1): fills',
	'              DSI_PORT=5k74/5k75, DSH_PORT=3k80, GLASS_PORT=8k15.',
	'              Any port you set yourself wins — a shared host or a brain',
	'              on another machine is a legal break of the pattern.',
	'',
	'      --token <token>',
	'               on `dsi dsh --token`, store the launch token as dsh.authToken',
	'               in ~/.dsi/settings.yaml; on `dsi web`, pass it in memory to',
	'               the DSI server without modifying ~/.dsi/settings.yaml',
	'      --dev    serve the Vite dev server instead of the built page (takes',
	'               port 5175; needs a full checkout: pnpm install). Optional',
	'               value: --dev in-process boots the DSH host INSIDE the dev',
	'               server process; --playwright-mcp (with --dev) embeds the',
	'               glass browser\'s MCP brain in-process too (ADR-0029 D7).',
	'               server process (one process, one Ctrl-C; host still on',
	'               port 3180; token via in-process intercept). Bare --dev',
	'               keeps the two-port pair; --dev pair is the same spelled out.',
	'      --sync-kills',
	'               kill orphaned dsh/dsi processes left by an earlier run',
	'      --ov    install the OpenViking memory plugin into the active dsh',
	'              profile (dsh plugin ... add). Client only — the memory',
	'              server itself is set up separately (dsi-ov-setup skill)',
	'      --voice   install what voice notes need on this machine, before',
	'              anything boots: whisper-cpp and ffmpeg (Homebrew when',
	'              present — otherwise one line says what to run), the whisper',
	'              model ggml-base.bin (pinned sha256) into ~/.dsi/models, then',
	'              a speech smoke test. Idempotent. Nothing downloads unless you',
	'              pass this flag (ADR-0156 D1/D2)',
	'      --tls[=<hostname>]',
	'              open the desk over https (ADR-0158 D4–D7): installs an',
	'              xcaddy-built Caddy with the Dynu DNS module into ~/.dsi/bin,',
	'              writes the tls block into ~/.dsi/settings.yaml and a',
	'              Caddyfile into ~/.dsi/caddy (basic auth; one reverse_proxy',
	'              to the DSI page only). Export DYNU_API_KEY first — it is read',
	'              from the environment at run time and never written to disk.',
	'              On --sync it starts Caddy with the pair and prints the https',
	'              URL once the page answers. Floor 1 only (unset DSI_SLOT).',
	'              Nothing is brewed, built or downloaded without this flag',
	'      --tg[=<name>]',
	'              start every declared Telegram bot (or just <name>) once the',
	'              page answers (ADR-0093 D7, ADR-0102 D2/D3); installs the bot',
	'              package (@deepseek-insight/telegram-bot) when it is missing',
	'              or its version differs from the package.json pin (ADR-0118).',
	'              Reads telegram.bots[] in ~/.dsi/settings.yaml — invalid → one',
	'              warning, no bot. --tg=<name> for an undeclared name → one',
	'              line naming the declared bots, nothing started',
	'      --wa[=<name>]',
	'              start every declared WhatsApp bot (or just <name>) once the',
	'              page answers (ADR-0107 D2/D3); installs the bot package',
	'              (@deepseek-insight/whatsapp-bot) when it is missing or its',
	'              version differs from the package.json pin (ADR-0118). Reads',
	'              whatsapp.bots[] in ~/.dsi/settings.yaml — invalid → one',
	'              warning, no bot. A bot that is not paired yet is PAIRED, one',
	'              per run, and the terminal says where its QR is; the others',
	'              are named. --wa=<name> for an undeclared name → one line',
	'              naming the declared bots, nothing started',
	'              --tg / --wa print one hint when voice notes are off (run:',
	'              dsi dsh --voice) — they never install it (ADR-0156 D3)',
	'      --plugin <add|remove> <pkg> [--profile <p>]',
	'              run the dsh plugin command, then bounce the floor:',
	'              killOrphans + token re-sync + re-serve (The Plugin Rack',
	'              ADR D5). --plugin-restart is the bounce alone.',
	'',
	'  Ports: `dsi dsh --sync` serves the DSI page on 5174 and opens your',
	'  browser there. With --dev the Vite dev server takes 5175 instead',
	'  and the browser follows. Override with DSI_PORT=<n>. The HOST half',
	'  takes 3180 by default; when that port is held by a dsh web you',
	'  must keep running (another conversation floor), forward',
	'  --port <n> (or DSH_PORT=<n>; the flag wins) — it goes to `dsh web`',
	'  and DSI follows it automatically. GLASS_PORT=<n> moves the brain',
	'  (the glass browser MCP, default 8115). A pre-set GLASS_BRAIN_URL',
	'  overrides the computed brain address byte-for-byte. On a VM floor,',
	'  stamp GLASS_CHASSIS_URL=http://<host>:<port> (run `node bin/dsi-chassis.mjs --bind <host>`',
	'  there) and Shift+click births the visible glass window on THAT',
	'  machine; unset, the window is born locally exactly as always.',
	'',
	'  All commands (flags — see above):',
	'',
	'      dsi web [--port <n> | --dsh-url <url>] [--token <token>] [--dev] [--tg[=<name>]] [--wa[=<name>]] [--voice]',
	'                   attach the DSI Face to an existing DSH host over HTTP',
	'                   (in-memory token; never touches ~/.dsh; DSI_PORT default',
	'                   5174 / 5175 with --dev, HOST default 127.0.0.1 — the root',
	'                   script pnpm dsi sets HOST=0.0.0.0 (LAN-reachable);',
	'                   HOST=127.0.0.1 pnpm dsi … restores loopback)',
	'      dsi dsh --blueprints [--zai] [--ov] [--voice]',
	'                   one-shot Brain provisioning on the DSH machine: installs',
	'                   bot blueprints, sealed skills, and optional --zai/--ov',
	'                   into ~/.dsh without starting a host or page',
	'                   also writes the Face MCP row (mcp-server-dsi) into the',
	'                   active profile so /dsi-telegram and /dsi-whatsapp work at the desk',
	'      dsi dsh --token <token>',
	'                   store the dsh launch token in ~/.dsi/settings.yaml',
	'      dsi dsh --sync [--zai] [--dev] [--ov] [--voice] [--tls[=<host>]]',
	'                   run dsh-web-synced.sh (dsh web + token sync) AND serve',
	'                   dsi — see the recommended command above',
	'                   --tg / --wa also write the Face MCP row (mcp-server-dsi) into',
	'                   the active profile before the host boots (ADR-0129)',
	'                   DSH_PATH=<dsh checkout> runs the host from that source',
	'                   tree instead of the npm pin (needs pnpm install there)',
	'                   DSH_VERSION=x.y.z runs that npm version instead of the pin',
	'                   (DSH_PATH wins if both are set)',
	'      dsi dsh --ov',
	'                   install the OpenViking memory plugin into the active',
	'                   dsh profile (idempotent; alone, without --sync)',
	'      dsi dsh --sync-kills',
	'                   kill orphaned dsh/dsi processes left by an earlier run',
	'      dsi dsh --plugin add git+https://github.com/Temoa/dsh-rules-paths.git',
	'                   install via dsh plugin, then restart the pair (The',
	'                   Plugin Rack ADR D5); --plugin-restart bounces alone',
	'      dsi dsh --plugin remove <pkg>'
].join('\n');

const command = process.argv[2];
if (command === '--help' || command === '-h' || command === 'help') {
	console.log(USAGE);
	process.exit(0);
}
if (command !== 'web' && command !== 'dsh') {
	console.error(command === undefined ? 'dsi: missing command' : `dsi: unknown command "${command}"`);
	console.error(USAGE);
	process.exit(64);
}

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── dsi zai ────────────────────────────────────────────────────────────────

// ── dsi dsh ────────────────────────────────────────────────────────────────

/** One pkill -f sweep per orphan signature. The patterns match only the
 *  process shapes this CLI and the sync script mint — the sync script, the
 *  npx-published dsh bin, the source-launched dsh bin, and the dsi server
 *  entry — so a plain sweep cannot reach unrelated processes. */
const ORPHAN_PATTERNS = [
	'dsh-web-synced.sh',
	'@deepseek-ai/dsh/lib/bin.js',
	// The npx-published launch's REAL argv shape (observed 2026-11-06:
	// `node …/_npx/<hash>/node_modules/.bin/dsh web`) — the published
	// package's own .bin shim, which neither lib/bin.js nor the npx shims
	// pattern above matches.
	'_npx/[^/]*/node_modules/.bin/dsh',
	'apps/cli/src/bin.ts web',
	'deepseek-insight/build/index.js',
	// --dev mode's UI half (scoped to the DSI checkout's vite, never a
	// foreign project's dev server).
	'deepseek-insight/node_modules/vite/bin/vite.js',
	// The TLS door's third child (ADR-0158 D7), scoped to DSI's own binary and Caddyfile — only the
	// dead-parent shape lands here; a reparented leftover (ppid 1) is stopLeftoverCaddy's, below.
	'\\.dsi/bin/caddy run --config'
];

if (command === 'dsh') {
	const flag = process.argv[3];
	// ADR-0141 D1/D2 (live gate 2026-12-23, FAIL-1): the homes from the slot come
	// FIRST — before any writer of ~/.dsh (--zai, --ov, the Face-door rows, the
	// blueprints), any sweep and any port set. Until this line the --sync branch
	// ran addZaiProvider/runOvPlugin above the sugar and read floor 1's profile
	// under DSI_SLOT=2. Mode-independent (the ports are the second half, applied
	// where each verb knows its mode); an inherited home naming another floor is
	// refused here, once, for every dsh verb. `web` is not this command: it
	// attaches, and sugars itself with harnessHomeFromSlot: false (Wave 5.2).
	if (!applySlotHomes()) process.exit(64);
	if (flag === '--token') {
		const token = process.argv[4];
		if (token === undefined || token === '') {
			console.error('dsi dsh: --token needs the launch token as its value');
			process.exit(64);
		}
		setDshAuthToken(token);
		process.exit(0);
	}
	if (flag === '--ov') {
		runOvPlugin();
		process.exit(0);
	}
	// ADR-0158 D4: the door installer runs ALONE — the binary, the tls block, the Caddyfile;
	// nothing boots. `--tls` keeps the stored hostname, `--tls=<host>` sets it once. (argv[3] is
	// `--tls=<host>` when typed, so the equality alone cannot see it.)
	if (flag === '--tls' || (flag ?? '').startsWith('--tls=')) {
		const hostname = (flag ?? '').startsWith('--tls=') ? flag.slice('--tls='.length) : null;
		const r = await ensureTls({ hostname, uiPort: process.env.DSI_PORT ?? '5174' });
		if (r.ok && r.url) console.log('desk at ' + r.url + ' (user dsi, the password printed above)');
		process.exit(r.ok ? 0 : 1);
	}
	// ADR-0156 D1: the installer runs alone, before anything boots — the one path that downloads.
	if (flag === '--voice') {
		const report = await ensureVoice({ settings: readSettingsDoc() });
		process.exit(report.ok ? 0 : 1);
	}
	if (flag === '--sync') {
		// --zai and --dev are dsi-side flags, stripped from the args the sync
		// script forwards to `dsh web` (which would refuse them):
		// --zai bootstraps the ZAI provider BEFORE the host boots, so the fresh
		// settings are picked up by this very run.
		// --dev serves the Vite dev server instead of the built UI — the same
		// HMR surface as `pnpm dev`, beside the same synced host.
		const rest = process.argv.slice(4);
		const withZai = rest.includes('--zai');
		const withOv = rest.includes('--ov');
		// ADR-0156 D1: --voice is a dsi-side flag — installed here, before the host spawns, and
		// stripped from the args the sync script forwards to `dsh web` (which would refuse it).
		const withVoice = rest.includes('--voice');
		const restNoVoice = withVoice ? rest.filter((a) => a !== '--voice') : rest;
		// ADR-0158 D7: --tls is a dsi-side flag too — stripped the same way before the host spawn.
		const tls = parseTls(rest);
		const restNoTls = tls.flag ? restNoVoice.filter((a) => a !== '--tls' && !a.startsWith('--tls=')) : restNoVoice;
		// ADR-0093 D7 (--tg), amended by ADR-0102 D2/D3: --tg = every declared
		// bot, --tg=<name> = just that one. Install the bot package before
		// anything boots (so the operator watches the install); start after the
		// page answers. The flag is parsed HERE, in the door's own parseTg.
		const tg = parseTg(rest);
		// ADR-0107 D2–D4: --wa is the second face of the same door — parsed here,
		// installed before anything boots, started after the page answers.
		const wa = parseWa(rest);
		// The Glass Browser (ADR-0029 D7, amendment A6 D7c): --playwright-mcp
		// opts ANY floor into the in-process MCP brain — a dsi-side flag,
		// stripped before the host spawn (dsh web would refuse it) and carried
		// to the server as an env marker (DSI_MCP_IN_PROCESS, dev-mode.mjs).
		const withPlaywrightMcp = restNoTls.includes('--playwright-mcp');
		const restNoMcp = withPlaywrightMcp ? restNoTls.filter((a) => a !== '--playwright-mcp') : restNoTls;
		// A6 D7d: say out loud what the flag chose, in plain language, BEFORE
		// any child spawns — an unannounced behavior change is a silent trap.
		if (withPlaywrightMcp) {
			const { mode: bannerMode } = parseDevArg(restNoMcp);
			for (const line of brainBannerLines(bannerMode !== 'build')) console.log(line);
		}
		if (withZai) addZaiProvider();
		if (withOv) runOvPlugin();
		if (tg.flag) ensureTelegramBot();
		if (wa.flag) ensureWhatsAppBot();
		// ADR-0156 D1/D3: --voice installs BEFORE the hint is judged (a just-installed engine prints no
		// stale "off"), and the hint is one line per launch, after the bot packages are ensured and
		// before the host boots — --tg/--wa never install voice.
		if (withVoice) {
			const report = await ensureVoice({ settings: readSettingsDoc() });
			if (!report.ok) process.exit(1);
		}
		// ADR-0158 D4/D7 (--tls): the two refusals come FIRST — slot, then key — each BEFORE anything is
		// installed; the install runs here, at the --voice slot, before any writer of the homes below and
		// before the host spawns. The page port is the --sync rule itself (a slot ≥ 2 is refused above).
		// The result rides to runSyncedPair through opts.tls — never a module global.
		if (tls.flag) {
			if (parseSlot(process.env.DSI_SLOT) !== null) {
				console.error('dsi dsh: --tls serves one hostname on floor 1 only in v1 — unset DSI_SLOT (ADR-0158 D7)');
				process.exit(64);
			}
			if (!process.env.DYNU_API_KEY) {
				console.error('dsi dsh: --tls needs the Dynu API key in the environment — export DYNU_API_KEY=... (it is never written to disk)');
				process.exit(1);
			}
			const uiPortForTls = process.env.DSI_PORT ?? (parseDevArg(restNoTls).mode === 'build' ? '5174' : '5175');
			const r = await ensureTls({ hostname: tls.hostname, uiPort: uiPortForTls });
			if (!r.ok) process.exit(1);
			tls.url = r.url;
			// bare --tls took the hostname from settings (ensureTls kept the block) — the vite child needs it for allowedHosts (D7).
			tls.hostname = tls.hostname ?? readTlsBlock()?.hostname ?? null;
		}
		if (tg.flag || wa.flag) {
			const hint = voiceHint(readSettingsDoc());
			if (hint) console.log(hint);
		}
		// ADR-0129 D1/D3: a door flag writes the desk row BEFORE the host spawns,
		// so it is composed on this very boot (a bare --sync writes nothing).
		// ADR-0137 D1: one row per floor that has a home here. The k ≥ 2 url is
		// static, so the mode decides its port now (build → 5k74, --dev → 5k75).
		if (planFaceDoor({ verb: 'sync', tg: tg.flag, wa: wa.flag })) addFaceDoor(parseDevArg(restNoMcp).mode === 'build' ? 'build' : 'dev');
		// ADR-0150 D5/D6: the browser rows ride every --sync (Gate 1 skips browse).
		addBrowseDoor({ playwrightMcp: withPlaywrightMcp });
		addGlassDoor();
		runSkillsMirror();
		applyDshPathSugar();
		applyDshVersionSugar();
		// The Glass Bootstrap (ADR 2026-11-05, D1): probe the glass browser
		// BEFORE the pair spawns — system Chrome first, cached chromium second,
		// a one-time pinned fetch last (soft failure; DSI_SKIP_BROWSER_INSTALL=1
		// skips). The bounce chain never fetches — only this first-run branch.
		const glass = ensureGlassBrowser({
			packageRoot,
			spawnSync,
			env: process.env,
			log: (line) => console.log(line)
		});
		if (glass.action === 'fetched') console.log(`dsi dsh: chromium ${glass.reason} — the glass browser is ready`);
		// --dev parse (D4): 'in-process' | 'pair' consumed as a value; bare
		// --dev stays 'pair'. dsi-side flags stripped before the host spawn.
		const { mode, rest: hostArgs0 } = parseDevArg(restNoMcp);
		// D7: inspector flags ride the vite child's execArgv, never the host.
		const { rest: hostArgs, execArgv: inspectExecArgv } = extractInspectArgs(hostArgs0);
		// DSI_SLOT (ADR-0094 D1): fill the floor's three ports from one digit —
		// after the mode is known (build → 5k74, dev → 5k75), before the pair reads them.
		if (!applySlotSugar(mode)) process.exit(64);
		runSyncedPair(hostArgs, mode, inspectExecArgv, { playwrightMcp: withPlaywrightMcp, telegram: tg.flag, telegramOnly: tg.only, whatsapp: wa.flag, whatsappOnly: wa.only, tls });
	} else if (flag === '--plugin' || flag === '--plugin-restart') {
		// The Plugin Rack ADR (2026-09-27, D3/D5): the dsh CLI is the writer,
		// dsi owns the bounce. Install/remove delegates to the launcher rule
		// (DSH_WEB_CMD override, else the pinned npx dsh), fails loud, and
		// ONLY a successful apply reaches the restart chain: killOrphans,
		// then the synced pair (dsh web + token re-sync + DSI re-serve).
		const parsed = parsePluginArgs(process.argv.slice(3), {
			envProfile: process.env.DSH_PROFILE ?? 'web'
		});
		if (parsed === null) {
			console.error(`dsi dsh: unknown flag "${flag}"`);
			console.error(USAGE);
			process.exit(64);
		}
		if ('error' in parsed) {
			console.error('dsi dsh: ' + parsed.error);
			process.exit(64);
		}
		if (parsed.action !== 'restart') {
			const cmd = dshLauncherCmd(parsed.profile, parsed.action, parsed.pkg, dshWebVersion());
			console.log(`dsi dsh: plugin ${parsed.action} into the ${parsed.profile} profile (${cmd})`);
			const result = spawnSync('/bin/sh', ['-c', cmd], { stdio: 'inherit' });
			if (result.error !== undefined) throw result.error;
			const code = result.status ?? 1;
			if (code !== 0) {
				console.error(`dsi dsh: plugin ${parsed.action} failed (exit ${code}) — nothing bounced; fix the cause above, then re-run`);
				process.exit(code);
			}
		}
		console.log('dsi dsh: bouncing the floor (orphan sweep + synced pair re-run)');
		// Dev-floor detection must run BEFORE the sweep kills what it would
		// detect (RCA 2026-09-27, second order): the DSI_DEV env marker only
		// exists on floors launched by THIS CLI's dev launcher — a floor from
		// before the marker existed, or from plain `pnpm dev`, carries none.
		// The vite dev process itself is visible to pgrep (unlike the npx
		// shims — different argv rewriting), so ask the process table.
		// D6 (2026-10-11): the boolean is no longer enough — an in-process
		// floor re-served as 'pair' would double-spawn the host. Read the
		// alive vite's DSI_DEV_MODE via ps -E BEFORE the sweep, resolve the
		// enum, restore exactly what was running.
		const floorEnvDump = readFloorEnv(devFloorPid());
		const mode = resolveBounceMode({
			flagDev: parsed.dev === true,
			devFloorAlive: isDevFloorAlive(),
			floorEnv: floorEnvDump
		});
		// The Faithful Bounce (ADR 2026-10-13, D3): the SAME floor env that
		// records the mode records the inspector flags — re-forward them so
		// the bounce boot comes back debuggable when it left that way.
		const bounceExecArgv = parseInspectArgsFromEnv(floorEnvDump);
		// ADR-0141 D1: the bounce re-serves THIS slot, so its ports come from the
		// digit BEFORE the sweep reads them — floorPortSet() below is slot-aware,
		// and a DSI_SLOT=2 bounce must never free 3180/5174/5175 (floor 1's).
		if (!applySlotSugar(mode)) process.exit(64);
		// ADR-0025 D1/D3 — the bounce fork: an in-process floor with a live
		// bounce verb bounces AT THE HOST via the running floor's route; the
		// vite process never dies and the sweep is SKIPPED. Pair/build floors,
		// a missing verb, or an unreachable route take the sweep below.
		const sweepAndReserve = async () => {
			// ADR-0135 D2/D4: the bounce frees the floor's own ports — the page
			// where HOST serves it, the host port (3180 in floorPortSet) on loopback.
			const bounceProbeHost = (port) => floorProbeHost(port, 3180, probeHost(process.env.HOST));
			await killOrphans({ probeHostFor: bounceProbeHost });
			// The pkill sweep cannot see every floor shape (RCA 2026-09-27: the
			// npx shims — 'npm exec @deepseek-ai/dsh…' and '.bin/dsh web' — are
			// invisible to pkill -f on macOS, so the dsh host survived holding
			// 3080 and preflightPort exited 64, killing the detached chain
			// silently). The bounce chain owns the DSI ports by contract, so
			// free them by listener, not by name.
			await freeFloorPorts(floorPortSet(), bounceProbeHost);
			// Restore the SAME UI mode the floor was serving. The bounce's
			// boolean signal normalizes to 'pair'/'build' inside runSyncedPair;
			// 3.5 teaches the bounce the full enum via DSI_DEV_MODE.
			runSyncedPair([], mode, bounceExecArgv, { playwrightMcp: false }); // the bounce never invents the brain (restores mode only)
		};
		const bounceVerdict = await hostBounceDecision({
			mode,
			post: async () => {
				// ADR-0025 Wave 3 gate finding (2026-10-14): the route is a DSI
				// (vite) route - POST the vite UI port, not the DSH host port.
				const uiPort = floorUiPort({
					floorEnv: floorEnvDump,
					command: floorCommand(devFloorPid())
				});
				const res = await fetch('http://127.0.0.1:' + uiPort + '/api/plugins/host-bounce', { method: 'POST' });
				return res.ok;
			},
			sweep: sweepAndReserve,
		});
		if (bounceVerdict === 'host') {
			console.log('dsi dsh: host-level bounce done via the running floor — vite never died, sweep skipped (ADR-0025)');
			// D4 amended (2026-10-14): the DSH launch token is minted inside the
			// host process (dsh-client-connection processLaunchToken, a WeakMap on
			// the cordis root — no preset seam), so the bounce CANNOT re-boot with
			// the old token. The bounce's announce intercept lands the NEW token in
			// settings.yaml; hand the operator a URL that works on first click.
			await new Promise((r) => setTimeout(r, 1500));
			const fresh = tokenFromSettings(readFileSync(dsiConfigPath(), 'utf-8'));
			const url = launchUrl({ port: process.env.DSH_HOST_PORT ?? 3180, token: fresh });
			if (url) console.log('dsi dsh: fresh launch URL after the bounce (loaded pages keep working — durable cookie):\n\t  ' + url);
		} else {
			console.log('dsi dsh: host bounce unavailable — whole-floor sweep fallback (ADR-0025 D3)');
			await sweepAndReserve();
		}
	} else if (flag === '--sync-kills') {
		await killOrphans({ takeover: true, probeHostFor: (port) => floorProbeHost(port, 3180, probeHost(process.env.HOST)) }); // the explicit kill verb consents to freeing the floor ports
		process.exit(0);
	} else if (flag === '--blueprints') {
		// ADR-0119 D3: one-shot Brain provisioning on the DSH machine — installs
		// blueprints, sealed skills, and optional --zai / --ov into ~/.dsh without
		// spawning a DSH host, DSI server, or bots.
		// The version banner comes FIRST (ADR-0121 D2, operator ask 2026-12-15):
		// this verb is run via `npx @deepseek-insight/dsi@latest`, so the one
		// fact the operator cannot know from the command line is WHICH dsi just
		// ran. Every other line below (DSH_VERSION sugar, mounts, seal counts)
		// is read against that number — name it before anything is inferred.
		console.log(`dsi dsh v${dsiVersion()}: blueprints — provisioning ~/.dsh on this machine`);
		const rest = process.argv.slice(4);
		const withZai = rest.includes('--zai');
		const withOv = rest.includes('--ov');
		// ADR-0156 D1: --voice is accepted anywhere in argv; it runs after the blueprints, exit by its report.
		const withVoice = rest.includes('--voice');
		const unknown = rest.filter((arg) => arg !== '--zai' && arg !== '--ov' && arg !== '--voice');
		if (unknown.length > 0) {
			console.error(`dsi dsh --blueprints: unknown flag "${unknown[0]}"`);
			console.error(USAGE);
			process.exit(64);
		}
		applyDshPathSugar();
		applyDshVersionSugar();
		// The homes were sugared at the top of the dsh command; the one-shot verb
		// takes the full sugar too, BEFORE its writers (live gate FAIL-1: this
		// branch never sugared — idempotent; the ports it fills are never read).
		if (!applySlotSugar('build')) process.exit(64);
		if (withZai) addZaiProvider();
		if (withOv) runOvPlugin();
		// ADR-0129 D3: the one-shot verb writes the desk row unconditionally —
		// this is what makes the skills' `dsi dsh --blueprints` advice true.
		addFaceDoor('build');
		// ADR-0150 D5: --blueprints writes them too — no flag is parsed on this verb.
		addBrowseDoor({ playwrightMcp: false, verb: 'blueprints' });
		addGlassDoor();
		runSkillsMirror();
		const report = ensureBlueprints({ templateRoot: path.resolve(dsiTemplatePath(), '..'), webVersion: process.env.DSH_WEB_VERSION ?? dshWebVersion() });
		if (report.ok) {
			console.log(`dsi dsh v${dsiVersion()}: blueprints ready on this machine — restart dsh web if it is already running`);
		} else {
			console.error(`dsi dsh v${dsiVersion()}: blueprints provisioning incomplete${report.error ? ` — ${report.error}` : ''}`);
		}
		if (withVoice && report.ok) {
			const voice = await ensureVoice({ settings: readSettingsDoc() });
			if (!voice.ok) process.exit(1);
		}
		process.exit(report.ok ? 0 : 70);
	} else {
		console.error(flag === undefined ? 'dsi dsh: missing flag (--token <token> | --sync | --sync-kills | --blueprints)' : `dsi dsh: unknown flag "${flag}"`);
		console.error(USAGE);
		process.exit(64);
	}
}

/** The Stamped Floor (ADR 2026-11-05, D1): every floor announces its own
 *  addresses into the env it gives its children — the UI base (the Floor
 *  Seam D1a seam, finally with a writer) and the brain URL (the preset's
 *  !!js expression reads GLASS_BRAIN_URL with a 8115 bare-boot fallback).
 *  The launcher is the only party that knows both ports at spawn time.
 *  D2 (ADR 2026-11-08): an operator pre-set GLASS_BRAIN_URL passes through
 *  byte-for-byte — no validation, no trim; the computed URL is only the
 *  default.
 *  GLASS_CHASSIS_URL (ADR-0054, 2026-11-08): the SECOND stamp — where the
 *  glass WINDOW is born. Same ladder: an operator-exported value passes
 *  through byte-for-byte; unset stamps nothing and the registry keeps its
 *  local launch exactly as today (D5). It points at the host companion
 *  (`node bin/dsi-chassis.mjs --bind <addr>`), not at raw Chrome. */
function stampedFloorEnv(uiPort) {
	const env = {
		DSI_UI: 'http://127.0.0.1:' + uiPort,
		GLASS_BRAIN_URL: process.env.GLASS_BRAIN_URL ?? 'http://127.0.0.1:' + (process.env.GLASS_PORT ?? 8115) + '/sse',
		// DSI_HOME (ADR-0136 D4): the floor's home, stamped beside the two — the slot sugar has
		// filled it by now; the one resolver is the fallback when it has not.
		// DSH_HOME (ADR-0141 D1): the floor's HARNESS home, the same way — the
		// Harness reads it natively, so this is the whole switch for the brain.
		DSI_HOME: process.env.DSI_HOME ?? dsiHome(),
		DSH_HOME: process.env.DSH_HOME ?? harnessHome()
	};
	// Unset means NOTHING is stamped (D5): byte-for-byte today's env shape.
	if (process.env.GLASS_CHASSIS_URL !== undefined) {
		env.GLASS_CHASSIS_URL = process.env.GLASS_CHASSIS_URL;
	}
	return env;
}

// The port probe (ADR-0135 D6) lives in ./lib/port-probe.mjs: probeHost, the
// connect probe and the one shared wait per host:port. The launcher asks the
// page there and owns no socket probe of its own.

/** The dsh host hard-fails on a busy 3080 with a long Cordis stack; catch
 *  it before the pair spawns. First sweep the TRUE orphans (by pid, under a
 *  dead parent), then wait for the socket to actually free. A holder that
 *  survives is refused: exit 64 naming its pid. STARTUP NEVER TAKES A PORT
 *  OVER (ADR-0082 amendment 2026-11-25) — the takeover is consented by the
 *  bounce chain and the --sync-kills verb only. Until that amendment this
 *  preflight reached the takeover through killOrphans and SIGTERMed
 *  whatever listened on 3080/5174/5175, a live foreign floor included. */
/**
 * The settings document the doors read (`DSI_CONFIG_PATH` → ~/.dsi/settings.yaml). An absent
 * or invalid file is the empty document: the hint then reports the defaults, and the door
 * prints its own YAML error (bot-door.mjs settingsWarning).
 * @returns {Record<string, unknown>}
 */
function readSettingsDoc() {
	const file = dsiConfigPath();
	if (!existsSync(file)) return {};
	const { doc, error } = settingsDoc(readFileSync(file, 'utf-8'));
	return error ? {} : doc;
}

/** ADR-0158 D7: `--tls` (keep the stored hostname) or `--tls=<host>` (set it once) on --sync.
 * @param {string[]} rest @returns {{ flag: boolean, hostname: string | null }} */
function parseTls(rest) {
	const typed = rest.find((a) => a.startsWith('--tls='));
	return { flag: rest.includes('--tls') || typed !== undefined, hostname: typed === undefined ? null : typed.slice('--tls='.length), url: null };
}

async function preflightPort(port, label, hint = undefined, host = '127.0.0.1') {
	if (!(await portInUse(host, port))) return;
	console.log(`dsi dsh: port ${port} (${label}) is busy — sweeping orphaned dsh/dsi processes`);
	await killOrphans({ probeHostFor: () => host });
	for (let waited = 0; waited < 5000; waited += 250) {
		if (!(await portInUse(host, port))) {
			console.log(`dsi dsh: port ${port} is free — continuing`);
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	const holder = listeningPids(port).join(', ') || 'unknown';
	const suffix = hint ? `; or ${hint}` : '';
	console.error(`dsi dsh: port ${port} (${label}) is still in use by a process the sweep does not own (pid ${holder}) — stop its owner yourself (a leftover from a crashed run clears with dsi dsh --sync-kills)${suffix}, then re-run`);
	process.exit(64);
}

/** Open the default browser at url once the pair has had a moment to boot.
 *  Best-effort only: a missing or failing opener never disturbs the pair —
 *  the URL is already on screen in the logs. Detached + unref: the opener
 *  is fire-and-forget and must not hold this process alive. */
function openBrowser(url, delayMs = 2000) {
	const decision = canAutoOpenBrowser(defaultBrowserLaunchContext());
	if (!decision.open) return;
	setTimeout(() => {
		try {
			spawn(decision.cmd, decision.args(url), { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
		} catch {
			// no opener on this host — the printed URL is the fallback
		}
	}, delayMs);
}

/** ADR-0111 D5: a bot door starts ONLY when the host lists the three
 *  blueprints. The check sits INSIDE the page-listening step (the door
 *  contract, ADR-0093 D7 / ADR-0107 D2: a door follows the page), because
 *  the list is the page's own route. Refused = one stderr line naming what
 *  is missing, and the floor's eventual exit code becomes 70; the page keeps
 *  serving. `local-chat` is reported and never gates. */
let doorRefused = false;
function startDoorGated(door, uiPort, start, gateOpts = {}) {
	// ADR-0135 D2: the page is asked on the address it was told to serve —
	// probeHost(HOST), passed by every caller; loopback is the npx/no-HOST
	// shape, which binds 127.0.0.1.
	const { dshBase, failFastOnAuth = false, prefix = 'dsi dsh', probeHost: probeAddress = '127.0.0.1' } = gateOpts;
	void waitPortListening(probeAddress, Number(uiPort), 60_000).then(async (up) => {
		const verdict = await waitForBlueprints(uiPort, { failFastOnAuth });
		if (!verdict.ok) {
			doorRefused = true;
			process.exitCode = 70;
			if (verdict.authRejected === true) {
				const hostLabel = dshBase ? ` (${dshBase})` : '';
				console.error(`${prefix}: ${door} not started — DSH host${hostLabel} rejected authentication (HTTP 401) — pass the host's launch token via DSI_AUTH_TOKEN=<token>, --token <token>, or --dsh-url`);
			} else if (verdict.unreachable !== null) {
				console.error(`${prefix}: ${door} not started — blueprint check unreachable: ${verdict.unreachable}`);
			} else {
				console.error(`${prefix}: ${door} not started — blueprint(s) missing from the host: ${verdict.missing.join(', ')}`);
				const hostLabel = dshBase ? ` (${dshBase})` : '';
				console.error(`${prefix}: host${hostLabel} needs the bot blueprints — on the machine running dsh web, run once: npx -y @deepseek-insight/dsi@latest dsh --blueprints (then restart dsh web)`);
			}
			return;
		}
		if (verdict.advisoryMissing.length > 0) {
			console.log(`${prefix}: preset(s) the host does not list (reported only, a door does not wait for them): ${verdict.advisoryMissing.join(', ')}`);
		}
		console.log(`${prefix}: blueprints verified on the host — ${verdict.presets.filter((id) => REQUIRED_BLUEPRINTS.includes(id)).join(', ')}; ${door} may start`);
		start(up);
	});
}

/** Run the PAIR in the foreground: scripts/dsh-web-synced.sh (dsh web plus
 *  the live token watcher) as the host, then the dsi build — or, with dev,
 *  the Vite dev server (`pnpm dev`'s surface) — as the UI. The pair shares
 *  one lifecycle — a signal or one child's exit tears down the other, so no
 *  orphan survives a Ctrl-C or a crash. */
async function runSyncedPair(extraArgs, dev = 'build', execArgv = [], opts = {}) {
	// dev accepts the D4 mode enum ('build' | 'pair' | 'in-process'); the
	// legacy boolean true is normalized so older call sites keep working.
	const mode = typeof dev === 'boolean' ? modeFromBoolean(dev) : dev;
	const script = path.join(packageRoot, 'scripts', 'dsh-web-synced.sh');
	const inProcess = mode === 'in-process';
	if (!inProcess && !existsSync(script)) {
		console.error(`dsi dsh: no sync script at ${script}`);
		process.exit(66);
	}
	// First-run config seed (ENOENT 2026-11-04): the token watcher reads
	// ~/.dsi/settings.yaml the moment the host announces its launch URL — on a
	// fresh machine that file does not exist yet (the server's first-start
	// template clone only runs later, inside the UI child). Seed it BEFORE any
	// child spawns so the first token announce lands, not "token capture failed".
	ensureDsiConfig();
	ensureDsiToken();
	// ADR-0141 D4 — the dev admission, per checkout, BEFORE any write or spawn: a
	// Vite floor (pair / in-process) is admitted only when no live `mode: dev`
	// holder exists in this checkout. A built floor never asks. DSI_ALLOW_SHARED_CHECKOUT
	// does NOT bypass this (it stays the same-slot repeat bypass, ADR-0082 D2).
	const slot = parseSlot(process.env.DSI_SLOT) ?? null;
	const admission = decideDevAdmission({ requested: mode === 'build' ? 'build' : 'dev', holder: findLiveDevHolder(packageRoot) });
	if (!admission.ok) {
		console.error(admission.line);
		process.exit(64);
	}
	// ADR-0111 D2: every start ensures the blueprints — the skills mirror ran
	// just before this call (bin/dsi.mjs, the dsh branch), the seal and the
	// installs land here, BEFORE the host child spawns (the host reads the
	// profile at boot). With or without a bot flag. Never throws.
	ensureBlueprints({ templateRoot: path.resolve(dsiTemplatePath(), '..'), webVersion: dshWebVersion() });
	// ADR-0082 D2 (The Loud Floor), as narrowed by ADR-0141 D4: ONE VITE DEV FLOOR
	// per checkout, one lock file PER SLOT at the checkout root (`.dsi-floor.lock`
	// for slot 1/bare, `.dsi-floor-<k>.lock` else), each recording its mode — so
	// each worktree lane (ADR-0072) and each built slot locks itself
	// independently. Refused = exit 64 naming the holder pid; stale locks break
	// with a receipt inside the helper; the env bypass warns and proceeds.
	// Release rides every exit path below with the SAME per-slot path.
	const floorLockPath = lockPathForSlot(packageRoot, slot);
	const lock = acquireFloorLock(floorLockPath, { mode: mode === 'build' ? 'build' : 'dev' });
	if (!lock.ok) process.exit(64);
	const releaseLock = () => releaseFloorLock(floorLockPath);
	process.on('exit', releaseLock);
	// ADR-0141 D5 — a built floor serves build/; refuse loud when it is missing
	// (admission → lock → preflight, the ADR-0141 §6 flow).
	if (mode === 'build' && !existsSync(path.join(packageRoot, 'build'))) {
		console.error('dsi: no build/ in this checkout — run `pnpm build` first (built floors serve build/; --dev is admitted only when no dev floor holds this checkout, ADR-0141 D5)');
		process.exit(64);
	}
	// UI port: the built server takes 5174 — the same port `dsi web` uses,
	// so plain `dsi dsh --sync` listens on ONE port. --dev's Vite dev server
	// takes 5175 instead (vite.config.ts pins 5174 strictPort, so pair mode
	// passes 5175 explicitly), giving the two-port dev shape. in-process is
	// also a vite floor: same 5175.
	const uiPort = process.env.DSI_PORT ?? (mode === 'build' ? '5174' : '5175');
	// ADR-0135 D2: the probe address for the page — derived ONCE from the same
	// HOST startDsiDevServer/startDsiServer hand the child (pnpm dsi sets
	// HOST=0.0.0.0; a wildcard is knocked on loopback). The host port is always
	// probed on 127.0.0.1 (D5): the launcher forwards --port, never a bind address.
	const uiProbeHost = probeHost(process.env.HOST);
	// The host half takes --port <n> when forwarded (a 3080 held by a
	// dsh web this CLI does not own — e.g. another live conversation
	// floor — is exactly the case the preflight must not kill). The
	// forwarded flag goes to `dsh web` untouched; DSI follows via
	// DSH_BASE_URL so the page dials the host wherever it landed.
	// IN-PROCESS: no host child will be spawned, so preflighting 3080 is
	// pointless — the plugin boots the host on 3080 AFTER vite is up, and
	// a stale 3080 from a foreign floor is that floor's business (the
	// embedded boot fails loud in the plugin, killing nothing).
	const firstRun = warnIfFirstRunDownload();
	// IN-PROCESS: the plugin reads its port from DSH_HOST_PORT (default 3180,
	// ADR-0089 D1 slot DSI-1)
	// — the UI half MUST dial the same port, so DSH_HOST_PORT participates in
	// the dshBase derivation exactly like a forwarded --port flag. (Smoke
	// bug 2026-10-11: DSH_HOST_PORT=3477 booted the host there while the
	// page dialed 3080 — the production floor — → "Failed to fetch".)
	const pluginPort = inProcess && process.env.DSH_HOST_PORT ? parseInt(process.env.DSH_HOST_PORT, 10) : undefined;
	// DSH_PORT (2026-11-08 rename): the env form of the forwarded --port flag —
	// the CLI flag wins when both are set (explicit intent beats ambient env).
	const envHostPort = /^\d+$/.test(process.env.DSH_PORT ?? '') ? Number(process.env.DSH_PORT) : undefined;
	const flaggedHostPort = hostPortFromArgs(extraArgs);
	const hostPort = flaggedHostPort ?? pluginPort ?? envHostPort ?? 3180;
	// No forwarded flag but DSH_PORT set: forward it to `dsh web` as the flag
	// it already understands — the host never learns the env name.
	// ADR-0089 D1 regression fix (2026-12-02): the default slot moved to 3180
	// but only an explicit flag/DSH_PORT was ever forwarded, so a plain
	// `dsi dsh --dev` spawned the host on the published package's own default
	// (3080) while the UI dialed 3180 — "fetch failed" with the host up, or
	// EADDRINUSE when 3080 was held. Forward the resolved slot unless the
	// operator already put a --port flag in extraArgs.
	const hostSpawnArgs = !inProcess && flaggedHostPort === null
		? [...extraArgs, '--port', String(hostPort)]
		: extraArgs;
	const dshBase = hostPort === 3180 ? undefined : `http://127.0.0.1:${hostPort}`;
	if (inProcess) {
		await preflightPort(uiPort, 'DSI page', undefined, uiProbeHost);
	} else {
		await preflightPort(hostPort, 'dsh host', undefined, '127.0.0.1');
		await preflightPort(uiPort, 'DSI page', undefined, uiProbeHost);
	}
	if (opts.tls?.flag === true) {
		// ADR-0158 D7 (amended 2027-01-02): a Caddy from a previous run is reparented to launchd, so the
		// orphan sweep never reaches it — stop DSI's OWN leftover (matched by its binary path), then preflight;
		// a foreign holder of 443 is still only named, never killed.
		await stopLeftoverCaddy({
			holders: () => listeningPids(TLS_PORT),
			commandOf: (pid) => { try { return spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)]).stdout.toString().trim(); } catch { return undefined; } },
			terminate: (pid, signal) => { try { process.kill(pid, signal); } catch { /* already gone */ } },
			portFree: () => portInUse('127.0.0.1', TLS_PORT).then((busy) => !busy),
			log: (line) => console.log(line)
		});
		await preflightPort(TLS_PORT, 'caddy', 'a caddy this launcher does not own is holding 443');
	}
	// ADR-0121 D2: self-identify DSI version and target addresses on startup.
	console.log(`dsi dsh v${dsiVersion()}: serving http://localhost:${uiPort} → DSH host http://127.0.0.1:${hostPort} (mode: ${mode}), harness home ${process.env.DSH_HOME}`);
	// IN-PROCESS: no sync script, no host child — the vite plugin owns the
	// host lifecycle (vite close hook stops it; one Ctrl-C, no orphan).
	const host = inProcess ? null : spawn('/bin/sh', [script, ...hostSpawnArgs], {
		stdio: 'inherit',
		// DSH_VERSION/DSH_WEB_VERSION survive: an ambient override must not be
		// clobbered by the package.json pin (bug found while wiring DSH_VERSION
		// 2026-11-11 — the old line re-pinned the env unconditionally).
		env: { ...process.env, DSH_WEB_VERSION: process.env.DSH_WEB_VERSION ?? dshWebVersion(), ...stampedFloorEnv(uiPort) }
	});
	const ui = mode === 'build' ? startDsiServer(uiPort, dshBase, opts) : startDsiDevServer(uiPort, dshBase, mode, execArgv, opts);
	// ADR-0158 D7: Caddy is a child like the others — role tls, torn down with the pair (floor-teardown).
	// Its XDG homes sit under ~/.dsi/caddy so its certificates never touch the operator's own Caddy.
	const tls = opts.tls?.flag === true
		? spawn(caddyBin(), ['run', '--config', caddyfilePath()], {
			stdio: 'inherit',
			env: { ...process.env, ...stampedFloorEnv(uiPort), XDG_DATA_HOME: caddyDir(), XDG_CONFIG_HOME: caddyDir(), DYNU_API_KEY: process.env.DYNU_API_KEY }
		})
		: null;
	if (tls !== null && opts.tls?.url) {
		// once the page answers: the URL and where the password lives — never the password itself
		void waitPortListening(uiProbeHost, Number(uiPort), 30000).then((up) => {
			if (up) console.log(`desk at ${opts.tls.url} — user dsi, the password is in ~/.dsi/settings.yaml (tls.password)`);
		});
	}
	// The browser follows the UI: the built page (5174) — or, in --dev mode,
	// the dev server (5175). Gated on the HOST actually listening (bug
	// 2026-10-17): the fixed 2s timer lost every race the host booted slower
	// than — a first-run pin still downloading worst of all. Budget: 30s for a
	// cached pin, 5 minutes while a new pin downloads. On exhaustion it still
	// opens (best-effort, the old behavior) and says so.
	void waitPortListening('127.0.0.1', hostPort, firstRun ? 300000 : 30000).then((up) => {
		if (!up) console.log(`dsi dsh: host port ${hostPort} not listening after the wait — opening the page anyway; refresh once the host prints its URL`);
		openBrowser(`http://localhost:${uiPort}/`, 0);
	});
	// ADR-0093 D7 (--tg): the bot dials the page, so it starts only after the
	// page answers — the stamp names this floor (5174 build / 5175 dev → slot 1).
	if (opts.telegram === true) {
		startDoorGated('telegram', uiPort, (up) => startTelegramBot({ uiPort, pageUp: up, only: opts.telegramOnly }), { probeHost: uiProbeHost });
	}
	// ADR-0107 D2/D3: the WhatsApp face follows the page the same way — after
	// the Telegram door, so a pairing QR is the last thing printed.
	if (opts.whatsapp === true) {
		startDoorGated('whatsapp', uiPort, (up) => startWhatsAppBots({ uiPort, pageUp: up, only: opts.whatsappOnly }), { probeHost: uiProbeHost });
	}
	// ADR-0082 D1 (The Loud Floor): every child exit SPEAKS — role, pid,
	// exit code or signal — before the sibling dies; our own signal forward
	// speaks too. The lock releases via the process 'exit' handler above.
	wireFloorTeardown({
		host,
		ui,
		tls,
		exitProcess: (code) => process.exit(doorRefused ? 70 : code),
		// ADR-0082 D3 (live gate 2026-12-23 FAIL-2): the host by OWNERSHIP — the
		// spawned script's whole descendant chain (sh → npx → npm exec → sh → node
		// on a first run), signalled by pid, then the host PORT verified free before
		// this process exits; a survivor or a foreign holder is one loud line.
		// IN-PROCESS: no host child — nothing to walk.
		chain: host ? {
			hostPort,
			listProcs: () => {
				try {
					return parseProcs(spawnSync('ps', ['-eo', 'pid=,ppid=,command='], { stdio: 'pipe', encoding: 'utf8', timeout: 5000 }).stdout || '');
				} catch {
					return [];
				}
			},
			terminate: (pid, signal) => { try { process.kill(pid, signal); } catch { /* already gone — the port wait decides */ } },
			listListeners: listeningPids,
			portFree: (port) => portInUse('127.0.0.1', port).then((busy) => !busy)
		} : undefined
	});
}

/** Kill orphaned dsh/dsi leftovers — ADR-0082 D3: only TRUE orphans (the
 *  parent pid is dead), SIGTERM by pid with a per-pid receipt; never a
 *  name-based pkill that could reach a foreign LIVE floor.
 *  `takeover` is the consent to free the floor ports afterwards
 *  (freeFloorPorts — the Port Takeover ADR's path: SIGTERM the listeners,
 *  wait, exit 64 naming a holder that survives). OFF by default (amendment
 *  2026-11-25): a port holder is addressed by what it owns, not by what it
 *  is named, so the parent check above says nothing about it. Only the
 *  --sync-kills verb asks for the takeover; the bounce chain calls
 *  freeFloorPorts itself.
 *  probeHostFor (ADR-0135 D2/D4): where the takeover's free-wait knocks for
 *  a floor port — the page on probeHost(HOST), the host port on loopback.
 *  @param {{ takeover?: boolean, probeHostFor?: (port: number) => string }} [opts] */
async function killOrphans({ takeover = false, probeHostFor = () => '127.0.0.1' } = {}) {
	// Test-floor isolation (Port Ledger 34xx/51xx): a scratch floor's bounce
	// must never pkill the production floor's shapes.
	if (process.env.DSI_SKIP_ORPHAN_SWEEP === '1') {
		console.log('dsi dsh: orphan sweep skipped (DSI_SKIP_ORPHAN_SWEEP=1)');
		return;
	}
	const result = sweepOrphans({
		patterns: ORPHAN_PATTERNS,
		listProcs: () => {
			try {
				return spawnSync('ps', ['-eo', 'pid=,ppid=,command='], { stdio: 'pipe', encoding: 'utf8', timeout: 5000 }).stdout || '';
			} catch {
				return ''; // no ps: nothing matched, nothing killed — preflightPort reports any busy port honestly
			}
		},
		terminate: (pid) => { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
	});
	console.log(result.swept.length
		? 'dsi dsh: orphan sweep done — ' + result.swept.length + ' orphan(s) swept by pid'
		: 'dsi dsh: orphan sweep done — nothing to sweep');
	if (!takeover) return;
	// Port holders, by consent only (a survivor still exits 64, named).
	await freeFloorPorts(floorPortSet(), probeHostFor);
}

/** ADR-0135 D2/D4: where the takeover's "is it free?" knocks for a floor
 *  port — the page on the address HOST serves it, the dsh host port always
 *  on loopback (the launcher forwards --port, never a bind address, D5).
 *  @param {number} port @param {number} hostPort @param {string} uiProbeHost */
function floorProbeHost(port, hostPort, uiProbeHost) {
	return Number(port) === Number(hostPort) ? '127.0.0.1' : uiProbeHost;
}

/** The DSI ports the bounce owns. DSI_FLOOR_PORTS overrides for isolated
 *  test floors (Port Ledger: 34xx host, 5180+ UI) so a scratch bounce never
 *  touches the production ports. */
function floorPortSet() {
	const raw = process.env.DSI_FLOOR_PORTS;
	// ADR-0141 D1: a slotted bounce owns the SLOT's ports (3k80, 5k74, 5k75),
	// never floor 1's — read after the sugar filled DSH_PORT/DSI_PORT. An
	// explicit DSI_FLOOR_PORTS still wins (the isolated test floors).
	const slot = parseSlot(process.env.DSI_SLOT);
	if (!raw && slot !== null && !Number.isNaN(slot)) {
		const p = slotPorts(slot);
		return [Number(process.env.DSH_PORT ?? p.host), Number(process.env.DSI_PORT ?? p.uiBuild), Number(p.uiDev)];
	}
	if (!raw) return [3180, 5174, 5175];
	const ports = raw.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
	return ports.length ? ports : [3180, 5174, 5175];
}

/** The pids LISTENING on 127.0.0.1:port, via lsof — [] when lsof is missing
 *  or the port is free. One lookup for both callers: the startup refusal
 *  names the holder, the consented takeover addresses it.
 *  @param {number} port
 *  @returns {number[]} */
function listeningPids(port) {
	try {
		const probe = spawnSync('/bin/sh', ['-c', 'lsof -ti tcp:' + port + ' -sTCP:LISTEN 2>/dev/null || true'], { stdio: 'pipe', encoding: 'utf8' });
		return (probe.stdout || '').split('\n').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
	} catch {
		// no lsof (or no sh): nothing to signal; the caller reports the port honestly.
		return [];
	}
}

/** SIGTERM whatever LISTENS on these ports, then WAIT until they actually
 *  free (The Port Takeover ADR 2026-10-12, D2/D3/D5): the fire-and-forget
 *  kill of RCA 2026-09-27 raced the successor's bind — the dying in-process
 *  host still held 3080 two seconds later and the new floor died on
 *  EADDRINUSE (incident: tmp/bounce.log 2026-10-12T03:49:06Z). Every kill
 *  and every freed port gets a receipt line; a port still held at the
 *  budget exits 64 naming the port and the holder. Only the bounce uses
 *  this — the click is the consent (ADR D1); a manual --sync preflight
 *  still REFUSES a busy port it does not own. */
async function freeFloorPorts(ports, probeHostFor = () => '127.0.0.1') {
	const result = await takeoverFloorPorts(ports, {
		listListeners: listeningPids,
		terminate: (pid) => {
			try { process.kill(pid, 'SIGTERM'); } catch { /* already gone — the wait decides */ }
		},
		portFree: (port) => portInUse(probeHostFor(port), port).then((busy) => !busy),
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		now: () => Date.now(),
		log: (line) => console.log(line)
	});
	if (!result.ok) {
		console.error('dsi dsh: port ' + result.port + ' is still in use by a process the takeover does not own (pid ' + result.pid + ') — free it yourself, then re-run');
		process.exit(64);
	}
}

/** Add the ZAI provider and default model as patch entries in the active
 *  profile's cordis.patch.yml (bin/lib/zai-patch.mjs, ADR D7-D10). Existing
 *  entries always win — an already-configured profile is untouched. Exits 65
 *  when the patch file exists but is not a parseable patch array. */
function addZaiProvider() {
	const target = zaiPatchPath();
	let result;
	try {
		result = addZaiPatch(target);
	} catch (error) {
		console.error(`dsi zai: ${error?.message ?? error}`);
		process.exit(65);
	}
	if (result.added.length === 0) {
		console.log(`dsi zai: ${target} already has the ZAI provider — nothing to do`);
		return;
	}
	for (const entry of result.added) console.log(`dsi zai: added ${entry}`);
	console.log(`dsi zai: ${target} updated — set ZAI_API_KEY in the harness env, then restart dsh web`);
}

/** Plant the shipped skills into the operator's skill mirror
/** Write the desk's door rows into the active profile's cordis.patch.yml
 *  (bin/lib/face-door-patch.mjs, ADR-0129 D1/D2; ADR-0137 D1 — one row per
 *  floor with a home here, floor 1's row unchanged). An existing row always
 *  wins. Exits 65 when the patch file exists but is not a parseable patch
 *  array — the same fail-loud contract as --zai.
 *  @param {'build' | 'dev'} mode which UI port a k ≥ 2 row points at */
function addFaceDoor(mode) {
	const target = zaiPatchPath();
	let result;
	try {
		result = addFaceDoorRows(target, slotsPresent(), mode);
	} catch (error) {
		console.error(`dsi face-door: ${error?.message ?? error}`);
		process.exit(65);
	}
	if (result.added.length === 0) {
		console.log(`dsi face-door: ${target} already has mcp-server-dsi — nothing to do`);
		return;
	}
	console.log(`dsi face-door: added ${result.added.join(', ')} to ${target} — restart dsh web if it is already running`);
}

/** Write the `browse` CLI's MCP row (browser-browse) into the active profile's
 *  cordis.patch.yml when the CLI is on PATH (ADR-0150 D1–D3, D5, D6). A
 *  `--playwright-mcp` floor (Gate 1) or an absent CLI writes nothing and says
 *  why on one line. Exits 65 when the patch file is not a parseable patch
 *  array — the same fail-loud contract as addFaceDoor.
 *  @param {{ playwrightMcp: boolean, verb?: 'sync' | 'blueprints' }} options */
function addBrowseDoor({ playwrightMcp, verb = 'sync' }) {
	const command = resolveBrowseCommand(spawnSync);
	const plan = planBrowseDoor({ verb, onPath: command !== null, playwrightMcp });
	if (!plan.write) {
		if (plan.reason === 'cli-absent') {
			console.log('dsi browse: CLI not on PATH — run: npm install -g @opencode/browse, then re-run');
		} else {
			console.log('dsi browse: skipped — --playwright-mcp floor (Gate 1)');
		}
		return;
	}
	const target = zaiPatchPath();
	let result;
	try {
		result = addBrowseRow(target, command);
	} catch (error) {
		console.error(`dsi browse: ${error?.message ?? error}`);
		process.exit(65);
	}
	if (result.added.length === 0) {
		console.log('dsi browse: already has browser-browse — nothing to do');
		return;
	}
	console.log(`dsi browse: added browser-browse to ${target} — restart dsh web if it is already running`);
}

/** Write the glass client row (preset-app-dev-glass-browser-mcp) into the
 *  active profile's cordis.patch.yml (ADR-0150 D4–D6). An existing row wins.
 *  Exits 65 when the patch file is not a parseable patch array. */
function addGlassDoor() {
	const target = zaiPatchPath();
	let result;
	try {
		result = addGlassRow(target);
	} catch (error) {
		console.error(`dsi glass: ${error?.message ?? error}`);
		process.exit(65);
	}
	if (result.added.length === 0) {
		console.log('dsi glass: already has the glass row — nothing to do');
		return;
	}
	console.log(`dsi glass: added preset-app-dev-glass-browser-mcp to ${target} — restart dsh web if it is already running`);
}

/** Plant the shipped skills into the operator's skill mirror
 *  (~/.agents/skills) — ADR "The Skill Mirror" 2026-09-15, D1–D5:
 *  per-skill copy-only-if-absent, every repo skill, failures warn and
 *  never block the launch. Silent when nothing was copied or warned. */
function runSkillsMirror() {
	// ADR-0111 fact 8: BOTH shipped folders — `skills/` carries five of the
	// eight sealed skills and never reached a clean machine's shelf before.
	const mirrorDir = path.join(homedir(), '.agents', 'skills');
	const report = { copied: [], skipped: [], warned: [] };
	for (const folder of ['.agents', 'skills']) {
		const part = mirrorSkills(path.join(packageRoot, ...folder.split('/')), mirrorDir);
		report.copied.push(...part.copied);
		report.skipped.push(...part.skipped);
		report.warned.push(...part.warned);
	}
	for (const name of report.warned) {
		console.error(`dsi: skills mirror — could not copy ${name} (skipping)`);
	}
	if (report.copied.length > 0 || report.warned.length > 0) {
		console.log(`dsi: skills mirror — ${report.copied.length} copied, ${report.skipped.length} skipped, ${report.warned.length} warned`);
	}
}

// ── dsi web ────────────────────────────────────────────────────────────────

/** Spawn the built server (adapter-node output): the one child `dsi web`
 *  serves in the foreground, and the UI half of the `dsi dsh --sync` pair
 *  (runSyncedPair passes its uiPort explicitly). Port truth: `dsh web` —
 *  the pair's host half — binds 3080 (packages/boot/cmdline default), so
 *  the UI's `PORT ?? 5174` never fights it. */
/** Spawn the Vite dev server — --dev mode's UI half, the same surface as
 *  `pnpm dev` (vite.config.ts pins port 5174 strictPort, so pair mode passes
 *  --port 5175 explicitly; a taken port fails loud, never a silent fallback).
 *  Dev mode runs SOURCES from the checkout, so it is only valid where the
 *  sources and devDependencies exist — a published tarball (bin + build)
 *  refuses loudly instead of half-booting. The --port CLI flag overrides the
 *  config's server.port while strictPort keeps the fail-loud contract. */
function startDsiDevServer(defaultPort = '5175', dshBase = undefined, mode = 'pair', execArgv = [], opts = {}) {
	const viteBin = path.join(packageRoot, 'node_modules', 'vite', 'bin', 'vite.js');
	if (!existsSync(viteBin)) {
		console.error(`dsi dsh --dev: no vite at ${viteBin} — --dev needs a full DSI checkout (pnpm install); use the built server instead`);
		process.exit(66);
	}
	// --host matches the built server's 127.0.0.1 bind: vite's default
	// 'localhost' can resolve ::1-only and strand a 127.0.0.1 client.
	return spawn(process.execPath, [...execArgv, viteBin, 'dev', '--host', process.env.HOST ?? '127.0.0.1', '--port', process.env.DSI_PORT ?? defaultPort], {
		// D7: inspector flags lead the child argv — node consumes options before
		// the script path, so `node --inspect vite.js dev` debugs THIS process
		// (vite + the embedded DSH host share one heap). The spawn execArgv
		// OPTION was tried first and empirically never activated the inspector
		// (silent no-op, probed 2026-10-11); leading args are the reliable form.
		// NODE_OPTIONS is banned — it leaks to every child and collides on port.
		stdio: 'inherit',
		cwd: packageRoot,
		env: {
			...process.env,
			// Same first-start bootstrap seam as the built server.
			DSI_TEMPLATE_PATH: dsiTemplatePath(),
			// Dev-floor marker (RCA 2026-09-27): the plugin-rack bounce reads
			// this from the API server's env to re-serve --dev instead of the
			// stale build. Nothing else may set it.
			DSI_DEV: '1',
			// D4/D6: the mode rides as env, never past the CLI to the host.
			...devModeEnv(mode, { playwrightMcp: opts.playwrightMcp === true }),
			...stampedFloorEnv(process.env.DSI_PORT ?? defaultPort),
			// The Faithful Bounce (ADR 2026-10-13, D1): the inspector flags are
			// part of the launch record — stamped so every restorer (the bounce
			// boot via ps -E, the delayed re-serve via inherited env) can put
			// them back exactly as launched.
			...(execArgv.length ? { DSI_INSPECT_ARGS: execArgv.join(' ') } : {}),
			...(dshBase !== undefined ? { DSH_BASE_URL: dshBase } : {}),
			...(typeof opts.authToken === 'string' && opts.authToken.length > 0 ? { DSI_AUTH_TOKEN: opts.authToken } : {}),
			...(opts.hostOwnership === 'attached' ? { DSI_HOST_OWNERSHIP: 'attached' } : {}),
			// ADR-0158 D7: vite's dev server refuses any Host outside server.allowedHosts (vite.config.ts) —
			// behind the TLS door the Host IS the public hostname, so the launcher stamps it through
			// vite's own allowed-hosts env seam (read at startup while server.allowedHosts is an array).
			...(opts.tls?.flag === true && typeof opts.tls.hostname === 'string' && opts.tls.hostname.length > 0 ? { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: opts.tls.hostname } : {})
		}
	});
}

function startDsiServer(defaultPort = '5174', dshBase = undefined, opts = {}) {
	const serverEntry = path.join(packageRoot, 'build', 'index.js');
	if (!existsSync(serverEntry)) {
		console.error(`dsi: no build found at ${serverEntry} — run \`pnpm run build\` first`);
		process.exit(66);
	}
	return spawn(process.execPath, [serverEntry], {
		stdio: 'inherit',
		env: {
			...process.env,
			PORT: process.env.DSI_PORT ?? defaultPort,
			HOST: process.env.HOST ?? '127.0.0.1',
			// First-start bootstrap seam: the server clones template/dsi-preset to ~/.dsi
			// when the operator home is absent (src/lib/server/settings-document.ts).
			DSI_TEMPLATE_PATH: dsiTemplatePath(),
			// A6 D7c: the brain marker rides EVERY floor, build included — the
			// vite child got it via startDsiDevServer's devModeEnv spread; the
			// built server was silently dropping it (caught by the live gate).
			...devModeEnv('build', { playwrightMcp: opts.playwrightMcp === true }),
			...stampedFloorEnv(process.env.DSI_PORT ?? defaultPort),
			...(dshBase !== undefined ? { DSH_BASE_URL: dshBase } : {}),
			...(typeof opts.authToken === 'string' && opts.authToken.length > 0 ? { DSI_AUTH_TOKEN: opts.authToken } : {}),
			...(opts.hostOwnership === 'attached' ? { DSI_HOST_OWNERSHIP: 'attached' } : {})
		}
	});
}

// The web command ends the script — and MUST fall off here, not dsh's:
// before this guard existed, `dsi dsh --sync` fell through to the web
// launcher below and spawned a SECOND build server on the same 5174 the
// pair had already taken. One printed "Listening on", the other crashed
// EADDRINUSE, the crash child's exit handler killed this launcher, and the
// fresh pair was orphaned in the background (RCA 2026-09-14).
if (command === 'web') {
	// ADR-0119 The Split Floor: `dsi web` attaches the DSI Face to an existing
	// DSH host over HTTP — never touches ~/.dsh, passes any auth token in
	// memory only, and stamps DSI_HOST_OWNERSHIP=attached on the UI child.
	void (async () => {
		const rest = process.argv.slice(3);
		// ADR-0156 D1: --voice is a dsi-side flag — installed before the page boots, never forwarded.
		const withVoice = rest.includes('--voice');
		const restNoVoice = withVoice ? rest.filter((a) => a !== '--voice') : rest;
		if (rest.includes('--zai') || rest.includes('--ov')) {
			console.error('dsi web: --zai/--ov mutate ~/.dsh on the Brain machine — run `npx -y @deepseek-insight/dsi@latest dsh --blueprints --zai [--ov]` on the machine running dsh web instead');
			process.exit(64);
		}
		const targetArgs = parseWebTargetArgs(restNoVoice);
		if (targetArgs.error) {
			console.error(`dsi web: ${targetArgs.error}`);
			process.exit(64);
		}
		const tg = parseTg(rest);
		const wa = parseWa(rest); // ADR-0107: the second face of the same door
		const withDev = targetArgs.rest.includes('--dev');
		const unknown = targetArgs.rest.filter((arg) =>
			arg !== '--dev' && arg !== '--tg' && !arg.startsWith('--tg=')
				&& arg !== '--wa' && !arg.startsWith('--wa=')
		);
		if (unknown.length > 0) {
			console.error(`dsi web: unknown flag "${unknown[0]}"`);
			console.error(USAGE);
			process.exit(64);
		}
		// Wave 5 (ADR-0141 D1, verb-scoped): `web` ATTACHES to a Harness whose home this
		// desk cannot know — so the slot fills ports + DSI_HOME only; DSH_HOME stays
		// whatever the env carries (typed or inherited = the host's home, default ~/.dsh
		// via harnessHome()). Only --sync spawns the Harness and lets the digit decide.
		if (!applySlotSugar(withDev ? 'pair' : 'build', { harnessHomeFromSlot: false })) process.exit(64);
		// ADR-0141 D4/D5 — the same admission, lock and preflight as the pair (one
		// Vite dev floor per checkout, both verbs). Attach semantics below are untouched.
		const slot = parseSlot(process.env.DSI_SLOT) ?? null;
		const admission = decideDevAdmission({ requested: withDev ? 'dev' : 'build', holder: findLiveDevHolder(packageRoot) });
		if (!admission.ok) {
			console.error(admission.line);
			process.exit(64);
		}
		const floorLockPath = lockPathForSlot(packageRoot, slot);
		const lock = acquireFloorLock(floorLockPath, { mode: withDev ? 'dev' : 'build' });
		if (!lock.ok) process.exit(64);
		process.on('exit', () => releaseFloorLock(floorLockPath));
		const target = resolveHostTarget({ args: targetArgs, env: process.env });
		if (!target.ok) {
			console.error(`dsi web: ${target.error}`);
			process.exit(64);
		}
		const uiPort = process.env.DSI_PORT ?? (withDev ? '5175' : '5174');
		const host = process.env.HOST ?? '127.0.0.1';
		const uiProbeHost = probeHost(process.env.HOST); // ADR-0135 D2: ask the page where it serves
		await preflightPort(uiPort, 'DSI page', 'use DSI_SLOT=2 or DSI_PORT=<n> to run beside another floor', uiProbeHost);
		if (tg.flag) ensureTelegramBot();
		if (wa.flag) ensureWhatsAppBot();
		// ADR-0156 D1/D3: the same order as --sync — install first, then at most one hint, before the page boots.
		if (withVoice) {
			const report = await ensureVoice({ settings: readSettingsDoc() });
			if (!report.ok) process.exit(1);
		}
		if (tg.flag || wa.flag) {
			const hint = voiceHint(readSettingsDoc());
			if (hint) console.log(hint);
		}
		ensureDsiConfig();
		ensureDsiToken();
		runSkillsMirror();
		console.log(`dsi web v${dsiVersion()}: serving http://${host}:${uiPort} → DSH host ${target.baseUrl} (auth: ${target.authSource})`);
		console.log(`dsi web: attached — harness home ${process.env.DSH_HOME ?? harnessHome()} (the host's, read by this desk's disk-side; the slot never fills it for web, ADR-0141 D1)`);
		const serverOpts = { authToken: target.authToken, hostOwnership: 'attached' };
		// ADR-0141 D5 — a built floor serves build/; refuse loud when it is missing
		// (after the target and port refusals, right before the server starts).
		if (!withDev && !existsSync(path.join(packageRoot, 'build'))) {
			console.error('dsi: no build/ in this checkout — run `pnpm build` first (built floors serve build/; --dev is admitted only when no dev floor holds this checkout, ADR-0141 D5)');
			process.exit(64);
		}
		const child = withDev ? startDsiDevServer(uiPort, target.baseUrl, 'pair', [], serverOpts) : startDsiServer(uiPort, target.baseUrl, serverOpts);
		// ADR-0093 D7 (--tg) / ADR-0119 D5: gated door follows the page, failing fast on HTTP 401.
		if (tg.flag) startDoorGated('telegram', uiPort, (up) => startTelegramBot({ uiPort, pageUp: up, only: tg.only }), { dshBase: target.baseUrl, failFastOnAuth: true, prefix: 'dsi web', probeHost: uiProbeHost });
		// ADR-0107 D2/D3 / ADR-0119 D5: WhatsApp face follows the page the same way.
		if (wa.flag) startDoorGated('whatsapp', uiPort, (up) => startWhatsAppBots({ uiPort, pageUp: up, only: wa.only }), { dshBase: target.baseUrl, failFastOnAuth: true, prefix: 'dsi web', probeHost: uiProbeHost });
		// Same browser-follows-the-UI contract as the pair (runSyncedPair): open
		// the default browser at localhost when bound to loopback (ADR-0121 D3).
		openBrowser(browserOpenUrl(host, uiPort));

		for (const signal of ['SIGINT', 'SIGTERM']) {
			process.on(signal, () => {
				child.kill(signal);
			});
		}
		child.on('exit', (code, signal) => {
			process.exit(signal ? 1 : doorRefused ? 70 : (code ?? 1)); // ADR-0111 D5: a refused door makes the floor's exit code 70
		});
	})();
}
