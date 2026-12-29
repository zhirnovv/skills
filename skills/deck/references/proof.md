# Proof

A proof lets the user check a claim by looking, in under a minute. Make one for
a change they can see or whose effect they'd otherwise take on trust. Skip it
for small fixes and refactors, where the tests are enough.

Show the same thing before and after, produced the same way:

| What changed | Show |
|---|---|
| How something looks | A screenshot of each, same size, same data, same place |
| How something moves or responds | A recording under 20 seconds, of one action |
| What something prints or returns | A `before` code block, then an `after` one |
| Speed or size | The numbers in a table, with how they were measured |

1. Get the real "before" by running the old code in a temporary worktree of the
   base commit. If you can't, show only the after and say so. Never reconstruct it.
2. Capture outside the repo, with what the project has. Playwright saves
   screenshots and records webm with `recordVideo`. Use made-up data: no names,
   tokens or private paths in the picture.
3. Look at every capture before saving it. If the difference isn't obvious,
   crop to it.
4. Save it. `deck artifact proof` prints an example to adapt.

```sh
deck artifact proof NAME --commit HEAD --media before.png after.png demo.webm < page.md
```

```md
| Before | After |
| --- | --- |
| ![Three messages overlap](media/before.png) | ![They wait in line](media/after.png) |

![Sending five messages in a row](media/demo.webm)
```

Two pictures in a row become one the reader drags across, so take both at the
same size. Pictures of different shapes, or three in a row, stay side by side.

The title is the claim. Then say in one line whether it holds, show the
evidence, and end with what it doesn't cover. Leave out `--commit` when the
change isn't committed. Captions say what to look at.

Link it with `proof` on its item in the overview's `added`. When the code it
shows changes, capture it again or archive it. A stale proof is worse than none.
