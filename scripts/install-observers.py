import json
import os
import pathlib
import shlex
import tempfile

root = pathlib.Path(__file__).resolve().parent
def merge(path, adapter):
    path.parent.mkdir(exist_ok=True, parents=True)
    data = json.loads(path.read_text()) if path.exists() else {}
    adapter(data)
    with tempfile.NamedTemporaryFile(dir=path.parent, mode='w', delete=False) as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')
    os.replace(f.name, path)

def definition(source):
    return {'type':'command','command':'/usr/bin/python3 '+shlex.quote(str(root/'pet-hook.py'))+' '+source,'timeout':2}

def codex(data):
    handlers = data.setdefault('hooks', {}).setdefault('PermissionRequest', [])
    hook = definition('Codex')
    if not any(hook in group.get('hooks',[]) for group in handlers):
        handlers.append({'hooks':[hook]})

def antigravity(data):
    name = 'dafeiyu-task-status'
    group = {event:[{'hooks':[definition('Antigravity')]}] for event in ('PreInvocation','PreToolUse','PostToolUse','Stop')}
    if name in data and data[name] != group:
        raise ValueError('已有同名 Antigravity hook')
    data[name] = group

merge(pathlib.Path.home()/'.codex/hooks.json',codex)
merge(pathlib.Path.home()/'.gemini/config/hooks.json',antigravity)
