# Security

Please report vulnerabilities privately, through
[GitHub's advisory form](https://github.com/Vaibhaav-Tiwari/ambitious_project/security/advisories/new),
and not in a public issue. Only the latest version gets fixes.

## What to expect of badluck

**The library and the command line run your code with your rights.** The simulation is not a sandbox. It
notices calls such as `Date.now()` or `fetch` in order to keep runs repeatable, not to keep anybody out.
Do not run a scenario, or replay a case that refers to one, that you would not run with `node`.

**The website runs other people's code**, since a link can carry a program. Such code

- does not run until the visitor asks for it;
- runs in a worker, inside an iframe with an opaque origin and a policy that forbids network access;
- is stopped when it makes no progress for six seconds, or when the visitor stops it.

What it sends back is parsed and shown as text. A way for a link or a case file to reach the page, its
storage or the network is a vulnerability. Code that only wastes the visitor's memory until its own tab
fails is a known limit: browsers offer no way to bound it.

**Case files** hold the messages, files and logs of your simulated system. The website reads them in the
browser and sends them nowhere. There is no telemetry anywhere.
