"""Deck was called vr until 0.26. Take over what it saved under that name.

Folders move to the new name and leave a link at the old one, and the lock
file gets both names, so an
older copy still installed elsewhere keeps reading, writing and locking the
same data. Drop this module and bin/vr once no such copy is left.
"""
import os
import sys

OLD_NOTES, NOTES = "refs/notes/vr", "refs/notes/deck"


def environment(env):
    """VR_NAME still works where DECK_NAME is unset."""
    for key in [k for k in env if k.startswith("VR_")]:
        env.setdefault("DECK_" + key[3:], env[key])


def adopt(old, new):
    """Return the folder new, moving old there first if only old exists.
    Safe when several processes try at once: a rename never replaces a
    folder with the link another one left. Files need lock_path's way."""
    if os.path.lexists(new) or not os.path.exists(old):
        return new
    try:
        if os.path.islink(old):  # the user keeps it elsewhere: point there too
            os.makedirs(os.path.dirname(new), exist_ok=True)
            os.symlink(os.path.realpath(old), new)
            return new
    except OSError:
        return new if os.path.lexists(new) else old
    try:
        os.makedirs(os.path.dirname(new), exist_ok=True)
        os.rename(old, new)
    except OSError:
        return new if os.path.lexists(new) else old
    try:
        os.symlink(new, old)
    except OSError:
        pass  # the data moved; only an older copy would miss it
    return new


def user_dir(kind):
    """~/.local/share/deck or ~/.local/state/deck."""
    base = os.path.expanduser("~/.local/" + kind)
    return adopt(os.path.join(base, "vr"), os.path.join(base, "deck"))


def lock_path(common):
    """One lock file under both names. A hard link leaves the old name alone
    and fails if the new one exists, so concurrent first uses can't clash."""
    old, new = os.path.join(common, "vr.lock"), os.path.join(common, "deck.lock")
    if not os.path.lexists(new):
        try:
            os.link(old, new)
        except (FileNotFoundError, FileExistsError):
            pass
        except OSError:
            return old  # no hard links here: keep sharing the old one
    return new


def data_dir(common):
    return adopt(os.path.join(common, "vr"), os.path.join(common, "deck"))


def notes(wt):
    """Bring notes under the old ref into the new one. The old ref stays."""
    from deck import gitx
    try:
        out = gitx.run(wt, ["for-each-ref", "--format=%(refname) %(objectname)", OLD_NOTES, NOTES])
        refs = dict(line.split() for line in out.splitlines())
        old, new = refs.get(OLD_NOTES), refs.get(NOTES)
        if not old or old == new:
            return
        if not new:
            gitx.run(wt, ["update-ref", NOTES, old, "0" * len(old)])
        elif not gitx.is_ancestor(wt, old, new):
            merge = ["notes", "--ref=" + NOTES, "merge", "-q", "-s", "union", OLD_NOTES]
            try:
                gitx.run(wt, merge)
            except gitx.GitError:  # Git may not know who the user is
                who = {f"GIT_{role}_{key}": value for role in ("AUTHOR", "COMMITTER")
                       for key, value in (("NAME", "Deck"), ("EMAIL", "deck@localhost"))}
                gitx.run(wt, merge, env=who)
    except (gitx.GitError, OSError) as e:
        sys.stderr.write(f"deck: could not bring over notes from {OLD_NOTES}: {e}\n")
