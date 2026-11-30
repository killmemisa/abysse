import { execFileSync } from 'node:child_process'
import { constants, accessSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error(
    'Build Abysse on Apple Silicon with native ARM64 Node.js (without Rosetta).',
  )
}
const osVersion = execFileSync('/usr/bin/sw_vers', ['-productVersion'], {
  encoding: 'utf8',
}).trim()
if (Number(osVersion.split('.')[0]) < 26) {
  throw new Error('The Abysse macOS build requires macOS 26 or later.')
}
const target = 'aarch64-apple-darwin'
const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: '26.0' }
const run = (command, args) =>
  execFileSync(command, args, { cwd: root, env, stdio: 'inherit' })

run('pnpm', ['run', 'prebuild', target])
run('pnpm', [
  'exec',
  'tauri',
  'build',
  '--target',
  target,
  '--bundles',
  'app,dmg',
  '--',
  '--locked',
])

const app = path.join(
  root,
  'target',
  target,
  'release',
  'bundle',
  'macos',
  'Abysse.app',
)
const plist = path.join(app, 'Contents', 'Info.plist')
const readPlist = (key) =>
  execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], {
    encoding: 'utf8',
  }).trim()
if (
  readPlist('CFBundleIdentifier') !== 'local.abysse.desktop' ||
  readPlist('LSMinimumSystemVersion') !== '26.0'
) {
  throw new Error(
    'The packaged application has an unexpected identity or minimum macOS version.',
  )
}
const config = JSON.parse(
  readFileSync(path.join(root, 'src-tauri/tauri.macos.conf.json'), 'utf8'),
)
const binaries = [
  readPlist('CFBundleExecutable'),
  ...config.bundle.externalBin.map((bin) => path.basename(bin)),
]
for (const name of binaries) {
  const file = path.join(app, 'Contents', 'MacOS', name)
  accessSync(file, constants.X_OK)
  const architectures = execFileSync('/usr/bin/lipo', ['-archs', file], {
    encoding: 'utf8',
  }).trim()
  if (architectures !== 'arm64')
    throw new Error(`${name} must contain ARM64 only; got ${architectures}`)
  run('/usr/bin/codesign', ['--verify', '--strict', file])
}
for (const resource of config.bundle.resources) {
  accessSync(path.join(app, 'Contents', 'Resources', resource), constants.R_OK)
}
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
console.info(`Verified Apple Silicon app: ${app}`)
console.info(
  `DMG: ${path.join(root, 'target', target, 'release', 'bundle', 'dmg')}`,
)
