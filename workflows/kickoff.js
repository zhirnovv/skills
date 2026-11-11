export const meta = {
  name: 'kickoff',
  description: 'Start a project from dropped-in material: sort the inbox, research 2-3 disjoint questions in parallel, fact-check each note, and return one list of open questions',
  whenToUse: 'The first hour of a project in this repo: material is in project/ (or project/inbox/) and the user wants it sorted, researched and turned into a list of what to decide. Args: the goal as a string (optional when project/README.md exists), or {goal, questions: 2-3 research questions, factCheck: false}.',
  phases: [
    { title: 'Inbox', detail: 'v:project: start or open the project, process the inbox, pick disjoint research questions' },
    { title: 'Research', detail: 'one research skill per question, filed as a note, then v:fact-check and a correction' },
    { title: 'Questions', detail: 'one deduplicated list: yours to decide, needs digging' },
  ],
}

const opts = typeof args === 'string' ? { goal: args } : (args || {})
const factCheck = opts.factCheck !== false

const SAFE = `Rules for this run (other agents work in the same checkout at the same time):
- Never git stash, switch branches, commit, or change git state. To run an older commit: git archive <sha> | tar -x -C <scratch dir>.
- Run Python with -B. Put scratch files outside the repo.
- Never edit or delete files in project/inbox/.`

phase('Inbox')
const ROUTES = ['v:trace', 'v:contract', 'v:precedent', 'v:fence', 'v:prior-art']
const inbox = await agent(`You are the first step of a project kickoff in the git repo in the current directory.

1. Run \`v-kb index\`. If there is no project/README.md, start one: ${opts.goal ? `the goal is "${opts.goal}".` : 'take the goal from the material in project/; if there is none, stop and return an empty questions list with error set.'}
2. Use the v:project skill (Skill tool) to process the inbox: move loose files in project/ into project/inbox/, then reword every unprocessed inbox file into README.md and notes, as the skill says. Don't investigate the code yet.
3. ${opts.questions ? `The user chose these research questions; return them with a skill each: ${JSON.stringify(opts.questions)}.` : 'Pick 2 or 3 research questions this project needs answered from the code or the outside world before anyone can decide anything. They must not overlap: if one finding would answer two of them, merge them. Prefer the questions the inbox raises but can\'t settle.'}
   For each, pick the research skill that fits: ${ROUTES.join(', ')} (trace = how a value or request flows; contract = what an interface really promises; precedent = how this repo solved it before; fence = why existing code is the way it is; prior-art = how others outside solved it).

${SAFE}`, {
  label: 'inbox',
  phase: 'Inbox',
  schema: {
    type: 'object',
    properties: {
      error: { type: 'string', description: 'set only if the run could not start' },
      goal: { type: 'string' },
      notes: { type: 'array', items: { type: 'string' }, description: 'notes created or changed, one line each' },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            skill: { type: 'string', enum: ROUTES },
            why: { type: 'string' },
          },
          required: ['question', 'skill', 'why'],
        },
      },
    },
    required: ['notes', 'questions'],
  },
})

if (!inbox || inbox.error || !inbox.questions.length) {
  return { stopped: inbox ? (inbox.error || 'no research questions') : 'inbox agent failed', inbox }
}
const questions = inbox.questions.slice(0, 3)
if (inbox.questions.length > 3) log(`Dropped ${inbox.questions.length - 3} extra research question(s): ${inbox.questions.slice(3).map(q => q.question).join(' | ')}`)

const VERDICT = {
  type: 'object',
  properties: {
    wrong: { type: 'array', items: { type: 'object', properties: { claim: { type: 'string' }, truth: { type: 'string' }, evidence: { type: 'string' } }, required: ['claim', 'truth', 'evidence'] } },
    weaker: { type: 'array', items: { type: 'object', properties: { claim: { type: 'string' }, truth: { type: 'string' }, evidence: { type: 'string' } }, required: ['claim', 'truth', 'evidence'] } },
    holds: { type: 'integer' },
    cant_check: { type: 'integer' },
    safe_to_build_on: { type: 'boolean' },
  },
  required: ['wrong', 'weaker', 'holds', 'safe_to_build_on'],
}

const research = await pipeline(
  questions,
  (q, _, i) => agent(`Answer one research question for the project in this repo, and file the answer as a research note.

Your question: ${q.question}
Use the ${q.skill} skill (Skill tool) and follow it, including the project.md reference it points to. Filing is asked for: when done, file the answer as one research note the way project.md describes (\`v-kb new research\` with based-on and checked).

Other agents are answering these at the same time; don't answer them, and if their notes appear before you file, link the ones you build on in based-on:
${questions.filter((_, j) => j !== i).map(o => `- ${o.question}`).join('\n') || '- (none)'}

${SAFE}

Return the note's ID (as v-kb prints it) and its headline finding in one sentence.`, {
    label: `research:${q.skill}`,
    phase: 'Research',
    schema: { type: 'object', properties: { note: { type: 'string' }, headline: { type: 'string' } }, required: ['note', 'headline'] },
  }),
  (note) => !factCheck ? { note } : agent(`Fact-check the research note \`${note.note}\` in the project in this repo (read it with \`v-kb show ${note.note}\`; the code is the repo itself). ${SAFE}`, {
    label: `fact-check`,
    phase: 'Research',
    agentType: 'v:fact-check',
    schema: VERDICT,
  }).then(v => ({ note, verdict: v })),
  (r) => {
    const v = r.verdict
    if (!v || (!v.wrong.length && !v.weaker.length)) return { ...r, corrected: false }
    return agent(`An independent fact-check found problems in the research note \`${r.note.note}\` (read it with \`v-kb show\`; edit the file it names).

Wrong claims:
${v.wrong.map(c => `- ${c.claim} -> actually: ${c.truth} (evidence: ${c.evidence})`).join('\n') || '- none'}
Claims stated more strongly than the source supports:
${v.weaker.map(c => `- ${c.claim} -> supported: ${c.truth} (evidence: ${c.evidence})`).join('\n') || '- none'}

Correct the note in place: fix each claim in the body, then add a section at the end, \`## Fact-check\`, listing what changed and why, one line per claim. Change nothing else. ${SAFE}

Return one line per change.`, { label: 'correct', phase: 'Research' }).then(c => ({ ...r, corrected: true, changes: c }))
  },
)

phase('Questions')
const done = research.filter(Boolean)
const merged = await agent(`Research for the project in this repo is done. Read project/README.md, every note in \`v-kb index\` (\`v-kb show <id>\`), and the inbox files they link to. Write nothing.

Fact-check results:
${done.map(r => `- ${r.note.note}: ${r.verdict ? `${r.verdict.wrong.length} wrong, ${r.verdict.weaker.length} overstated, ${r.verdict.holds} hold${r.corrected ? '; the note was corrected' : ''}` : 'not fact-checked'}`).join('\n')}

Return one deduplicated list of open questions, as markdown with two headings:
- **Yours to decide**: choices only the user can make; each with the options the notes give and a one-line recommendation if the notes support one.
- **Needs digging**: facts nobody has established yet; each with the research skill that would settle it.
Each item cites the notes or inbox files that raise it as [[id]]. When several notes raise the same question, it is one item citing all of them. End with **Gaps**: anything the goal implies that no note or inbox file touches.`, { label: 'merge', phase: 'Questions' })

return {
  goal: inbox.goal,
  inbox_notes: inbox.notes,
  research: done.map(r => ({ note: r.note.note, headline: r.note.headline, fact_check: r.verdict ? { wrong: r.verdict.wrong.length, weaker: r.verdict.weaker.length, holds: r.verdict.holds, safe: r.verdict.safe_to_build_on } : null, corrected: !!r.corrected })),
  open_questions: merged,
  next: 'Show the open questions. Offer v:grill on "Yours to decide"; don\'t start it unasked. Nothing was committed (project/ is gitignored).',
}
