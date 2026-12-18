import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Mismo runtime de JSX que la app (vite + plugin react): los componentes no importan React.
  esbuild: { jsx: 'automatic' },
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
