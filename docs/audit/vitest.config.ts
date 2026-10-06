import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Deliberately separate from the healthy baseline suite: these assertions describe
// required behavior and currently fail. Run from the repository root.
export default defineConfig({
  resolve: { alias: { '@shared': resolve(process.cwd(), 'src/shared') } },
  test: { include: ['docs/audit/regressions.test.ts'], environment: 'node' }
})
