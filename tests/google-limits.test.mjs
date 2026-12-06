import test from 'node:test';
import assert from 'node:assert/strict';
import {googleWindows} from '../src/google-limits.mjs';
test('official Google quota fractions preserve zero, 5h and weekly windows; disabled or missing limits are omitted',()=>{
  const buckets=[
    {id:'gemini-5h',window:'5h',remaining_fraction:0,reset_time:'1970-01-01T00:00:00Z'},
    {id:'gemini-weekly',window:'weekly',remaining_fraction:.83},
    {id:'unknown',window:'weekly'}, {id:'off',remaining_fraction:1,disabled:true}
  ];
  const w=googleWindows({status:'SUCCESS',command:{name:'usage',data:{groups:[{name:'Gemini Models',buckets},{name:'Claude and GPT models',buckets:[{id:'3p-5h',window:'5h',remaining_fraction:.5}]}]}}},123);
  assert.deepEqual(w.map(x=>[x.windowName,x.remaining,x.ringGroup]),[['Antigravity · Gemini 5小时',0,'gemini'],['Antigravity · Gemini 每周',83,'gemini']]);
  assert.equal(w[0].resetsAt,null);
});
