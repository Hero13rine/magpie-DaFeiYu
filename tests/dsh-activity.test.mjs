import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, appendFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as zlib from 'node:zlib'
import { DshReader } from '../src/dsh-activity.mjs'

test('DSH v4 frames track concurrent approvals, resumption and completion', {skip:!zlib.zstdCompressSync}, async t => {
  const root = await mkdtemp(join(tmpdir(),'dsh-frames-'))
  t.after(() => rm(root,{recursive:true,force:true}))
  const dir = join(root,'project','session-example')
  await mkdir(dir,{recursive:true})
  const file = join(dir,'session.v4.jsonl.zstd')
  const reader = new DshReader(root)
  const frame = (type,data) => zlib.zstdCompressSync(JSON.stringify({type,time:Date.now(),data})+'\n')
  const event = (type,data) => appendFile(file,frame(type,data))
  const state = async () => (await reader.read())[0]?.state
  await event('approval/policy',{policy:'ask'})
  assert.equal(await state(),undefined)
  await event('turn/start',{turn:1})
  assert.equal(await state(),'working')
  const first = frame('approval/asked',{id:'a'})
  await appendFile(file,first.subarray(0,8))
  assert.equal(await state(),'working')
  await appendFile(file,first.subarray(8))
  assert.equal(await state(),'waiting')
  await event('approval/asked',{id:'b'})
  await event('approval/decided',{id:'a'})
  assert.equal(await state(),'waiting')
  await event('approval/decided',{id:'b'})
  assert.equal(await state(),'working')
  await event('turn/end',{turn:1,reason:{kind:'completed'}})
  assert.equal(await state(),'success')
  await event('turn/start',{turn:2})
  await event('turn/end',{turn:2,reason:{kind:'aborted'}})
  assert.equal(await state(),'canceled')
})
