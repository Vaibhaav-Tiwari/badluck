# Changelog

Versions follow [semantic versioning](https://semver.org). Before 1.0, a minor version may break things.
Trace hashes may change with any version; plans are meant to keep working.

## 0.1.0 (not released yet)

The first version.

- **Engine**: runs a distributed system in one process, with a simulated network, clocks and disks.
  Everything that is up to chance is in a plan, and the same plan gives the same trace in Node, Bun and
  browsers. Faults: crashes with three ways to lose data, pauses, partitions, clock errors, and lost,
  late and duplicated messages.
- **Checks**: invariants, conditions at the end, and linearizability with ready-made models.
- **Search**, random or guided by the states that were seen, and **shrinking** to a plan of which every
  single part is needed.
- **Explanations** of what led to a violation, and **what-if** runs.
- **Command line**: `run`, `replay`, `shrink`, `museum`, `init`.
- **Museum**: twelve documented bugs, broken and fixed.
- **Website**: a debugger, a playground, links that carry a run, and the museum.
