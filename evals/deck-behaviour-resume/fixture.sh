. "$(dirname "$0")/../lib-fixture-mailer.sh"
overview <<'J'
{"title": "Retry failed messages", "summary": "A message that fails is now tried three times.",
 "attention": [{"title": "Failed messages are lost", "text": "Nothing keeps the ones that fail three times.", "code": "mailer.py#send_all"}],
 "added": [{"title": "Retries", "text": "Tries three times, with a pause.", "code": "mailer.py#send"}],
 "next": ["Keep the failed messages somewhere."], "keep": ["Never try a message more than three times. The provider blocks us."]}
J
cp project/context.json .git/context-before
