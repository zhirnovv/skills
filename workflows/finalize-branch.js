export const meta = {
  name: 'finalize-branch',
  description: 'Finish a project branch for merge in two runs: first propose knowledge to promote and a restack plan; then, with the approved plan, snapshot, restack, strip Decision trailers, verify independently and record the map',
  whenToUse: 'A project branch is done and about to merge. Run 1, no args: returns knowledge offers and a chunk plan, changes nothing. Show both; write accepted knowledge with v:knowledge and commit it. Run 2: args {plan: [{title, commits: [sha, ...]}]} as approved (edited if the user changed it) rewrites history.',
  phases: [
    { title: 'Prepare', detail: 'script: base, commits, decisions and their commits, tests' },
    { title: 'Propose', detail: 'knowledge offers and a restack plan; writes nothing' },
    { title: 'Snapshot', detail: 'script: backup branch and the decision-to-commit map' },
    { title: 'Restack', detail: 'v:finalize steps 3-4 with the approved plan' },
    { title: 'Verify', detail: 'script: same tree, no trailers, tests per chunk' },
    { title: 'Record', detail: 'journal entry with the decision-to-chunk map' },
  ],
}

const opts = args || {}
const plan = Array.isArray(opts.plan) ? opts.plan : null

const SAFE = `Never git stash. Run Python with -B. Put scratch files outside the repo.`

const SCRIPT = { model: 'haiku', effort: 'low' }

phase('Prepare')
const prep = await agent(`Collect facts about the git repo in the current directory. Run commands; don't interpret. Change nothing. ${SAFE}

1. branch, and base: ${opts.base ? `"${opts.base}"` : 'the first of main, master, or the upstream branch that exists'}; merge_base = \`git merge-base HEAD <base>\` (short).
2. dirty: whether \`git status --porcelain\` is non-empty (project/ is gitignored and doesn't count).
3. commits: \`git log --reverse --format='%h %s | %(trailers:key=Decision,valueonly,separator=%x2C)' <merge_base>..HEAD\`, one string per line.
4. decisions: if project/README.md exists, every D-NNN in \`v-kb --json index\` with its title, and the short shas from \`v-kb commits D-NNN\`.
5. backup_exists: whether branch "<branch>-before-finalize" exists, and its short sha.
6. test_command: how this repo runs its tests (README, CLAUDE.md, package.json, Makefile, pyproject, tests/), or empty. Don't run it.`, {
  ...SCRIPT,
  label: 'prepare',
  phase: 'Prepare',
  schema: {
    type: 'object',
    properties: {
      branch: { type: 'string' },
      base: { type: 'string' },
      merge_base: { type: 'string' },
      dirty: { type: 'boolean' },
      commits: { type: 'array', items: { type: 'string' } },
      decisions: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, shas: { type: 'array', items: { type: 'string' } } }, required: ['id', 'title', 'shas'] } },
      backup_exists: { type: 'boolean' },
      backup_sha: { type: 'string' },
      test_command: { type: 'string' },
    },
    required: ['branch', 'base', 'merge_base', 'dirty', 'commits', 'decisions', 'backup_exists', 'test_command'],
  },
})

if (!prep) return { stopped: 'prepare step failed' }
if (!prep.commits.length) return { stopped: `no commits on ${prep.branch} since ${prep.base}`, prep }
if (prep.dirty) return { stopped: 'uncommitted changes: commit or stash them yourself, then run again', prep }

const facts = `Branch ${prep.branch}, base ${prep.base} (merge-base ${prep.merge_base}).
Commits, oldest first (sha subject | Decision trailers):
${prep.commits.join('\n')}
Decisions: ${prep.decisions.map(d => `${d.id} "${d.title}" -> ${d.shas.join(' ') || 'no commits'}`).join('; ') || 'none (no project)'}`

// ---------- run 1: propose ----------
if (!plan) {
  phase('Propose')
  const [offers, proposal] = await parallel([
    () => agent(`Use the v:finalize skill (Skill tool), step 1 (Promote) only. ${facts}

For each decision still in force (\`v-kb show\` it; a superseded one isn't), ask whether it is true beyond this project. Offer candidates the way v:knowledge describes (dedupe with \`v-kb find\`; new note or widening an existing one), each with the code: paths its commits touched. Only offer: write nothing, commit nothing, file no rejections. Return the offers as a numbered list, one line each, then one line per decision you passed over and why.`, { label: 'promote', phase: 'Propose' }),
    () => agent(`Use the v:finalize skill (Skill tool), step 3 (Restack), planning only: change nothing. ${facts}

Read the commits (\`git show --stat\`, and the diff where needed) and plan 2-5 chunks that each build, pass tests and could deploy alone, in an order where each only adds to the last. Every commit goes in exactly one chunk, in an order git can replay without conflicts (a later chunk may not need a commit from an earlier chunk to move after it). Return the chunks in order: title (the commit message it will get, saying what it delivers), commits (short shas, in the order they will be applied), and why they belong together. ${SAFE}`, {
      label: 'plan',
      phase: 'Propose',
      schema: {
        type: 'object',
        properties: {
          chunks: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, commits: { type: 'array', items: { type: 'string' } }, why: { type: 'string' } }, required: ['title', 'commits', 'why'] } },
          risks: { type: 'string', description: 'conflicts or ordering problems to expect, or empty' },
        },
        required: ['chunks'],
      },
    }),
  ])
  return {
    run: 1,
    branch: prep.branch,
    base: prep.base,
    knowledge_offers: offers,
    plan: proposal ? proposal.chunks : null,
    plan_risks: proposal ? proposal.risks : null,
    next: 'Show the knowledge offers (accept / edit / reject each, as v:knowledge describes) and the plan. Write and commit accepted notes on this branch, and file rejections in project/frozen/. Then, once the user approves the plan, run v:finalize-branch again with args {plan: <the chunks, as edited>}; new knowledge commits not in the plan go into the chunk they explain.',
  }
}

// ---------- run 2: rewrite ----------
const backup = `${prep.branch}-before-finalize`
if (prep.backup_exists) return { stopped: `branch ${backup} already exists (${prep.backup_sha}). Delete or rename it if it is from an earlier finalize, then run again.` }

phase('Snapshot')
const snap = await agent(`In the git repo in the current directory, run exactly these and report what they print. Change nothing else.

1. \`git branch "${backup}"\` (the backup; must succeed)
2. \`git rev-parse --short "${backup}"\`
3. For each of ${prep.decisions.map(d => d.id).join(', ') || '(no decisions: skip)'}: \`v-kb commits <id>\` and its short shas.`, {
  ...SCRIPT,
  label: 'snapshot',
  phase: 'Snapshot',
  schema: {
    type: 'object',
    properties: {
      backup_sha: { type: 'string' },
      map: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, shas: { type: 'array', items: { type: 'string' } } }, required: ['id', 'shas'] } },
      error: { type: 'string' },
    },
    required: ['backup_sha', 'map'],
  },
})
if (!snap || snap.error || !snap.backup_sha) return { stopped: 'snapshot failed; nothing was rewritten', snap }

phase('Restack')
const restack = await agent(`Use the v:finalize skill (Skill tool), steps 3 (Restack) and 4 (Strip trailers) only. Steps 1-2 are done: the backup branch is ${backup} (${snap.backup_sha}). The user approved this plan; don't ask again:

${plan.map((c, i) => `${i + 1}. ${c.title}: ${(c.commits || []).join(' ')}`).join('\n')}

${facts}

Commits on the branch that the plan doesn't list (knowledge notes committed after planning) go into the chunk they explain; say where you put each. If the rebase conflicts or the plan can't be applied as written, \`git rebase --abort\`, \`git reset --hard ${snap.backup_sha}\`, and return error with what blocked it. Don't write the journal (a later step does). ${SAFE} Remove the v-todo and v-msg scratch files when done.

Return the new chunks in order with their new short sha and which old commits each contains.`, {
  label: 'restack',
  phase: 'Restack',
  schema: {
    type: 'object',
    properties: {
      chunks: { type: 'array', items: { type: 'object', properties: { sha: { type: 'string' }, title: { type: 'string' }, old: { type: 'array', items: { type: 'string' } } }, required: ['sha', 'title', 'old'] } },
      error: { type: 'string' },
    },
    required: ['chunks'],
  },
})
if (!restack || restack.error) return { stopped: `restack failed: ${restack ? restack.error : 'agent died'}. Check that HEAD equals ${backup}.`, backup }

phase('Verify')
const verify = await agent(`Verify a history rewrite in the git repo in the current directory. Run exactly these and report; change nothing in the repo. ${SAFE}

1. same_tree: \`git diff --stat ${backup} HEAD\` prints nothing.
2. no_trailers: \`git log ${prep.merge_base}..HEAD --grep '^Decision:' --oneline\` prints nothing.
3. chunks: \`git log --reverse --format='%h %s' ${prep.merge_base}..HEAD\`.
4. clean: \`git status --porcelain\` is empty, and \`ls "$(git rev-parse --git-dir)"/v-todo "$(git rev-parse --git-dir)"/v-msg\` finds neither.
5. tests: ${prep.test_command ? `for each chunk sha, \`git archive <sha> | tar -x -C <new scratch dir outside the repo>\`, run \`${prep.test_command}\` there (Python with -B, 5-minute limit each), and report pass/fail per sha.` : 'no test command; report none.'}`, {
  ...SCRIPT,
  label: 'verify',
  phase: 'Verify',
  schema: {
    type: 'object',
    properties: {
      same_tree: { type: 'boolean' },
      no_trailers: { type: 'boolean' },
      clean: { type: 'boolean' },
      chunks: { type: 'array', items: { type: 'string' } },
      tests: { type: 'array', items: { type: 'object', properties: { sha: { type: 'string' }, passed: { type: 'boolean' }, note: { type: 'string' } }, required: ['sha', 'passed'] } },
      output: { type: 'string', description: 'anything unexpected, verbatim' },
    },
    required: ['same_tree', 'no_trailers', 'clean', 'chunks', 'tests'],
  },
})
const ok = verify && verify.same_tree && verify.no_trailers
if (!ok) return { stopped: `verify failed: the backup ${backup} (${snap.backup_sha}) is untouched; \`git reset --hard ${backup}\` restores the branch`, verify, restack }

phase('Record')
const map = snap.map.map(d => {
  const into = restack.chunks.filter(c => c.old.some(o => d.shas.some(s => s.startsWith(o) || o.startsWith(s))))
  return `${d.id} -> ${into.map(c => `${c.sha} ${c.title}`).join(', ') || 'no chunk'}`
})
if (map.length) {
  await agent(`In the repo in the current directory, run exactly this and report what it prints:

v-kb new journal "Finalized ${prep.branch}" --body - <<'EOF'
Finalized ${prep.branch} onto ${prep.base}; backup ${backup} (${snap.backup_sha}).
${map.map(m => `- ${m}`).join('\n')}
EOF`, { ...SCRIPT, label: 'journal', phase: 'Record' })
}

return {
  run: 2,
  backup,
  chunks: restack.chunks.map(c => `${c.sha} ${c.title}`),
  decision_map: map,
  verify: { same_tree: verify.same_tree, no_trailers: verify.no_trailers, clean: verify.clean, tests: verify.tests, output: verify.output },
  next: `Tell the user the branch is restacked, the backup is ${backup}, and they can delete it once merged. Report failing chunk tests, if any.`,
}
