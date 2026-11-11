export const meta = {
  name: 'review-gate',
  description: 'Before merging a branch: check each decision\'s commits against what the decision says and what they break, list stale and new knowledge, and merge it all into one ranked list',
  whenToUse: 'Before merging a project branch (or any feature branch) in this repo. Read-only: it changes no files or git state. Args (optional): {base: "<branch to merge into>"}.',
  phases: [
    { title: 'Prepare', detail: 'script: base, decisions and their commits, stale knowledge, tests at HEAD' },
    { title: 'Check', detail: 'v:blast-radius per decision (or per branch), v:knowledge offers' },
    { title: 'Merge', detail: 'one numbered list, must-fix first, each with an action' },
  ],
}

const opts = args || {}

const SAFE = `Rules for this run (other agents work in the same checkout at the same time): read-only. Create, edit or delete nothing in the repo, and never change git state: no stash, checkout, switch, commit or rebase. To run an older commit: git archive <sha> | tar -x -C <scratch dir outside the repo>. Run Python with -B.`

phase('Prepare')
const prep = await agent(`Collect facts about the git repo in the current directory. Run commands; don't interpret. ${SAFE}

1. base: ${opts.base ? `use "${opts.base}".` : 'the first of main, master, or the upstream branch that exists.'} Report the current branch and \`git merge-base HEAD <base>\` (short sha).
2. dirty: whether \`git status --porcelain\` is non-empty (ignore project/, it is gitignored).
3. commits: \`git log --reverse --format='%h %s' <merge-base>..HEAD\`.
4. decisions: if project/README.md exists, every D-NNN in \`v-kb --json index\`, its title, and the short shas from \`v-kb commits D-NNN\` (only those in the commit range). untagged: the commits in the range that no decision lists.
5. stale: the output of \`v-kb stale\` if knowledge/ exists, else empty.
6. tests: find how this repo runs its tests (README, CLAUDE.md, package.json, Makefile, pyproject, a tests/ dir) and run them once at HEAD with a 5-minute limit (Python with -B). Report the command, whether they passed, and the names of failing tests. If there are none, say so.`, {
  label: 'prepare',
  phase: 'Prepare',
  model: 'haiku',
  effort: 'low',
  schema: {
    type: 'object',
    properties: {
      branch: { type: 'string' },
      base: { type: 'string' },
      merge_base: { type: 'string' },
      dirty: { type: 'boolean' },
      commits: { type: 'array', items: { type: 'string' } },
      decisions: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, shas: { type: 'array', items: { type: 'string' } } }, required: ['id', 'title', 'shas'] } },
      untagged: { type: 'array', items: { type: 'string' } },
      stale: { type: 'string' },
      tests: { type: 'object', properties: { command: { type: 'string' }, passed: { type: 'boolean' }, failing: { type: 'array', items: { type: 'string' } }, note: { type: 'string' } }, required: ['passed'] },
    },
    required: ['branch', 'base', 'merge_base', 'dirty', 'commits', 'decisions', 'untagged', 'stale', 'tests'],
  },
})

if (!prep) return { stopped: 'prepare step failed' }
if (!prep.commits.length) return { stopped: `no commits on ${prep.branch} since ${prep.base}`, prep }

const tests = prep.tests.command
  ? `Tests at HEAD (\`${prep.tests.command}\`) ${prep.tests.passed ? 'pass' : `FAIL: ${(prep.tests.failing || []).join(', ') || prep.tests.note || 'see output'}`}. That is already established: cite it, don't re-prove it; prove what it doesn't show.`
  : 'The repo has no test command that the prepare step could find.'
const dirty = prep.dirty ? ' The working tree has uncommitted changes; they are not part of the review.' : ''

const scopes = prep.decisions.filter(d => d.shas.length).map(d => ({
  key: d.id,
  brief: `Use the v:blast-radius skill (Skill tool) on the commits of decision ${d.id} ("${d.title}"): ${d.shas.join(' ')}. Read the decision with \`v-kb show ${d.id}\` and check the code against what it says as well as what it breaks elsewhere: say where the code does less, more, or something else than the decision.`,
}))
if (prep.untagged.length || !scopes.length) {
  scopes.push({
    key: scopes.length ? 'untagged' : 'branch',
    brief: scopes.length
      ? `Use the v:blast-radius skill (Skill tool) on the commits on this branch that carry no Decision trailer: ${prep.untagged.join(' ')}. Also say if any of them carries out a decision in \`v-kb index\` without its trailer.`
      : `Use the v:blast-radius skill (Skill tool) on the branch: \`git diff ${prep.merge_base}...HEAD\`.`,
  })
}
const nd = prep.decisions.filter(d => !d.shas.length)
if (nd.length) log(`No commits found for: ${nd.map(d => d.id).join(', ')} (decisions with no code yet, or missing trailers)`)

phase('Check')
const checks = await parallel([
  ...scopes.map(s => () => agent(`${s.brief}

${tests}${dirty}

${SAFE}

End with two lists: **Must fix** (breaks or contradicts a decision; each with file:line and proof) and **Note** (worth knowing, not blocking).`, { label: `blast-radius:${s.key}`, phase: 'Check' }).then(t => ({ key: s.key, text: t }))),
  () => agent(`Use the v:knowledge skill (Skill tool) on branch ${prep.branch}: what in its commits (\`git log -p ${prep.merge_base}..HEAD\`) and its project notes is worth keeping as repo knowledge? Only offer candidates; write nothing, and don't file rejections. Dedupe against existing notes with \`v-kb find\` as the skill says.

Knowledge flagged as stale:
${prep.stale || '(none)'}
For each stale note, say whether these commits change what it says (keep / widen / rewrite / retire), with the line that shows it.

${SAFE}`, { label: 'knowledge', phase: 'Check' }).then(t => ({ key: 'knowledge', text: t })),
])

phase('Merge')
const done = checks.filter(Boolean)
const dropped = scopes.length + 1 - done.length
if (dropped) log(`${dropped} check(s) failed and are missing from the merge`)
const merged = await agent(`These reports review branch ${prep.branch} against ${prep.base} in the repo in the current directory. You may read the repo, \`v-kb show\` notes, and run read-only commands to settle a disagreement between reports. ${SAFE}

${tests}${dirty}
${nd.length ? `Decisions with no commits: ${nd.map(d => `${d.id} ${d.title}`).join('; ')}.` : ''}

${done.map(c => `<report from="${c.key}">\n${c.text}\n</report>`).join('\n\n')}

Return one numbered list as markdown: **Must fix** items first, then the rest. Each item:
- the problem in one line, with file:line;
- its sources ([D-NNN] or knowledge) when several reports found the same thing (one item, not several);
- one action: fix code / record drift on D-NNN with v:drift (the code is right and the decision is out of date) / accept or reject a knowledge offer / review a stale note (say what to check).
Drop anything a report raised and another disproved, and say why in a final **Dropped** list. End with one line: safe to merge, or not, and what blocks it.`, { label: 'merge', phase: 'Merge' })

return {
  branch: prep.branch,
  base: prep.base,
  tests: prep.tests,
  checked: done.map(c => c.key),
  report: merged,
  next: 'Show the report. Act on items only when the user picks them. Knowledge offers follow v:knowledge (accept / edit / reject).',
}
