import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUsageReader } from '../src/ag-usage.mjs';

test('counts completed local responses once per conversation and local day', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-usage-'));
  try {
    const now = new Date();
    const yesterday = new Date(now); yesterday.setDate(now.getDate()-1);
    const row = {type:'PLANNER_RESPONSE',status:'DONE',step_index:1,created_at:now.toISOString(),input_tokens:20,output_tokens:3,cache_read_tokens:12};
    const log = join(root,'session','.system_generated','logs');
    await mkdir(log,{recursive:true});
    const file = join(log,'transcript.jsonl');
    await writeFile(file,[row,row,{...row,step_index:2,created_at:yesterday.toISOString()},{...row,step_index:3,status:'RUNNING'}].map(r=>JSON.stringify(r)).join('\n')+'\n');
    const read = createUsageReader(root);
    assert.deepEqual(await read(now),{input:20,output:3,cacheRead:12,responses:1});
    await appendFile(file,JSON.stringify({...row,step_index:3})+'\n');
    assert.deepEqual(await read(now),{input:40,output:6,cacheRead:24,responses:2});
  } finally { await rm(root,{recursive:true,force:true}); }
});
