# The badluck film

A 75 second film about one real failure, drawn by code from a real badluck trace.

```sh
pnpm install
pnpm --filter @badluck/film film            # video/out/badluck.mp4, 1920x1080, 60 fps
pnpm --filter @badluck/film film --draft    # half the size, 20 fps
pnpm --filter @badluck/film dev             # play it in a browser, frame by frame
pnpm --filter @badluck/film frames 58.9 64  # single frames, at these beats
pnpm --filter @badluck/film palette         # contrast and colour blindness
pnpm --filter @badluck/film hero            # the loop at the top of the README, docs/hero.gif
pnpm --filter @badluck/film site            # the README's pictures of the published website
```

It needs `ffmpeg` with libx264 on the PATH, and the Chromium of Playwright
(`pnpm --filter @badluck/film exec playwright install chromium`). Rendering takes about a minute.
Nothing is downloaded or uploaded while it renders. The rendered film is not kept in git.

`URL_ON_END_CARD` in `src/config.ts` is the address on the end card. `null` leaves it out.

## What is real

- `src/runs.ts` runs `badluck` while the film is made: a search with seed 3 that breaks on run 13,
  the shrinking of that run from 36 parts to 3, and the same run without the freeze. It refuses to
  make a film if any of that stops being true.
- **The seed was chosen.** Among the first 24 seeds, 3 gives a failure that is easy to follow, and
  thirteen is a good number for bad luck. Other seeds need more or fewer runs.
- Every message that flies is a message in the trace, and lands in the order of the trace. Time is
  stretched, differently in different places, and the servers get faces. Pictures stand for the
  items: the bird is `item1`.
- The old copy lands _before_ Bob is told that his bird is saved. That is what the trace says,
  so that is the order of the film.
- `scripts/capture.ts` photographs the real website with the same run. Stickers and the green
  line are drawn on top.

## What makes such a film alive

Notes from looking at _The Dot and the Line_ (1965), Ordinary Folk's "Mainframe" and "Signals,
Patterns, Waves", and at typical generated launch clips.

| Alive                                                          | Dead                               |
| -------------------------------------------------------------- | ---------------------------------- |
| The whole screen changes colour when something happens         | One accent colour on beige or navy |
| Shapes act: they crouch before a throw, and look where it goes | Cards drift in, all with one ease  |
| Close, wide, tiny, huge                                        | Every title centred at one size    |
| It stops moving when it matters                                | Everything always floats           |
| One story with somebody in it                                  | A list of features                 |

## Colour

|                      | Means                                                                           |
| -------------------- | ------------------------------------------------------------------------------- |
| marigold             | an ordinary day                                                                 |
| sky, falling to dusk | somebody is asleep and time runs out                                            |
| violet               | two servers believe they are alone                                              |
| red                  | misfortune: the nightcap, the delays, the loss. Not on screen before it strikes |
| lime                 | taking apart                                                                    |
| green                | it did not happen                                                               |

Alice is blue and Bob is green, and they also differ in shape. Red against some of the grounds is
below 3:1, so nothing is told by red alone: the freeze is a nightcap, and what is lost falls.

## Sound

`src/score.ts` writes the music from the trace, and `src/synth.ts` plays it, without samples.

- Each place has a pitch and a side, and sounds when a message reaches it, on the sixteenths of 109
  beats a minute.
- The bass is the heartbeat of whoever holds the key. A frozen holder is a missing beat. A server
  with a dead key plays a semitone off.
- The loss is a thud and then silence, except for what Bob is told.
- The same run again is the same music again. The shrinker plays one note for each part that is
  left, up to 18: a cloud, and in the end three.

The film also works without sound.

## Licences

The code is MIT, like the rest. [Besley](https://github.com/indestructible-type/Besley) and
[Archivo](https://github.com/Omnibus-Type/Archivo) are under the SIL Open Font License. The film is
plain canvas, rendered with the Playwright the repository already has, and not Remotion, whose
licence asks larger companies to pay. No stock footage, images, sounds or generated voices.
