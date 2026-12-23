import { join } from 'node:path';
import { homedir } from 'node:os';
export const p = join(homedir(), '.dsh', 'sessions');
