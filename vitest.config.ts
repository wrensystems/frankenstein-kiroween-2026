import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Tests never reach the network: organs get a recorded transport.
    env: { FRANKENSTEIN_OFFLINE: '0' },
  },
});
