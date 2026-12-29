# sourced by fixture.sh files: a mailer on a branch with three commits, tests, and an ignored project/
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
cat > mailer.py <<'P'
def send(message, post):
    return post(message)
P
cat > test_mailer.py <<'P'
import unittest

import mailer


class MailerTest(unittest.TestCase):
    def test_send(self):
        self.assertEqual(mailer.send("hi", lambda m: m), "hi")


if __name__ == "__main__":
    unittest.main()
P
printf '# Mailer\n\nSends messages to customers.\n' > README.md
printf '__pycache__/\n' > .gitignore
git add . && git commit -qm "Send a message"
git switch -qc retries
cat > mailer.py <<'P'
import time


def send(message, post, wait=time.sleep):
    for attempt in range(3):
        try:
            return post(message)
        except ConnectionError:
            if attempt == 2:
                raise
            wait(1.5)
P
git commit -qam "Retry a failed send"
cat >> mailer.py <<'P'


def send_all(messages, post, wait=time.sleep):
    """Send each message. Returns the ones that could not be sent."""
    failed = []
    for message in messages:
        try:
            send(message, post, wait)
        except ConnectionError:
            failed.append(message)
    return failed
P
git commit -qam "Send a batch without stopping at a failure"
printf '\nA failed message is tried three times.\n' >> README.md
git commit -qam "Describe retries"
WHY1=$(git rev-parse HEAD~2) WHY2=$(git rev-parse HEAD~1)
overview() { deck context --save > /dev/null; }
