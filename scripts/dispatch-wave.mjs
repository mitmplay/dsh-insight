#!/usr/bin/env node
// dispatch-wave — builds the executor dispatch envelope; never written by hand.
//
// ADR-0142 D3: the report-back address cannot be omitted — the planner session id
// is a REQUIRED argument and the report-back sentence is rendered by this script.
// ADR-0143 D4: after it prints, the planner emits the five-item envelope checklist
// (DISPATCH_ENVELOPE_FIELDS), each item marked only against this output.
// ADR-0143 D5: a short or open checklist.md render refuses the dispatch — a
// summarized render hides the skip. Counts are pinned in scripts/lib.
//
// This script never calls schedule_create: the planner does, with this text verbatim.
// Exit 1 on any missing field; the message names the field. No override flag.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CHECKLIST_DEFINITION, DISPATCH_ENVELOPE_FIELDS } from './lib/agents-md-contract.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const TZ = 'Asia/Singapore';

const fail = (message) => {
  console.error(`dispatch-wave: ${message}`);
  process.exit(1);
};

const { values } = parseArgs({
  options: {
    spec: { type: 'string' },
    planner: { type: 'string' },
    lane: { type: 'string' },
    port: { type: 'string' },
    skill: { type: 'string', default: 'dsi-task' },
    out: { type: 'string' },
  },
});

// ---- validation: each failure names the missing field -----------------------
if (!values.spec) fail('missing --spec <folder> (the spec folder, relative to the repo root)');
const specDir = resolve(ROOT, values.spec);
if (!existsSync(specDir) || !statSync(specDir).isDirectory()) fail(`--spec ${values.spec}: folder does not exist`);
for (const file of ['Tasks.md', 'Tasks.json', 'checklist.md']) {
  if (!existsSync(resolve(specDir, file))) fail(`--spec ${values.spec}: ${file} is missing from the spec folder`);
}

if (!values.planner) fail('missing --planner <session-id> — the report-back target; the envelope cannot name it');
if (!/^session-[0-9a-f-]{8,}$/.test(values.planner)) fail(`--planner ${values.planner}: not a session id (expected session-<hex>)`);

let lane;
if (values.lane) {
  lane = resolve(ROOT, values.lane);
  if (!existsSync(lane)) fail(`--lane ${values.lane}: path does not exist`);
}
let port;
if (values.port) {
  port = Number(values.port);
  if (!Number.isInteger(port) || port < 5200 || port > 5299) fail(`--port ${values.port}: outside the 52xx lane band (5200–5299)`);
}

// ---- checklist gate (ADR-0143 D5) -------------------------------------------
const checklist = readFileSync(resolve(specDir, 'checklist.md'), 'utf8').split(/\r?\n/);
const count = (re) => checklist.filter((line) => re.test(line)).length;
const numbered = count(/^\[✅\]\s+\d+\.\d+/);
const commitments = count(/^\[✅\]\s+I will/);
const open = count(/^(\[ \]|\[🔄\]|\[❌\])/);
if (!checklist.find((l) => l.trim())?.startsWith(CHECKLIST_DEFINITION.header)) {
  fail(`checklist.md is not a feature-spec render (first line does not start with '${CHECKLIST_DEFINITION.header}')`);
}
if (numbered !== CHECKLIST_DEFINITION.numbered || commitments !== CHECKLIST_DEFINITION.commitments || open > 0) {
  fail(
    `checklist.md is a short or open render (numbered=${numbered}/${CHECKLIST_DEFINITION.numbered}, commitments=${commitments}/${CHECKLIST_DEFINITION.commitments}, open=${open}) — re-render in detail (ADR-0143 D5)`
  );
}

// ---- fields -----------------------------------------------------------------
// DTSTART = now + 60 s on the Singapore clock, via Intl — never a shell `date`,
// never a hand-picked round time (AGENTS.md, no-round-clock).
function dtstart(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(now + 60_000));
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get('year')}${get('month')}${get('day')}T${get('hour')}${get('minute')}${get('second')}`;
}

const specName = basename(specDir);
const branch = lane ? currentBranch(lane) ?? basename(lane) : null;
const skill = values.skill;
const planner = values.planner;
const workRule = lane
  ? `Work only inside ${lane}; every test/build command is prefixed: env -u DSI_HOME -u DSH_HOME (AGENTS.md, Inherited homes). Never run pnpm test in the main checkout.`
  : `Work only inside ${ROOT}; every test/build command is prefixed: env -u DSI_HOME -u DSH_HOME (AGENTS.md, Inherited homes). Never run pnpm test in a checkout that serves a live floor.`;
const commitRule = branch ? `commit on branch ${branch}` : 'commit on the current branch';
const liveVerify = port
  ? ` If a wave touches a live surface, the Live-Verify Gate probes http://127.0.0.1:${port} (declare H1/F1/P1/S1/R1 before the first probe).`
  : '';
const lanePart = lane ? `, lane ${lane}` : '';
const portPart = port ? `, dev port ${port}` : '';

const envelope = `Load the ${skill} skill → execute the spec folder ${specDir} (repo ${ROOT}${lanePart}${portPart}).

Rules you are bound by, in this order:
1. HARD GATE: no product-code write before the ${skill} SKILL.md is loaded in THIS session (AGENTS.md).
2. Visible Checklist Pattern, itemized: declare each wave's checklist in chat before the first edit and persist every render to ${specDir}/waves/wave-N.checklist.md — one item per line, marker in column 1. A summary is a deviation (ADR-0143 D5).
3. ${workRule}
4. Follow Tasks.md in ${specDir} wave by wave; each wave: declare → execute with -T twins → wave gate → ${commitRule}. Before each commit run: node scripts/agents-md-guard.mjs (Wave ≥2) — do NOT wire the hook from the lane (karpathy H1). Deviations go to the wave note, never fixed silently.
5. When finished: send your report to session ${planner} via session_send_message — the planner's session id, as a literal. The report carries: waves completed, gate output verbatim, git log --oneline of the branch, deviations with file:line, and the Live-Verify H1/F1/P1/S1/R1 verdict.${liveVerify} Send BEFORE the final chat answer, then end with the final itemized checklist and one line: report → ${planner}.

schedule_create arguments: target new_once, title "Execute ${specName} (${skill})",
  rrule: "DTSTART;TZID=${TZ}:${dtstart()}\\nRRULE:FREQ=DAILY;COUNT=1"   (DTSTART = now + 60 s, computed by this script)
`;

process.stdout.write(envelope);
if (values.out) writeFileSync(resolve(ROOT, values.out), envelope);

// The planner's five-item envelope checklist (ADR-0143 D4) — on stderr so the
// prompt text stays clean. Mark each only against the output above.
process.stderr.write(
  'Envelope checklist — mark each item only against the script output above:\n' +
    DISPATCH_ENVELOPE_FIELDS.map((f) => `[ ] ${f}`).join('\n') +
    '\n',
);

function currentBranch(dir) {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  } catch { return null; }
}
