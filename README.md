# v

Vasily's personal skills, as a verse plugin.
Every verse loads them as `v:<skill>`.

## Skills

| Skill | What it does |
|-------|--------------|
| `blast-radius` | Finds what a change breaks somewhere else (current diff or latest commits by default) and proves the one fact its safety rests on by running code. |
| `grill` | Interviews you in rounds about a plan, decision or idea, with a recommended answer per question, until nothing is left assumed. |
| `trace` | Follows one concrete input through the code to its effect, hop by hop with file:line, and runs it to prove the path. |
| `contract` | Lists what a mechanism promises and relies on, marks the rules held only by convention, and tries to break the ones that matter. |
| `precedent` | Finds how this codebase already builds that kind of thing, checks the examples are alive and current, and picks one to copy. |
| `fence` | Recovers from git history, PRs and issues why code is the way it is, and tests whether the reason still holds. |
| `prior-art` | Researches how real systems elsewhere solved the same problem, from primary sources, including one idea from another field, and fits them to this codebase. |

Research skills share `references/how-sure.md` (the proof ladder) and read,
never write, the active project folder (`references/project.md`).

## Agents

| Agent | What it does |
|-------|--------------|
| `fact-check` | Re-checks every claim in a research note from its sources, with none of the writer's context, and returns a verdict per claim. |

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
