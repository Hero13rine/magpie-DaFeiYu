import { readdir, stat, open, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

import { DshReader } from './dsh-activity.mjs'
import { googleAccount, queryGoogleWindows } from './google-limits.mjs'
import { queryLimits } from './codex-limits.mjs'

const run = promisify(execFile)
const codexRoot = join(
  process.env.CODEX_HOME || join(homedir(), '.codex'),
  'sessions'
)
const signalDir = join(homedir(), '.local', 'state', 'dafeiyu')
const recent = 12 * 3600000
const labels = {
  thinking: '思考中',
  working: '工作中',
  waiting: '等你确认',
  success: '已完成',
  error: '执行出错',
  canceled: '已中止'
}
const priority = [
  'waiting',
  'error',
  'success',
  'canceled',
  'working',
  'thinking'
]
const terminal = new Set(['success', 'error', 'canceled'])
let quotaSnapshot

export function onRecord(s, record) {
  const p = record.payload || {}
  const at = Date.parse(record.timestamp)
  const update = (state) => Object.assign(s, { state, at })
  if (record.type === 'event_msg') {
    if (p.type === 'task_started') {
      s.progress = null
      s.turn = p.turn_id
      s.pending = new Set()
      s.asyncQuestions = new Set()
      update('thinking')
    } else if (
      p.type === 'task_complete' &&
      (!s.turn || !p.turn_id || s.turn === p.turn_id)
    ) {
      update(s.state === 'error' ? 'error' : 'success')
    } else if (
      [
        'exec_command_begin',
        'exec_command_end',
        'patch_apply_begin',
        'patch_apply_end'
      ].includes(p.type) &&
      s.turn &&
      !terminal.has(s.state)
    ) {
      update(s.pending.size ? 'waiting' : 'working')
    } else if (p.type === 'turn_aborted') update('canceled')
    else if (p.type === 'error' && !p.will_retry) update('error')
    else if (
      p.type === 'token_count' &&
      p.rate_limits &&
      (!p.rate_limits.limit_id || p.rate_limits.limit_id === 'codex')
    ) {
      if (p.rate_limits.primary && (!quotaSnapshot || at >= quotaSnapshot.at))
        quotaSnapshot = { at, limits: p.rate_limits }
    }
  } else if (
    record.type === 'response_item' &&
    s.turn &&
    !terminal.has(s.state)
  ) {
    if (p.type === 'message' && p.role === 'assistant' && p.phase === 'commentary') {
      const text = (p.content || []).filter(part => part.type === 'output_text' && typeof part.text === 'string')
        .map(part => part.text).join(' ').replace(/\s+/g,' ').trim()
      if (text) s.progress = {text:text.slice(0, 240), at}
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      if (/^(?:functions\.)?request_user_input(?:_async)?$/.test(p.name)) {
        s.pending.add(p.call_id)
        if (p.name.endsWith('_async')) s.asyncQuestions.add(p.call_id)
      }
      update(s.pending.size ? 'waiting' : 'working')
    } else if (
      ['function_call_output', 'custom_tool_call_output'].includes(p.type)
    ) {
      // An asynchronous UI acknowledgment arrives before the person answers.
      if (s.asyncQuestions.has(p.call_id) && /"accepted"\s*:\s*true/.test(p.output)) return
      s.pending.delete(p.call_id)
      update(s.pending.size ? 'waiting' : 'working')
    } else if (p.type === 'message' && p.role === 'user' && s.asyncQuestions.size) {
      for (const part of p.content || []) {
        if (!part.text?.startsWith('<send_user_message_question_reply>')) continue
        for (const id of s.asyncQuestions) {
          if (part.text.includes(id)) { s.pending.delete(id); s.asyncQuestions.delete(id) }
        }
        update(s.pending.size ? 'waiting' : 'working')
      }
    }
  }
}

async function* files(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name)
    if (item.isDirectory()) yield* files(path)
    else if (item.name.startsWith('rollout-') && item.name.endsWith('.jsonl'))
      yield path
  }
}

async function advance(path, s, size) {
  if (size <= s.offset) return
  const handle = await open(path)
  try {
    const stream = handle.createReadStream({
      start: s.offset,
      end: size - 1,
      autoClose: false
    })
    // Advance only through complete lines. A writer can be midway through the next event.
    let tail = s.tail
    stream.setEncoding('utf8')
    for await (const chunk of stream) {
      const lines = (tail + chunk).split('\n')
      tail = lines.pop()
      for (const line of lines) {
        if (
          !line.slice(0,480).includes('"role":"assistant"') &&
          !(s.asyncQuestions?.size && line.slice(0,480).includes('<send_user_message_question_reply>')) &&
          !/"type"\s*:\s*"(task_started|task_complete|turn_aborted|exec_command_begin|exec_command_end|patch_apply_begin|patch_apply_end|error|token_count|function_call|custom_tool_call|function_call_output|custom_tool_call_output)"/.test(
            line.slice(0, 480)
          )
        )
          continue
        try {
          onRecord(s, JSON.parse(line))
        } catch {}
      }
    }
    s.tail = tail
    s.offset = size
  } finally {
    await handle.close()
  }
}

async function hookStates() {
  const result = []
  for (const file of await readdir(signalDir).catch(() => [])) {
    if (!file.endsWith('.json')) continue
    try {
      const e = JSON.parse(await readFile(join(signalDir, file), 'utf8'))
      if (Date.now() - e.at < recent && labels[e.state]) result.push(e)
    } catch {}
  }
  return result
}

export function summarize(rows, now = Date.now()) {
  const visible = rows
    .filter(
      (r) => r.state && now - r.at < (terminal.has(r.state) ? 9000 : recent)
    )
    .sort(
      (a, b) =>
        priority.indexOf(a.state) - priority.indexOf(b.state) || b.at - a.at
    )
  const first = visible[0]
  const summaries = [
    ...new Set(visible.map((r) => r.source + ' ' + labels[r.state]))
  ]
  return {
    local: true,
    state: first?.state || 'idle',
    progress: visible.filter(r => r.source === 'Codex' && !terminal.has(r.state) && r.progress && now-r.progress.at < 16000)
      .sort((a,b) => b.progress.at-a.progress.at)[0]?.progress?.text || '',
    eventId: first ? first.source + ':' + first.id + ':' + first.at : '',
    latestTerminal: Object.fromEntries([...new Set(visible.map(r => r.source))].flatMap(source => {
      const last = visible.filter(r => r.source === source && terminal.has(r.state)).sort((a,b) => b.at - a.at)[0];
      return last ? [[source, {state:last.state, at:last.at}]] : [];
    })),
    activeSources: [...new Set(visible.filter(r => !terminal.has(r.state)).map(r => r.source))].map(source => {
      const row = visible.find(r => r.source === source && !terminal.has(r.state));
      const threadId = source === 'Codex' && row.state === 'waiting' &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id) ? row.id : undefined;
      return {source, state: row.state, threadId, at:row.at, label: source + ' ' + labels[row.state]};
    }),
    label: summaries.join(' · ') || '空闲',
    available: true,
    observedAt: now,
    activeCount: visible.filter((r) => !terminal.has(r.state)).length,
    activeAccountIds: []
  }
}

export class ActivityReader {
  sessions = new Map()
  ag = new Map()
  dsh = new DshReader(join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'sessions'))
  async read() {
    const rows = new Map()
    try {
      for await (const path of files(codexRoot)) {
        const info = await stat(path).catch(() => null)
        if (!info || Date.now() - info.mtimeMs > recent) {
          this.sessions.delete(path)
          continue
        }
        let s = this.sessions.get(path)
        if (!s || s.offset > info.size || s.ino !== info.ino) {
          s = {
            source: 'Codex',
            id: path.match(/([0-9a-f-]{36})\.jsonl$/i)?.[1] || path,
            offset: 0,
            tail: '',
            ino: info.ino,
            pending: new Set()
          }
          this.sessions.set(path, s)
        }
        await advance(path, s, info.size)
        rows.set('Codex:' + s.id, s)
      }
    } catch {}
    for (const row of await this.dsh.read()) rows.set('DSH:' + row.id, row)
    const signals = await hookStates()
    // The database supplies native busy status even for a session started before hooks were installed.
    const db = join(
      homedir(),
      '.gemini',
      'antigravity',
      'conversation_summaries.db'
    )
    try {
      const signature =
        (await stat(db)).mtimeMs +
        ':' +
        ((await stat(db + '-wal').catch(() => null))?.mtimeMs || 0)
      if (signature !== this.signature) {
        const { stdout } = await run(
          '/usr/bin/python3',
          [fileURLToPath(new URL('./ag-summary.py', import.meta.url)), db],
          { timeout: 2500 }
        )
        const entries = JSON.parse(stdout)
        const next = new Map()
        for (const [id, busy, killed, at] of entries) {
          const prev = this.ag.get(id)
          const state = killed
            ? 'canceled'
            : busy
              ? 'working'
              : prev?.state === 'working'
                ? 'success'
                : prev?.state
          if (state)
            next.set(id, {
              source: 'Antigravity',
              id,
              state,
              at: prev?.state === state ? prev.at : at
            })
        }
        this.ag = next
        this.signature = signature
      }
    } catch {}
    for (const row of this.ag.values()) rows.set('Antigravity:' + row.id, row)
    for (const row of signals) {
      const key = row.source + ':' + row.id,
        prior = rows.get(key)
      if (row.source === 'Codex' && (!prior || terminal.has(prior.state)))
        continue
      if (
        (!prior || row.at >= prior.at) &&
        (!prior?.turn || !row.turn || row.turn === prior.turn)
      )
        rows.set(key, row)
    }
    return summarize([...rows.values()])
  }
}

let lastQuery = 0
let googleQuota = []
let googleNotice = ''
export async function readQuota(force = false) {
  if (force || Date.now() - lastQuery > 180000) {
    lastQuery = Date.now()
    const [codex,google] = await Promise.allSettled([queryLimits(),queryGoogleWindows()])
    if (codex.status === 'fulfilled' && (codex.value.primary || codex.value.secondary))
      quotaSnapshot = {at:Date.now(),limits:codex.value}
    if (google.status === 'fulfilled') {
      googleQuota = google.value
      googleNotice = ''
    } else {
      googleNotice = 'Google 额度刷新失败，请稍后重试。'
    }
  }
  const at = quotaSnapshot?.at
  const account = {
    accountId: 'codex',
    provider: 'openai',
    name: 'Codex',
    plan: '订阅',
    icon: 'openai',
    kind: 'subscription'
  }
  const windows = []
  for (const w of [
    quotaSnapshot?.limits.primary,
    quotaSnapshot?.limits.secondary
  ]) {
    if (!w || !Number.isFinite(w.used_percent)) continue
    const minutes = w.window_minutes,
      name =
        minutes % 1440 === 0
          ? minutes / 1440 + '天'
          : minutes % 60 === 0
            ? minutes / 60 + '小时'
            : minutes + '分钟'
    windows.push({
      ...account,
      key: 'codex-' + minutes,
      period: minutes === 300 ? '5h' : minutes === 10080 ? 'weekly' : String(minutes),
      windowName: name,
      label: 'Codex ' + name,
      remaining: Math.max(0, 100 - w.used_percent),
      used: w.used_percent,
      readAt: at,
      resetsAt: w.resets_at,
      stale: Date.now() - at > 300000
    })
  }
  if (googleQuota.length && Date.now()-googleQuota[0].readAt < 600000) windows.push(...googleQuota)
  return {

    ok: windows.length > 0,
    accounts: [account, googleAccount],
    googleNotice,
    windows,
    observedAt: at || Date.now(),
    error: '等待 Codex 更新订阅额度'
  }
}
