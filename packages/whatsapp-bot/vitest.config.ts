import { defineConfig } from 'vitest/config';

// ADR-0098 D1: Node-only package — its own vitest, node environment, run from the package directory.
export default defineConfig({
	test: {
		name: 'whatsapp-bot',
		environment: 'node',
		include: ['tests/**/*.{test,spec}.ts']
	}
});
