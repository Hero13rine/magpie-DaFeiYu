import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function createUsageReader(root = join(homedir(), '.gemini', 'antigravity', 'brain')) {
  const cache = new Map();
  return async function readUsage(now = new Date()) {
    const start = new Date(now).setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    const total = { input: 0, output: 0, cacheRead: 0, responses: 0 };
    let dirs;
    try { dirs = await readdir(root, { withFileTypes: true }); } catch { return null; }
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const file = join(root, dir.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const info = await stat(file);
        if (info.mtimeMs < start) { cache.delete(file); continue; }
        const key = [start, info.ino, info.size, info.mtimeMs].join(':');
        let entry = cache.get(file);
        if (entry?.key !== key) {
          const steps = new Map();
          const input = createReadStream(file, { encoding: 'utf8' });
          try {
            for await (const line of createInterface({ input, crlfDelay: Infinity })) {
              let row; try { row = JSON.parse(line); } catch { continue; }
              if (row.type !== 'PLANNER_RESPONSE' || row.status !== 'DONE' || !Number.isInteger(row.step_index)) continue;
              const at = Date.parse(row.created_at);
              if (!(at >= start && at < end)) continue;
              const fields = [row.input_tokens, row.output_tokens, row.cache_read_tokens];
              if (!fields.some(Number.isSafeInteger)) continue;
              steps.set(row.step_index, fields.map(n => Number.isSafeInteger(n) && n >= 0 ? n : 0));
            }
          } finally { input.destroy(); }
          const sum = { input: 0, output: 0, cacheRead: 0, responses: steps.size };
          for (const [i,o,c] of steps.values()) { sum.input += i; sum.output += o; sum.cacheRead += c; }
          entry = { key, sum }; cache.set(file, entry);
        }
        for (const name of Object.keys(total)) total[name] += entry.sum[name];
      } catch (error) { if (error.code !== 'ENOENT') return null; }
    }
    return total;
  };
}
export const readAgUsage = createUsageReader();
