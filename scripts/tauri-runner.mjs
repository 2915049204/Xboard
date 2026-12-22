import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'

const LOCAL_API_BASE = 'http://localhost:5174'
const REMOTE_API_BASE = 'http://127.0.0.1:8080'

const rawArgs = process.argv.slice(2)
const [cmd, ...rest] = rawArgs

const env = { ...process.env }
let tauriArgs = rawArgs

if (cmd === 'dev') {
  env.VITE_XB_REGISTER_MODE = 'confirm'
  env.XB_API_BASE = env.XB_API_BASE || LOCAL_API_BASE
  tauriArgs = ['dev', ...rest]
  console.log(`[Xboard] 启动开发环境（本地服务）: ${env.XB_API_BASE}`)
} else if (cmd === 'pro' || cmd === 'prod') {
  env.VITE_XB_REGISTER_MODE = 'email'
  env.XB_API_BASE = env.XB_API_BASE || REMOTE_API_BASE
  tauriArgs = ['dev', ...rest]
  console.log(`[Xboard] 启动线上联调环境（远程服务）: ${env.XB_API_BASE}`)
}

const require = createRequire(import.meta.url)
const cliPkg = require.resolve('@tauri-apps/cli/package.json')
const tauriEntry = path.join(path.dirname(cliPkg), 'tauri.js')

const child = spawn(process.execPath, [tauriEntry, ...tauriArgs], {
  stdio: 'inherit',
  env,
})

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})
