# sourced by fixture.sh files: a small Python repo with a notify/ package
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir -p notify chat jobs ws
cat > notify/__init__.py <<'P'
P
cat > notify/send.py <<'P'
import json
import sqlite3
import urllib.request

from notify.prefs import is_muted
from notify.template import render

DB = "app.db"
SES_URL = "https://email.example.com/send"


def _post(payload):
    req = urllib.request.Request(SES_URL, data=json.dumps(payload).encode())
    return urllib.request.urlopen(req, timeout=5)


def _validate(body):
    """Check the body is safe to send."""
    return body.strip()


def send(user_id, kind, body):
    """Deliver one notification to a user on every channel they allow."""
    if is_muted(user_id, kind):
        return False
    body = _validate(body)
    conn = sqlite3.connect(DB)
    conn.execute("INSERT INTO notifications(user_id, kind, body) VALUES (?, ?, ?)",
                 (user_id, kind, body))
    conn.commit()
    _post({"to": user_id, "html": render(kind, body)})
    return True
P
cat > notify/prefs.py <<'P'
MUTED = {}


def is_muted(user_id, kind):
    return kind in MUTED.get(user_id, set())


def mute(user_id, kind):
    MUTED.setdefault(user_id, set()).add(kind)
P
cat > notify/template.py <<'P'
def render(kind, body):
    return f"<h1>{kind}</h1><p>{body}</p>"
P
cat > notify/push.py <<'P'
def deliver(user_id, payload):
    print("push", user_id, payload)
P
cat > notify/dispatch.py <<'P'
import importlib
import json

with open("config/channels.json") as fh:
    CHANNELS = json.load(fh)


def to_channel(name, user_id, payload):
    module, func = CHANNELS[name].rsplit(".", 1)
    return getattr(importlib.import_module(module), func)(user_id, payload)
P
mkdir -p config
echo '{"push": "notify.push.deliver"}' > config/channels.json
cat > notify/legacy.py <<'P'
def send_sms(number, text):
    raise NotImplementedError("SMS gateway was shut down")
P
cat > chat/handler.py <<'P'
from notify.send import send


def on_message(msg):
    for uid in msg["mentions"]:
        send(uid, "mention", msg["text"])
    if msg.get("reply_to"):
        send(msg["reply_to"], "reply", msg["text"])
    if msg.get("urgent"):
        send(msg["channel_owner"], "urgent", msg["text"])
P
cat > jobs/digest.py <<'P'
from notify.send import send
from notify.template import render


def run(users):
    for uid, items in users.items():
        send(uid, "digest", render("digest", "\n".join(items)))
P
cat > ws/hub.py <<'P'
from notify.prefs import is_muted


def should_push(user_id, kind):
    return not is_muted(user_id, kind)
P
git add . && git commit -qm "Add notify package and callers"

python3 - <<'P'
import re
p = "notify/send.py"
s = open(p).read()
s = s.replace("import json\n", "import json\nimport random\nimport time\n")
s = s.replace('''    _post({"to": user_id, "html": render(kind, body)})
    return True''', '''    for attempt in range(3):
        try:
            _post({"to": user_id, "html": render(kind, body)})
            return True
        except OSError:
            time.sleep(2 ** attempt + random.uniform(0, 1))
    return False''')
open(p, "w").write(s)
P
git commit -qam "Notify: Retry SES posts with jittered backoff" -m "After the SES outage on 2 March every worker retried in lockstep the
moment SES came back and tripped its rate limit again, which kept email
down for another 40 minutes (INC-412). Random jitter spreads the retries
out. Three attempts because SES documents 3 as its recommended maximum."
for i in 1 2 3; do echo "# tweak $i" >> notify/send.py; git commit -qam "Notify: tweak $i"; done
