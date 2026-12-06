import json
import pathlib
import sqlite3
import sys

path = pathlib.Path(sys.argv[1])
uri = path.as_uri()
try:
    db = sqlite3.connect(uri + '?mode=ro', uri=True, timeout=0.2)
    db.execute('SELECT 1 FROM conversation_summaries LIMIT 1')
except sqlite3.OperationalError:
    if pathlib.Path(str(path) + '-wal').exists():
        raise
    db = sqlite3.connect(uri + '?immutable=1', uri=True)
rows = db.execute("""SELECT conversation_id, status, not_fully_idle, killed,
    (julianday(last_modified_time) - 2440587.5) * 86400000
    FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 100""")
print(json.dumps([[cid, bool(active or status in ('CASCADE_RUN_STATUS_RUNNING','CASCADE_RUN_STATUS_BUSY')),
                   bool(killed), int(at or 0)] for cid, status, active, killed, at in rows]))
