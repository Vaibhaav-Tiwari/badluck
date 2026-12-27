# Contributing

Bug reports, exhibits and corrections are welcome. Say what you want to change in an issue before
you write a lot of code.

## Set up

Node 22.18 or later and [pnpm](https://pnpm.io) 12.

```sh
pnpm install
pnpm check        # types, lint, unit and property tests: about a minute and a half
pnpm test:e2e     # the website in Chromium, Firefox and WebKit
```

The browsers for the last one come from
`pnpm --filter @badluck/web exec playwright install chromium firefox webkit`.

`pnpm --filter @badluck/web dev` serves the website while you work on it; what is on `main` is at
<https://vaibhaav-tiwari.github.io/badluck/>. Packages import each other's sources, so nothing has to
be built first. [docs/architecture.md](docs/architecture.md) says where things are.

## What to keep in mind

- **The engine must stay deterministic**, and give the same hash in every JavaScript engine. No clock,
  no `Math.random()`, no iteration order that depends on anything but the plan.
- **Never claim more than was checked.** "No violation found in 1000 runs", not "correct". If something
  could not be decided, say so. The words "verified" and "proven" are for what was.
- **A fix comes with a test that fails without it.** Try that: undo the fix and watch it fail. Do not
  loosen an assertion to make a test pass.
- **No runtime dependencies in `packages/core`.** Elsewhere, few.
- Write short, plain sentences, in code comments too. Say what is surprising, not what the line does.
- Commits look like `fix(core): what changed`.

## Slower checks

| Command                                   | What it does                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| `pnpm soak`                               | 20,000 random plans for each version of each exhibit                    |
| `pnpm --filter @badluck/cli bench:search` | Compares guided with random search and writes `benchmarks/search.json`  |
| `pnpm bench`                              | Events per second                                                       |
| `pnpm --filter @badluck/web fuzz`         | Explores the debugger at random and checks its properties, for a minute |

## Adding an exhibit

See [packages/museum/README.md](packages/museum/README.md). A primary source that you have read is
required.

## Releasing

Packages are packed by pnpm, which replaces the links between them by versions, and published by npm:

```sh
pnpm check && pnpm test:e2e
pnpm tarballs                                     # builds and packs into tarballs/
npm publish --dry-run ./tarballs/badluck-0.1.0.tgz
```

Publish `badluck` first, then `@badluck/museum`, then `@badluck/cli`. The `./` matters: without it npm
takes the path for a repository on GitHub. `npm publish` inside a package refuses to work, on purpose.
