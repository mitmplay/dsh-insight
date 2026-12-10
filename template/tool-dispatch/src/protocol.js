/**
 * protocol — the text a dispatch delivers (ADR-0101 D6). The correlation
 * travels IN the relay: who asked, the task, and the exact instruction for
 * the report-back. The ref is minted by the harness (createUserMessage's id
 * mint, handed in by the caller), so the answer can be tied to the ask
 * without touching the prompt route.
 */

/** The first line of the relay — who is asking, from where. */
export function relayHeader({ me, myUsername, groupTitle }) {
  const at = myUsername ? ` (@${myUsername})` : '';
  const where = groupTitle ? ` in the Telegram group "${groupTitle}"` : '';
  return `From ${me}${at}${where} — a task handed over through dispatch:`;
}

/**
 * The delivered text. `task` is inserted verbatim between the header and the
 * report-back instruction so the peer's agent reads one message, top to bottom.
 */
export function renderRelayText({ me, myUsername, groupTitle, requesterSessionId, task, ref }) {
  return [
    relayHeader({ me, myUsername, groupTitle }),
    '',
    String(task).trim(),
    '',
    `When the task is done, send the result to session ${requesterSessionId} with session_send_message, starting the message with: ref ${ref}`
  ].join('\n');
}

/**
 * Mint the ref: a harness-grade message id (createUserMessage's id mint).
 * createUserMessage forbids a caller-supplied id, so the ref cannot be the
 * delivered message's OWN id while also being written into its text — it is
 * a sibling harness id, minted once, carried in the text in both directions.
 */
export function mintRef(createUserMessage, senderSessionId) {
  return createUserMessage({
    content: [{ type: 'text', text: '' }],
    source: { kind: 'agent-message', form: 'relay', senderSessionId }
  }).id;
}

/**
 * Build the message the harness will steer into the peer — the SAME shape the
 * shipped session_send_message builds (source.kind agent-message, form relay,
 * senderSessionId = the asking session), so the peer's ledger records WHO asked.
 * The text carries `ref` — the id both agents quote.
 */
export function buildRelay(createUserMessage, input) {
  return createUserMessage({
    content: [{ type: 'text', text: renderRelayText(input) }],
    source: { kind: 'agent-message', form: 'relay', senderSessionId: input.requesterSessionId }
  });
}
