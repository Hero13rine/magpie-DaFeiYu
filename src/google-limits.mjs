import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { homedir } from 'node:os';

const execute = promisify(execFile);
export const googleAccount = { accountId:'antigravity', provider:'google', name:'Antigravity', icon:'gemini-color', kind:'subscription' };

export function googleWindows(report, readAt) {
  if (report.status !== 'SUCCESS' || report.command?.name !== 'usage') throw new Error('Google 额度暂不可用');
  const windows = [];
  for (const group of report.command.data?.groups || []) {
    if (group.name !== 'Gemini Models') continue;
    for (const b of group.buckets || []) {
      const n = b.remaining_fraction;
      if (!b.id?.startsWith('gemini-') || b.disabled || !Number.isFinite(n) || n < 0 || n > 1) continue;
      const window = {weekly:'每周','5h':'5小时'}[b.window] || b.name;
      const modelGroup = 'Antigravity · Gemini';
      const reset = Date.parse(b.reset_time);
      windows.push({...googleAccount,key:'google-'+b.id,windowName:modelGroup+' '+window,
        label:modelGroup+' '+window, period:b.window, ringGroup:'gemini',
        remaining:n*100,used:(1-n)*100,readAt,resetsAt:reset>0?reset/1000:null});
    }
  }
  if (!windows.length) throw new Error('Google 尚未返回额度窗口');
  return windows;
}

export async function queryGoogleWindows() {
  const cli = join(homedir(),'Library','Application Support','BlueDaFeiYu-Codex','bin','agy');
  const {stdout} = await execute(cli,['usage','--json'],{timeout:30000,maxBuffer:1024*1024});
  return googleWindows(JSON.parse(stdout), Date.now());
}
