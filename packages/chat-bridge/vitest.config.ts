import { defineConfig } from 'vitest/config';

// ADR-0098 D1: Node-only workspace package — its own vitest, node environment, run
// from the package directory. Both bots import its src/*.ts directly.
export default defineConfig({
	test: {
		name: 'chat-bridge',
		environment: 'node',
		include: ['tests/**/*.{test,spec}.ts']
	}
});
