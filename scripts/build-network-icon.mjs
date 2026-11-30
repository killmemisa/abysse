import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (process.platform !== 'win32' || process.arch !== 'x64')
  throw new Error('Network icon module requires Windows x64')
// The release build runs nothing it builds; a development build also runs the unit tests.
const runTests = !process.argv.includes('--no-tests')
const vswhere = path.join(
  process.env['ProgramFiles(x86)'],
  'Microsoft Visual Studio/Installer/vswhere.exe',
)
const installation = execFileSync(
  vswhere,
  [
    '-latest',
    '-products',
    '*',
    '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property',
    'installationPath',
  ],
  { encoding: 'utf8' },
).trim()
if (!installation) throw new Error('Visual Studio C++ tools are required')
const output = path.join(root, 'target/network-icon')
const resources = path.join(
  root,
  'src-tauri',
  process.env.ABYSSE_CHANNEL === 'alpha' ? 'resources-alpha' : 'resources',
)
fs.mkdirSync(output, { recursive: true })
fs.mkdirSync(resources, { recursive: true })
const source = path.join(root, 'native/network-icon')
const quoted = (value) => `"${value.replaceAll('"', '')}"`
// C++/WinRT would record each call site's source file in the binary; the module needs no such paths.
const compiler =
  '/nologo /std:c++20 /EHsc /permissive- /W4 /MT /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /DWINVER=0x0A00 /DWINRT_NO_SOURCE_LOCATION /utf-8 /O2 /guard:cf'
const commands = [
  `call ${quoted(path.join(installation, 'VC/Auxiliary/Build/vcvars64.bat'))} >nul`,
  `cl ${compiler} /LD ${quoted(path.join(source, 'tap.cpp'))} /Fe:abysse-network-icon.dll /link /DEF:${quoted(path.join(source, 'exports.def'))} /DYNAMICBASE /NXCOMPAT runtimeobject.lib windowsapp.lib user32.lib ole32.lib`,
  'if errorlevel 1 exit /b %errorlevel%',
  `cl ${compiler} ${quoted(path.join(source, 'host.cpp'))} /Fe:abysse-network-icon-host.exe /link /DYNAMICBASE /NXCOMPAT iphlpapi.lib wlanapi.lib advapi32.lib user32.lib ole32.lib`,
  'if errorlevel 1 exit /b %errorlevel%',
  ...(runTests
    ? [
        `cl ${compiler} ${quoted(path.join(source, 'tests.cpp'))} /Fe:network-icon-tests.exe /link advapi32.lib`,
        'if errorlevel 1 exit /b %errorlevel%',
        // cmd may be told not to look in the current folder (NoDefaultCurrentDirectoryInExePath).
        '.\\network-icon-tests.exe',
      ]
    : []),
  'exit /b %errorlevel%',
]
const script = path.join(output, 'compile.cmd')
fs.writeFileSync(script, commands.join('\r\n'))
execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', script], {
  cwd: output,
  stdio: 'inherit',
})
const dll = fs.readFileSync(path.join(output, 'abysse-network-icon.dll'))
// Explorer keeps a loaded module until it exits, so the application caches every build under the
// name the manifest gives it. The installed copy keeps one name: an update replaces it instead of
// leaving the previous build behind, since the installer only removes the files it ships.
const moduleName = `abysse-network-icon-${createHash('sha256').update(dll).digest('hex').slice(0, 16)}.dll`
for (const name of fs.readdirSync(resources)) {
  if (/^abysse-network-icon(?:-[a-f0-9]{16})?\.dll$/.test(name))
    fs.unlinkSync(path.join(resources, name))
}
fs.writeFileSync(path.join(resources, 'abysse-network-icon.dll'), dll)
fs.writeFileSync(path.join(resources, 'network-icon.module'), `${moduleName}\n`)
fs.copyFileSync(
  path.join(output, 'abysse-network-icon-host.exe'),
  path.join(resources, 'abysse-network-icon-host.exe'),
)
