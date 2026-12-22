// ADR-0140 D3 planted stray (b): a base-dir default that bypasses dsiHome(env). The guard must flag this file.
export function authDirForSlot(k: number, home: string = homedir()): string {
	return join(home, '.dsi', 'whatsapp-auth-' + k);
}
