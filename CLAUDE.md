# v: Vasily's personal skills

This repo is a Claude Code plugin named `v`. Its skills resolve as
`v:<skill>`. The user clones it into `~/.verse/plugins/v` on the Mac. verse
mounts that copy at `/opt/verse/plugins/v` in **every** verse and loads it
through `CLAUDE_CODE_PLUGIN_DIRS`. Write and test skills here; the user
pushes the repo and pulls it on the Mac.

```
.claude-plugin/plugin.json      name "v"; bump version when skills change
skills/<skill>/SKILL.md         one dir per skill, plus any files it references
deck/starters/                  examples behind `deck artifact KIND`; part of Deck, not of a skill
hooks/                          SessionStart hook: points agents at a Deck brief, silent without one
evals/<skill>-<case>/           eval cases (see Evals); results/ is gitignored
README.md                       skill table; keep it current
```

Ground rules:

- **Skills load everywhere.** Every verse loads every skill, so nothing may
  assume a particular verse, repo, language or tool unless the skill checks
  for it first. Each description costs tokens in every session, so keep it
  tight.
- **This session does not load the working tree.** Skills here are tested in
  child `claude` sessions (below). Never "test" by calling the skill
  yourself.
- **You can't push.** The fetch remote is a read-only mirror and there is no
  SSH key. Commit on the project branch when asked; the user pushes from
  the Mac.

## Writing a skill

- The frontmatter needs `name` (equal to the dir name) and `description`.
  Add `allowed-tools` only when the skill really needs pre-approved tools.
- The description is the trigger. It says what the skill does and when to
  use it, in the words a user would actually type. It has to separate this
  skill from its near-misses, including built-in behaviour. Most
  "doesn't fire" and "fires too often" bugs are description bugs.
- Keep the body lean: instructions the model wouldn't follow by default, in
  imperative voice. Put long reference material in sibling files that the
  body points to, so they load only when needed.
- Use the `anthropic-skills:skill-creator` skill for drafting, interviewing
  the user about intent, and description optimisation.

## Testing Deck

`deck/tests/run.py` runs everything: the Python tests, the page's modules, and
the walks that press keys in a real browser (`deck-ui/tests/browser`, about
100 s in all). Name some to run only those. Its docstring says what the
browser needs. Run all of it before committing a change to Deck.

## Testing skills

Run child sessions from a scratch dir (the scratchpad), never from the repo,
so a skill under test can't edit this repo. Always blank
`CLAUDE_CODE_PLUGIN_DIRS`. Otherwise an installed `/opt/verse/plugins/v`
loads alongside the working tree with the same name, and which copy's skill
wins is not defined.

### 1. Static check

```sh
CLAUDE_CODE_PLUGIN_DIRS= claude --plugin-dir ~/$VERSE_SLUG plugin details v
```

This confirms the plugin loads, lists its skills, and shows always-on and
on-invoke token cost. Run it after every change; a skill missing from the
inventory has broken frontmatter.

### 2. Smoke run: does it fire, and what does it do

```sh
cd "$SCRATCH" && CLAUDE_CODE_PLUGIN_DIRS= claude -p --plugin-dir ~/$VERSE_SLUG \
  --output-format stream-json --verbose "PROMPT" < /dev/null > run.jsonl
jq -c 'select(.type=="assistant") | .message.content[] | select(.type=="tool_use") | {name, input}' run.jsonl
jq -r 'select(.type=="result") | .result, .total_cost_usd' run.jsonl
```

A fire shows up as `{"name":"Skill","input":{"skill":"v:<skill>"}}`. The
`system`/`init` line lists the loaded plugins and skills. Read the whole
transcript, not only the result; that is where wrong turns show.
`--allowedTools` and `--permission-mode` grant what the skill needs
headlessly. Expect about $0.05–0.10 per short run.

### 3. Evals: the real test

Use `claude plugin eval`. Each case is a dir under `evals/`, with names
flat as `<skill>-<case>` so that `--case '<skill>-*'` selects a skill's
cases:

```
evals/grillme-basic/prompt.md          frontmatter: max_turns, allowed_tools, runs; body: the user prompt
evals/grillme-basic/graders/*.md       one grader per file, weight: N (default 1)
```

The grader types, all checked to work:

| type | frontmatter | use for |
|------|-------------|---------|
| `tool_used` | `tool: Skill`, optional `min`, `max` (min defaults to 1) | did a skill fire. It counts any Skill call, not which one, so pair it with a smoke run for the name |
| `regex` | `pattern:` | must-have strings in the last message |
| `llm` | body = pass criteria | behaviour and quality; three judge votes, haiku by default |
| `tool_order`, `file_exists`, `baseline` | — | ordering, created files, comparison with the baseline arm |

`claude plugin eval init --bare <name>` writes a blank case.

Cover every skill with at least:

- **Positive triggers**: 2–3 phrasings that should fire it, including an
  indirect one that doesn't name the skill.
- **Negative triggers**: near-misses that should *not* fire it
  (`tool_used`, `tool: Skill`, `min: 0`, `max: 0`).
- **Behaviour**: `llm`/`regex` graders for what the skill must make the
  model do differently. If a grader also passes without the skill, it isn't
  testing the skill.

```sh
cd ~/$VERSE_SLUG && CLAUDE_CODE_PLUGIN_DIRS= claude plugin eval . \
  --trust-plugin --no-publish --case '<skill>-*' [--runs 1] [-j 4] [--ablation none]
```

- Ablation is on by default. Each case also runs without the plugin and
  reports Δ. Behaviour cases need a clearly positive Δ, or the skill adds
  nothing. Under ablation `tool_used: Skill` is an unscored indicator, so
  run trigger cases with `--ablation none`.
- Iterate with `--runs 1`. Confirm with the default 3 runs, because a single
  pass proves little.
- Failures: `evals/results/<ts>/aggregate-result.json` has each run's
  transcript and grader verdicts, and `report.html` is beside it. Read them
  before changing anything.

### 4. Cases that need Bash: `evals/run-checks.py`

Bash inside `claude plugin eval` runs under an OS sandbox that can't mount
`/proc` in this container, so any case that needs Bash (git, `deck`)
fails there. Those cases add `fixture.sh` (builds the repo; also listed as
`scaffold_script` in `case.yaml`) and `check.sh`, which inspects the
resulting files and git state and prints `PASS name` / `FAIL name: why`
per check (helpers in `evals/lib-check.sh`; the final message is in
`$LAST_MESSAGE`). Run them with:

```sh
cd ~/$VERSE_SLUG && evals/run-checks.py [--runs 3] [-j 6] [--arm with|without|both] '<skill>-*'
```

It runs fixture → `claude -p` with and without the plugin → `check.sh`,
prints score, Δ, cost and which skills fired, and keeps every workspace
and trace under `evals/results/checks-<ts>/`.

## Improving a skill

1. Run the evals and note the score, Δ and cost. That's the baseline.
2. Read the failing transcripts and name the cause: description didn't
   trigger, instructions were ambiguous or ignored, the skill was too long,
   or the grader was wrong.
3. Change one thing. Rerun the affected cases, then the whole skill's
   cases, and compare with the baseline.
4. Don't overfit. When a fix only works for the eval's exact wording, add a
   differently-worded case. When the user reports a real failure, turn it
   into a case first.

A skill is done when its positive, negative and behaviour cases pass across
3 runs, Δ is positive, its description cost in `plugin details` is
reasonable, and it has a row in `README.md`. Report the numbers, with
failures, when you hand it back.
