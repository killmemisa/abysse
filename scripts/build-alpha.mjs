import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Abysse Alpha currently requires Windows x64')
}
if (!process.env.npm_execpath) {
  throw new Error('Run this script with pnpm build:alpha')
}
const env = {
  ...process.env,
  ABYSSE_CHANNEL: 'alpha',
  VITE_ABYSSE_ALPHA: 'true',
  CARGO_TARGET_DIR: path.join(root, 'target', 'alpha'),
}
const run = (args) => execFileSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
const target = 'x86_64-pc-windows-msvc'
run(['scripts/prebuild.mjs', target])
run(['scripts/build-network-icon.mjs'])
run([
  process.env.npm_execpath, 'exec', 'tauri', 'build',
  '--config', 'src-tauri/tauri.alpha.conf.json', '--target', target,
  '--', '--locked',
])
