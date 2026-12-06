import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'

export async function queryLimits() {
  const bundled =
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
  const child = spawn(
    existsSync(bundled) ? bundled : 'codex',
    ['app-server', '--stdio'],
    { stdio: ['pipe', 'pipe', 'ignore'] }
  )
  const lines = createInterface({ input: child.stdout })
  const send = (value) => child.stdin.write(JSON.stringify(value) + '\n')
  try {
    const result = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => child.kill(), 12000)
      child.once('error', reject)
      child.once('close', () => {
        clearTimeout(timeout)
        reject(new Error('额度查询进程已退出'))
      })
      child.stdin.on('error', reject)
      lines.on('line', (line) => {
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          return
        }
        if (msg.error) {
          reject(new Error('额度暂不可用'))
          return
        }
        if (msg.id === 1) {
          send({ method: 'initialized' })
          send({ method: 'account/rateLimits/read', id: 2, params: {} })
        } else if (msg.id === 2)
          resolve(
            msg.result?.rateLimitsByLimitId?.codex || msg.result?.rateLimits
          )
      })
      send({
        method: 'initialize',
        id: 1,
        params: { clientInfo: { name: 'dafeiyu', version: '1.0' } }
      })
    })
    const convert = (w) =>
      w && {
        used_percent: w.usedPercent,
        window_minutes: w.windowDurationMins,
        resets_at: w.resetsAt
      }
    return {
      primary: convert(result?.primary),
      secondary: convert(result?.secondary)
    }
  } finally {
    lines.close()
    child.stdin.end()
    child.kill()
  }
}
