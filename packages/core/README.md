# badluck

Deterministic simulation testing for distributed systems in TypeScript. Write servers against an injected
`Env`; badluck runs them on a simulated network, disk and clock, searches for a run that breaks your
rules, and shrinks it to the few events that matter.

```ts
import { check } from "badluck";
import { test } from "node:test";
import { scenario } from "./my.scenario.ts";

test("survives bad luck", () => check(scenario, { runs: 500 }));
```

`npx badluck init`, from [`@badluck/cli`](https://www.npmjs.com/package/@badluck/cli), writes a scenario to
start from. Finding no violation is not a proof.

[Introduction](https://github.com/Vaibhaav-Tiwari/ambitious_project#readme) ·
[What a run does](https://github.com/Vaibhaav-Tiwari/ambitious_project/blob/main/docs/engine.md) ·
[Checking](https://github.com/Vaibhaav-Tiwari/ambitious_project/blob/main/docs/checking.md)
