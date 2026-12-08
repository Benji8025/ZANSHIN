import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC conserva la metadata de decoradores que necesita la inyección de NestJS.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: { include: ['test/**/*.test.ts'], testTimeout: 30000, hookTimeout: 60000, fileParallelism: false },
});
