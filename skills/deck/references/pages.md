# The brief and other pages

## The brief

Someone back after a month should understand the project in five minutes.
Pages are ordinary artifacts in the worktree's `project/materials/`.

- `overview.md`: what it is, why it exists, current status
- `try-it.md`: shortest path to experiencing it, as a link to open or a request
  to make
- `design.md`: essential architecture and settled decisions, with reasons
- `open-questions.md`: only decisions that need the user, with a recommendation
- `limitations.md`: known gaps, risks and blockers

Create a page once it has something to say. Give each fact one home and link
to it elsewhere. Aim for one screen per page. Link specs, contracts, demos
and one `architecture.html` diagram as references, exempt from the limit.
Instead of a command, write "ask your agent to start it" and run it yourself
when asked. Commands belong in the README. The one exception is a project
whose product is a command line.
State what is true in this worktree now, not how it got there. Keep logs,
transcripts, research, handoffs and private data out.

## Update the brief

Do this when asked, and unasked after substantial work in a project
that has one. Skip it for small fixes. Never start a brief unasked.

1. Run `deck order` and read every active page. If it offers another
   worktree's artifacts, run the `deck carry` command it prints.
2. Check claims against the code, commits and the user's decisions.
3. Edit in place. Delete stale claims and merge duplicates. Add a file only
   for a purpose no page covers.
4. Move an answered question into `design.md` with its reason and delete it
   from `open-questions.md`. Only the user settles a question.
5. Fold what still holds from landed plans and superseded pages into the
   brief, then `deck archive NAME` them and fix links.
6. Put the brief pages that exist in the order above with `deck order NAME...`.
7. Report briefly what changed, what you removed and what needs the user,
   with a link to the first page.

## Save a page

Save Markdown with `deck artifact md NAME` on stdin and edit existing files
directly. `deck artifact` lists interactive kinds and `deck artifact KIND` prints
example JSON to adapt and pipe to `deck artifact KIND NAME`. Add `--commit SHA`
only for an exact snapshot. Link
siblings with `[why](design.md)` and code by name with
`[the queue](../../src/queue.js#createQueue)`, only where the reader would want
to look. To show evidence, see [Proof](proof.md). Diagram nodes, arrows and files take the same in `href`.

### What a page is made of

A page is **Markdown, mixed with HTML and Deck's elements** where Markdown falls
short. `deck artifact md` prints one to adapt. Mix freely:

```md
## What changed

<deck-compare before="media/a.png" after="media/b.png" before-says="They overlap" after-says="They stack"></deck-compare>

<deck-output><pre>old output</pre><pre>new output</pre></deck-output>

<div class="cards">

**Markdown** goes on inside a tag after a blank line.

</div>
```

- Use Deck's elements before writing your own. Both take `labels="Old, New"`. In a
  table row, two pictures become a compare by themselves.
- `<style>` and `<script>` work. Style with Deck's colours (`var(--fg)`,
  `var(--fg-muted)`, `var(--accent)`, `var(--bg-subtle)`, `var(--border)`) so the
  page follows light and dark.
- A page with HTML in it runs in a sandbox. It loads `media/` files, passed with
  `--media`, and nothing from the web.

A diagram, module map, annotated source or trace goes between paragraphs too, as
`<deck-diagram>`, `<deck-map>`, `<deck-source>` or `<deck-trace>` around its data:

```html
<deck-diagram>
<script type="application/json">
{"columns": [[{"id": "app"}], [{"id": "queue", "why": "One place decides."}]],
 "links": [{"from": "app", "to": "queue", "label": "sends"}]}
</script>
</deck-diagram>
```

- `deck artifact diagram` (or `map`, `source`, `trace`) prints example data with
  every field. Write `<\/` for any `</` inside a string.
- Put it in the page that explains it. When the diagram is all there is, or the file
  must open without Deck, `deck artifact diagram NAME < data.json` saves it as a page
  of its own.

`deck archive NAME` puts a page aside, `deck archive` lists those and
`deck archive --restore NAME` brings one back.
