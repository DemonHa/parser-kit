# @parser-kit/prisma

A typed [Prisma Schema Language](https://www.prisma.io/docs/orm/prisma-schema) parser built on
[`@parser-kit/core`](../core), checked against Prisma's own schema engine.

**Work in progress, not published.** The package is private until its first release. So far it holds the scaffold and
the oracle its parser will be held to: Prisma's engine as WASM (the versions Prisma 6.19.3 and 7.10.1 ship), a corpus of
real-world and Prisma-authored schemas, and the harness around them. See [`AGENTS.md`](AGENTS.md) for the layout and
the rules, and `CONTRIBUTING.md`'s "Prisma oracle" at the repository root for the oracle.
