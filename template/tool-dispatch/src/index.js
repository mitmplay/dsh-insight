/**
 * @local/dsh-tool-dispatch — the `dispatch` tool (ADR-0101 D1, D3–D6).
 *
 * A bot's agent hands ONE task to a declared peer's group session, through the
 * harness's own cross-session road (the one the shipped session_send_message
 * uses), and returns at once. It adds exactly what a raw session_send_message
 * cannot be trusted to get right: (i) declared peers only, never self;
 * (ii) the peer's GROUP session, from the peer's chat map; (iii) a busy guard —
 * delivery is a steer, so a running peer is never cut into; (iv) the
 * correlation protocol written into the relay text (D6).
 *
 * It holds no token, never calls Telegram, never waits for the peer's turn.
 * Mounted by ONE preset row (telegram-ops); never profile-wide (D9).
 *
 * The harness packages (defineTool, createUserMessage, brandString) are loaded
 * from the RUNNING installation through ./host.js — a workspace bundle cannot
 * import them by bare name (see that file). `apply` is async for that one load.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadHost } from './host.js';
import { findPeer, resolveGroupChatId, resolvePeerSession } from './peers.js';
import { buildRelay, mintRef, relayHeader } from './protocol.js';

/** Cordis plugin name. */
export const name = 'tool-dispatch';
/** The same services the shipped session_send_message injects (fact F6). */
export const inject = ['tools', 'sessionController', 'workspaceRegistry'];

/** Read one chat map as the bridge wrote it (missing file → empty; never throws on a path). */
export function readChatMap(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** `dsiHome` is an absolute path (the preset row builds one with !!js from os.homedir()). */
export function chatMapPathFor(dsiHome, bot) {
  return join(dsiHome, `telegram-chats.${bot}.json`);
}

/** Every refusal is a returned value that names what to do — never a thrown error for an expected case. */
function refuse(reason, hint) {
  return { ok: false, peer: null, ref: null, note: reason + (hint ? ` — ${hint}` : '') };
}

/**
 * Register the dispatch tool for one bot.
 * @param ctx - context providing the tool registry and the Session controller.
 * @param config - the preset row: { me, myUsername, dsiHome, peers: [{ name, username }], hostAnchor? }.
 * @param seams - test seams: { host } = the already-loaded host packages.
 */
export async function apply(ctx, config, seams = {}) {
  const host = seams.host ?? (await loadHost(config.hostAnchor));
  const { defineTool, ToolArgsError, ToolContextUnavailableError, brandString, createUserMessage } = host;
  const me = config.me;
  const myUsername = config.myUsername ?? '';
  const peers = (config.peers ?? []).map((p) => ({ name: p.name, username: p.username ?? p.name }));
  const dsiHome = config.dsiHome;

  ctx.tools.register(defineTool({
    name: 'dispatch',
    description:
      'Hand a task to a declared peer bot and return at once. ' +
      `The task is delivered to the peer's session in your Telegram group; the peer works on it and will report the result back to you as a message starting with "ref <id>". ${peers.length > 0 ? `Peers: ${peers.map((p) => p.name).join(', ')}. ` : ''}` +
      'Refused (nothing delivered) for an undeclared peer, for yourself, when the peer is busy, or when the peer has no session in the group yet.',
    parameters: {
      to: {
        type: 'string',
        required: true,
        description: 'The peer bot to hand the task to — a declared name (for example a bot name like "relaywizard-bot").'
      },
      task: {
        type: 'string',
        required: true,
        description: 'The complete, self-contained task for the peer. Write it so the peer can act on it without asking you anything back.'
      }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          peer: { type: 'string' },
          ref: { type: 'string' },
          note: { type: 'string', description: 'What to do next, or why nothing was delivered.' }
        }
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    presentCall: (args) => ({
      card: 'generic',
      kind: 'other',
      title: 'Dispatch',
      rawInput: args.to,
      content: [{ type: 'text', text: args.task }]
    }),
    async execute(args, exec) {
      const caller = exec.agent;
      if (caller === undefined) throw new ToolContextUnavailableError('dispatch requires a calling agent');
      if (args.task.trim().length === 0) throw new ToolArgsError(['task must contain non-whitespace text']);

      // (i) declared peers only, never self.
      const to = args.to.trim();
      if (to.toLowerCase().replace(/^@/, '') === me.toLowerCase() || to.toLowerCase().replace(/^@/, '') === myUsername.toLowerCase().replace(/^@/, '')) {
        return refuse('not yourself', `you are ${me}; declared peers: ${peers.map((p) => p.name).join(', ') || 'none'}`);
      }
      const peer = findPeer(peers, to);
      if (peer === undefined) {
        return refuse(`undeclared peer "${to}"`, `declared peers: ${peers.map((p) => p.name).join(', ') || 'none'}`);
      }

      // (ii) the one group I live in, and the peer's session there.
      const group = resolveGroupChatId(readChatMap(chatMapPathFor(dsiHome, me)));
      if (!group.ok) return refuse(group.reason, 'a dispatch needs exactly one group on my chat map');
      const peerSessionId = resolvePeerSession(readChatMap(chatMapPathFor(dsiHome, peer.name)), group.chatId);
      if (peerSessionId === null) {
        return refuse(`${peer.name} has no session in this group yet`, `send it one message in the group first (for example @${peer.username} /new), then dispatch again`);
      }

      // (iii) busy guard (D5): delivery is a STEER — never cut into a running peer.
      const id = brandString(peerSessionId); // SessionId brand (dsh-session) — a string at runtime
      if (ctx.workspaceRegistry.archivedSessionIds.includes(id)) {
        return refuse('peer unavailable', `${peer.name}'s group session is archived`);
      }
      const found = await ctx.sessionController.resolveAgent(id);
      if ('error' in found) {
        const hint = found.error.code === 'session/agent-busy' ? 'the peer session is owned by a subagent' : 'the peer session could not be resolved';
        return refuse('peer unavailable', `${hint} (${found.error.code})`);
      }
      if (found.agent.status === 'running') {
        return refuse('peer busy', `${peer.name} is mid-turn — nothing was delivered; try again when it is idle`);
      }

      // (iv) the relay with the correlation protocol (D6): mint the ref, build once, steer.
      const ref = mintRef(createUserMessage, caller.id);
      const message = buildRelay(createUserMessage, {
        me,
        myUsername,
        groupTitle: '',
        requesterSessionId: caller.id,
        task: args.task,
        ref
      });
      found.agent.steer(message);
      return {
        ok: true,
        peer: peer.name,
        ref,
        note: `handed to ${peer.name} — end your turn now with one line for the human; the answer will arrive as a new message starting with "ref ${ref}"`
      };
    }
  }));
}
