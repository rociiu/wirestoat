import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Compatibility entry point; the corrected regressions also run in npm test.
export default defineConfig({
  resolve: { alias: { '@shared': resolve(process.cwd(), 'src/shared') } },
  test: { include: ['docs/audit/regressions.test.ts'], environment: 'node' }
})
