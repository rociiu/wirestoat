import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'

const require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'wirestoat-integration-'))
try {
  const output = join(directory, 'main.cjs')
  await build({ entryPoints: ['scripts/integration/main.ts'], outfile: output, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], alias: { '@shared': resolve('src/shared') } })
  const env = { ...process.env, WIRESTOAT_TEST_DIRECTORY: directory, WIRESTOAT_TEST_ROOT: resolve('.') }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require('electron'), [output], { env, stdio: 'inherit' })
  const timer = setTimeout(() => child.kill('SIGTERM'), 60_000)
  try {
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code) => resolve(code ?? 1)) })
    process.exitCode = code
  } finally { clearTimeout(timer) }
} finally { await rm(directory, { recursive: true, force: true }) }
