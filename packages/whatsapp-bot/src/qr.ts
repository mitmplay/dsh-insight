/**
 * qr — the pairing QR's render and its version gate (ADR-0098 D2). `printQRInTerminal` stays
 * false (BC-7): this module is the ONLY place the QR reaches a terminal, and the raw string
 * also goes to the bot log so the operator can re-render a QR the terminal has scrolled away.
 * Baileys re-emits `qr` while it waits; the version counter drops stale re-emits (login.ts:73-86).
 * Pure over injected effects — no socket, no timers.
 */
import qrcode from 'qrcode-terminal';

export const LOG_PREFIX = '[whatsapp-bot]';

export type QrRenderer = (qr: string) => string;

export interface QrOut {
	/** The bot log (`console.error` in production — the floor captures stderr). */
	log: (line: string) => void;
	/** The spawning terminal. */
	stdout: { write(chunk: string): unknown };
	/** Seam for tests; defaults to the terminal block. */
	render?: QrRenderer;
}

/** The QR as a small terminal block (half-height characters) — a string, so the caller decides where it goes. */
export const renderQr: QrRenderer = (qr) => {
	let block = '';
	// qrcode-terminal hands the block to the callback synchronously; without one it console.log()s itself.
	qrcode.generate(qr, { small: true }, (s) => {
		block = s;
	});
	return block;
};

export interface OnQrOptions extends QrOut {
	/** The first version number accepted; defaults to accepting version 1 upward. */
	lastVersion?: number;
}

/**
 * Returns `(qr, version) => boolean`: `true` when written, `false` when the version is stale.
 * A fresh version writes the block to stdout and ONE log line naming the version and the raw string.
 */
export function onQr(options: OnQrOptions): (qr: string, version: number) => boolean {
	const render = options.render ?? renderQr;
	let last = options.lastVersion ?? 0;
	return (qr, version) => {
		if (!Number.isInteger(version) || version <= last) return false;
		last = version;
		options.stdout.write(`${render(qr)}\n`);
		options.log(`${LOG_PREFIX} QR version ${version} — open WhatsApp → Settings → Linked devices → Link with phone; raw: ${qr}`);
		return true;
	};
}
