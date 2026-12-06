import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AnimationDirector } from '../src/animation.mjs'
import { onRecord, summarize } from '../src/agent-events.mjs'
const catalog = JSON.parse(
  readFileSync(new URL('../assets/catalog.json', import.meta.url))
)
test('idle clips exclude work cues, confirmation interrupts work, completion plays once', () => {
  const d = new AnimationDirector(catalog)
  d.update({ state: 'idle', local: true })
  for (let i = 0; i < 200; i++) assert.ok(!d.statusActions.has(d.next()))
  assert.ok(
    catalog.states.working.includes(d.update({ local: true, state: 'working' }))
  )
  assert.equal(
    d.update({ local: true, state: 'waiting' }),
    '工作状态-原地踱步张望'
  )
  assert.equal(
    d.update({ local: true, state: 'success', eventId: 't1' }),
    '放烟花'
  )
  assert.equal(d.update({ local: true, state: 'success', eventId: 't1' }), null)
  assert.notEqual(d.update({ local: true, state: 'canceled' }), '放烟花')
})
test('blocking questions wait through unrelated tools, cancellation and success are distinct', () => {
  const s = {}
  const event = (type, payload) =>
    onRecord(s, { type, timestamp: new Date().toISOString(), payload })
  event('event_msg', { type: 'task_started', turn_id: 'turn' })
  event('response_item', {
    type: 'function_call',
    name: 'request_user_input',
    call_id: 'q'
  })
  assert.equal(s.state, 'waiting')
  event('response_item', { type: 'function_call_output', call_id: 'other' })
  assert.equal(s.state, 'waiting')
  event('response_item', { type: 'function_call_output', call_id: 'q' })
  assert.equal(s.state, 'working')
  event('event_msg', { type: 'turn_aborted' })
  assert.equal(s.state, 'canceled')
})
test('both clients visible; waiting wins and old celebrations expire', () => {
  const now = Date.now()
  const ag = { source: 'Antigravity', state: 'working', at: now, id: 'a' }
  const c = { source: 'Codex', state: 'waiting', at: now, id: 'c' }
  const both = summarize([ag, c], now)
  assert.equal(both.state, 'waiting')
  assert.match(both.label, /Antigravity 工作中/)
  assert.equal(
    summarize([ag, { ...c, state: 'success', at: now - 10000 }], now).state,
    'working'
  )
})

test('Antigravity hook feeds both clients and waits only for an actual question', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import(
    'node:fs'
  )
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { spawnSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'dafeiyu-hooks-'))
  const env = { ...process.env, HOME: home, CODEX_HOME: join(home, '.codex') }
  const dir = join(env.CODEX_HOME, 'sessions')
  mkdirSync(dir, { recursive: true })
  const record = {
    timestamp: new Date().toISOString(),
    type: 'event_msg',
    payload: { type: 'task_started', turn_id: '1' }
  }
  writeFileSync(
    join(dir, 'rollout-00000000-0000-0000-0000-000000000001.jsonl'),
    JSON.stringify(record) + '\n'
  )
  try {
    for (const [e, tool, expected] of [
      ['PreInvocation', null, '思考中'],
      ['PreToolUse', 'ask_question', '等你确认'],
      ['PostToolUse', 'ask_question', '工作中'],
      ['Stop', null, '已完成']
    ]) {
      const hook = spawnSync(
        '/usr/bin/python3',
        ['scripts/pet-hook.py', 'Antigravity'],
        {
          env,
          input: JSON.stringify({
            conversationId: 'test',
            hookEventName: e,
            toolCall: { name: tool },
            fullyIdle: true,
            terminationReason: 'NO_TOOL_CALL'
          })
        }
      )
      assert.equal(hook.status, 0)
      const check = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "import {ActivityReader} from './src/agent-events.mjs';console.log((await new ActivityReader().read()).label)"
        ],
        { env, encoding: 'utf8' }
      )
      assert.match(check.stdout, /Codex 思考中/)
      assert.ok(check.stdout.includes('Antigravity ' + expected), check.stdout)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('only public commentary becomes a short-lived progress bubble', () => {
  const now = Date.now()
  const session = {source:'Codex', id:'bubble'}
  const record = (type,payload) => onRecord(session,{timestamp:new Date(now).toISOString(),type,payload})
  record('event_msg',{type:'task_started',turn_id:'t'})
  const message = {type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'正在检查附件'}]}
  record('response_item',{...message,phase:'final_answer'})
  record('response_item',{type:'reasoning'})
  assert.equal(summarize([session],now).progress,'')
  record('response_item',message)
  assert.equal(summarize([session],now).progress,'正在检查附件')
  assert.equal(summarize([session],now+17000).progress,'')
  record('event_msg',{type:'task_complete',turn_id:'t'})
  assert.equal(summarize([session],now).progress,'')
})

test('the pause badge links to the most recent waiting Codex chat', () => {
  const now = Date.now()
  const older = '12345678-abcd-4321-abcd-123456789abc'
  const latest = '87654321-abcd-4321-abcd-123456789abc'
  const row = (id,state,at,source='Codex') => ({id,source,state,at})
  const {activeSources} = summarize([row(older,'waiting',now-1000),row(latest,'waiting',now-500),
    row(older,'working',now),row(latest,'waiting',now,'Antigravity')],now)
  assert.equal(activeSources.find(r=>r.source==='Codex').threadId,latest)
  assert.equal(activeSources.find(r=>r.source==='Antigravity').threadId,undefined)
  assert.equal(summarize([row(latest,'working',now)],now).activeSources[0].threadId,undefined)
})
