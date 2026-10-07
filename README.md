# v

Vasily's personal skills, as a verse plugin.
Every verse loads them as `v:<skill>`.

## Skills

| Skill | What it does |
|-------|--------------|
| — | — |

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
