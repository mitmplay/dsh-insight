/**
 * peers — the pure resolution rules of a dispatch (ADR-0101 D4 + the peer
 * session lookup). No I/O, no host imports: the plugin reads the two chat
 * maps and hands the parsed objects in. Every refusal is a value that names
 * what was found, so the agent can act on it without a second question.
 */

/** A bot's chat map as the bridge writes it: chat id (string) → { sessionId, cwd }. */
export function groupChatIds(myMap) {
  return Object.keys(myMap ?? {})
    .map(Number)
    .filter((id) => Number.isInteger(id) && id < 0);
}

/**
 * The ONE group the requester lives in (D4: single-group rule in V1).
 * Resolves with the chat id, or refuses naming what the map holds.
 */
export function resolveGroupChatId(myMap) {
  const groups = groupChatIds(myMap);
  if (groups.length === 0) return { ok: false, reason: 'no group' };
  if (groups.length > 1) return { ok: false, reason: `several groups (${groups.join(', ')})` };
  return { ok: true, chatId: groups[0] };
}

/** The peer's session for one chat, or null when the peer has none there yet. */
export function resolvePeerSession(peerMap, chatId) {
  const rec = (peerMap ?? {})[String(chatId)];
  return typeof rec?.sessionId === 'string' && rec.sessionId.length > 0 ? rec.sessionId : null;
}

/** The declared peer whose name or (case-insensitive) username matches `to`; undefined when none. */
export function findPeer(peers, to) {
  // `@Relaywizard_bot` and `relaywizard_bot` are the same peer — a leading @ is spelling, not identity.
  const wanted = String(to ?? '').trim().replace(/^@/, '').toLowerCase();
  return peers.find((p) => p.name.toLowerCase() === wanted || p.username.toLowerCase() === wanted);
}
