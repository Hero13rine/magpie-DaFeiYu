"""Observe a native hook. Emit no decision and persist only task metadata."""
import hashlib
import json
import os
import pathlib
import sys
import tempfile
import time

def observe(data, source):
    event = data.get('hookEventName') or data.get('hook_event_name')
    cid = data.get('conversationId') if source == 'Antigravity' else data.get('session_id')
    if not cid:
        return
    if event == 'PermissionRequest' or (event == 'PreToolUse' and (data.get('toolCall') or {}).get('name') == 'ask_question'):
        state = 'waiting'
    elif event == 'Stop' and source == 'Antigravity':
        reason = data.get('terminationReason')
        if reason == 'USER_CANCELED':
            state = 'canceled'
        elif reason in ('ERROR','MAX_INVOCATIONS','MAX_FORCED_INVOCATIONS','MAX_TOKEN_BUDGET_EXCEEDED'):
            state = 'error'
        else:
            state = 'success' if data.get('fullyIdle') is True else 'working'
    elif event == 'PreInvocation':
        state = 'thinking'
    elif event in ('PreToolUse','PostToolUse','PreModelRequest'):
        state = 'working'
    else:
        return
    now = time.time()
    directory = pathlib.Path.home()/'.local/state/dafeiyu'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    key = hashlib.sha256((source+cid).encode()).hexdigest()
    with tempfile.NamedTemporaryFile(mode='w', dir=directory, delete=False) as f:
        json.dump(dict(id=cid, source=source, state=state, turn=data.get('turn_id'), at=int(now*1000)), f)
    os.replace(f.name, directory/(key+'.json'))
try:
    observe(json.load(sys.stdin), sys.argv[1])
except (OSError, ValueError, TypeError, IndexError):
    pass
