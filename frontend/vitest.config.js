import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.{js,jsx}'],
    // These tests change process.env.TZ, which has no effect inside worker threads.
    poolMatchGlobs: [['**/core/import/**', 'forks']],
    coverage: {
      provider: 'v8',
      include: ['src/modules/Surtido/utils/**', 'src/modules/Surtido/hooks/**'],
    },
  },
})
