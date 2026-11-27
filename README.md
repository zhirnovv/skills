# v

Vasily's personal skills, as a verse plugin.
Every verse loads them as `v:<skill>`.

## Skills

| Skill | What it does |
|-------|--------------|
| `blast-radius` | Finds what a change breaks somewhere else (current diff or latest commits by default) and proves the one fact its safety rests on by running code. |
| `grill` | Interviews you in rounds about a plan, decision or idea, with a recommended answer per question, until nothing is left assumed. |
| `overview` | Draws a one-screen map of a module: parts, callers in (counted by `scripts/overview-facts`), what it uses, unused code (`✗`, or `✗?` when only named in a string) and where blast radius meets churn. Diagram plus three lines; an interactive page from `artifact.html` on request. |
| `narrow-down` | Looks closely at one function, type or file: dependencies both ways, a walk by line range, each assumption with what makes it true (or "nothing found"), why each odd choice was made (quoted from git), sharp edges. An annotated-listing page from `artifact.html` on request. |
| `trace` | Follows one concrete input through the code to its effect, hop by hop with file:line, and runs it to prove the path. |
| `contract` | Lists what a mechanism promises and relies on, marks the rules held only by convention, and tries to break the ones that matter. |
| `precedent` | Finds how this codebase already builds that kind of thing, checks the examples are alive and current, and picks one to copy. |
| `fence` | Recovers from git history, PRs and issues why code is the way it is, and tests whether the reason still holds. |
| `prior-art` | Researches how real systems elsewhere solved the same problem, from primary sources, including one idea from another field, and fits them to this codebase. |
| `project` | Starts or promotes a project (`project/` in the repo) and rewords inbox material into linked notes. |
| `knowledge` | Writes or widens the repo's committed `knowledge/` notes, after checking for duplicates. |
| `decide` | Records a project decision with its basis and rejected options; commits carry `Decision: D-NNN`. |
| `drift` | Records a change of course as a new decision superseding the old one. |
| `finalize` | Promotes lasting decisions to knowledge, restacks the branch into deployable chunks, strips trailers, proves the tree is unchanged. |

Research skills share `references/how-sure.md` (the proof ladder);
`fence` and `narrow-down` share `references/history.md` (line to commit). They read
the project folder (`references/project.md`), filing a research note only
when asked.

## Notes and `v-kb`

`knowledge/` (committed) and `project/` (gitignored) hold markdown notes
with typed links; `references/kb.md` has the format. `bin/v-kb` is on
PATH wherever the plugin loads: `index`, `show`, `trace`, `backlinks`,
`find`, `new`, `start`, `commits`, `stale`, `check`, `rename`. It needs
Python 3, standard library only.

## Agents

| Agent | What it does |
|-------|--------------|
| `fact-check` | Re-checks every claim in a research note from its sources, with none of the writer's context, and returns a verdict per claim. |

## Workflows

Run by name (`run the v:kickoff workflow`). Each runs skills in subagents
and ends with one agent merging their output into one list; deterministic
steps (git, `v-kb`, tests) run on a small model.
A workflow must not share a skill's name: it hides the skill, even from
its own agents.

| Workflow | What it does |
|----------|--------------|
| `kickoff` | Starts a project from dropped-in material: processes the inbox, researches 2–3 non-overlapping questions in parallel, fact-checks and corrects each note, and returns open questions split into yours-to-decide and needs-digging. |
| `review-gate` | Before merge, read-only: blast radius per decision checked against what the decision says, stale and new knowledge, tests at HEAD, merged into one ranked list with an action per item. |
| `finalize-branch` | Two runs. First proposes knowledge to promote and a restack plan, changing nothing. Second, with the approved plan: backup branch, restack, strip trailers, independent verify (same tree, no trailers, tests per chunk), journal map. |

## Install

On the Mac:

```sh
git clone ssh://git@gitea.corp.edstem.org:39670/vasily/skills.git ~/.verse/plugins/v
```

verse mounts it at `/opt/verse/plugins/v` and loads it in every verse
container started after that.

## Update

```sh
git -C ~/.verse/plugins/v pull
```

New sessions pick up the changes; run `/reload-plugins` in a running one.

## Developing

Skills are written and tested in the `skills` verse; `CLAUDE.md` describes
the workflow.
