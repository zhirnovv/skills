# Messages no longer cover each other

A page is Markdown, with HTML wherever Markdown falls short. Say the one thing
the reader should take away first. Keep the parts below that help, drop the rest.

<deck-compare before="media/before.png" after="media/after.png"
  before-says="Three messages overlap" after-says="Each has its own place"></deck-compare>

## What it prints

<deck-output><pre>
sent: 3
readable: 1
</pre><pre>
sent: 3
readable: 3
</pre></deck-output>

## How it works

<deck-diagram>
<script type="application/json">
{
  "columns": [
    [{"id": "app", "label": "Any screen"}],
    [{"id": "queue", "label": "Queue", "why": "One place decides what is on screen, so messages can't overlap.", "href": "../../src/queue.js#createQueue"}],
    [{"id": "stack", "label": "Stack"}]
  ],
  "links": [
    {"from": "app", "to": "queue", "label": "sends a message"},
    {"from": "queue", "to": "stack", "label": "shows up to three"}
  ]
}
</script>
</deck-diagram>

## In use

![Sending five messages in a row](media/demo.webm)

## Your own HTML

Style it with Deck's colours and it follows light and dark. Leave a blank line
to go on in Markdown inside a tag.

<style>
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.cards > div { padding: 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-subtle); }
.cards b { display: block; font-size: 26px; color: var(--accent); }
</style>
<div class="cards">
<div><b>3</b>shown at once</div>
<div>

**5 s** on screen, then the [queue](../../src/queue.js#createQueue) shows the next.

</div>
</div>
