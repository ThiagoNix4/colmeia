// Roda os testes node da fase 0; pula com motivo se os módulos electron/* legados não existem (portados para o daemon Go).
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
const dir = new URL('.', import.meta.url).pathname
const legacy = new URL('../../electron/apiServer.ts', import.meta.url).pathname
if (!fs.existsSync(legacy)) {
  console.log('SKIP node tests: electron/apiServer.ts não existe (lógica portada p/ daemon/internal; coberta por go test)')
  process.exit(0)
}
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).map((f) => dir + f)
const r = spawnSync(process.execPath, ['--import', dir + 'register.mjs', '--test', ...files], { stdio: 'inherit' })
process.exit(r.status ?? 1)
