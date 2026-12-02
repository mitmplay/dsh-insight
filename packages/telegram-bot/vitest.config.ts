import { defineConfig } from 'vitest/config';

// ADR-0090 D7: Node-only package — its own vitest, node environment, run
// from the package directory. Nothing under src/ imports this package.
export default defineConfig({
	test: {
		name: 'telegram-bot',
		environment: 'node',
		include: ['tests/**/*.{test,spec}.ts']
	}
});
