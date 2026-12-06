import { readdir, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import * as zlib from 'node:zlib'

function observe(s, {type, time, data = {}}) {
  if (!Number.isFinite(time)) return
  if (type === 'turn/start') {
    s.turn = data.turn
    s.pending.clear()
    s.state = 'working'
  } else if (s.turn == null) return
  else if (type === 'turn/end' && data.turn === s.turn) {
    const kind = data.reason?.kind
    s.state = kind === 'completed' ? 'success' : kind === 'error' ? 'error' : 'canceled'
    s.turn = null
    s.pending.clear()
  } else {
    if (type === 'approval/asked') s.pending.add('approval:' + data.id)
    if (type === 'approval/decided') s.pending.delete('approval:' + data.id)
    if (type === 'tool/call' && data.name === 'ask_user_question') s.pending.add('question:' + data.callId)
    if (type === 'tool/result') s.pending.delete('question:' + data.message?.toolCallId)
    s.state = s.pending.size ? 'waiting' : 'working'
  }
  s.at = time
}

async function directories(path) {
  return (await readdir(path,{withFileTypes:true}).catch(() => [])).filter(e => e.isDirectory())
}

// DSH appends a complete Zstandard frame per event batch. Commit the read
// offset only after that frame and its last JSON line are both complete.
async function advance(path, info, previous) {
  const same = previous?.ino === info.ino && previous.offset <= info.size &&
    (previous.offset !== info.size || previous.mtimeMs === info.mtimeMs)
  if (same && previous.offset === info.size) return previous
  const s = same ? {...previous,pending:new Set(previous.pending)} : {pending:new Set(),offset:0}
  if (!info.size) return null
  const input = createReadStream(path,{start:s.offset,end:info.size-1})
  const stages = path.endsWith('.zstd') ? [zlib.createZstdDecompress()] : []
  let tail = ''
  const decoder = new StringDecoder('utf8')
  await pipeline(input,...stages,async chunks => {
    for await (const chunk of chunks) {
      const lines = (tail + decoder.write(chunk)).split('\n')
      tail = lines.pop()
      for (const line of lines) {
        if (line) observe(s,JSON.parse(line))
      }
    }
  })
  if (tail || decoder.end()) return same ? previous : null
  return {...s, ino:info.ino,offset:info.size,mtimeMs:info.mtimeMs}
}

export class DshReader {
  cache = new Map()
  constructor(root) { this.root = root }
  async read() {
    const next = new Map()
    const rows = []
    for (const project of await directories(this.root)) {
      const dir = join(this.root,project.name)
      for (const folder of await directories(dir)) {
        if (!folder.name.startsWith('session-')) continue
        const session = join(dir,folder.name)
        const names = await readdir(session).catch(() => [])
        const log = ['session.v4.jsonl.zstd','session.v4.jsonl'].find(n => names.includes(n))
        if (!log) continue
        const path = join(session,log)
        const info = await stat(path).catch(() => null)
        if (!info || Date.now()-info.mtimeMs > 12*3600000) continue
        const prior = this.cache.get(path)
        const state = await advance(path,info,prior).catch(() => prior)
        if (!state) continue
        next.set(path,state)
        if (state.state) rows.push({source:'DSH', id:folder.name,state:state.state,at:state.at})
      }
    }
    this.cache = next
    return rows
  }
}
