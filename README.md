# coeval

[![CI](https://github.com/mark1russell7/coeval/actions/workflows/ci.yml/badge.svg)](https://github.com/mark1russell7/coeval/actions/workflows/ci.yml) [![site](https://img.shields.io/badge/site-live%20diagrams-2346c4)](https://mark1russell7.github.io/coeval/) [![license](https://img.shields.io/badge/license-MIT-2346c4)](./LICENSE)

coeval is a base for declarative languages. Each language keeps its programs as JSON documents. A document gets its meaning from a question, not from a definition: its kind names the evaluator, and a ladder finds it.

**[The site](https://mark1russell7.github.io/coeval/)** explains each idea with a live diagram. The diagrams use the model package of this repository, thus each answer comes from real code.

## Status

The kernel is on npm as `@mark1russell7/coeval`. Its API is not stable before version 1.0. Since version 0.2, each language evaluates through the kernel (decision D13). The plan is in [`docs/ROADMAP.md`](./docs/ROADMAP.md), the decisions are in [`docs/DECISIONS.md`](./docs/DECISIONS.md), and each rule has an ID in [`docs/SPEC.md`](./docs/SPEC.md). [`docs/SEMANTICS.md`](./docs/SEMANTICS.md) gives the same rules as a small calculus of inference rules.

## The model in seven rules

1. **A program is a document.** It is a value in an envelope: `{ "type": "add", "value": [2, 3] }`. The type names a kind.
2. **A question finds the meaning.** The answer comes from the own entry of the document, then from its kind, then from the default.
3. **An evaluator evaluates its parts, and does not look inside them.** Thus equal parts can replace each other.
4. **A context is the only door.** A term reaches outside itself through five roots: `self`, `names`, `world`, `event` and `caps`.
5. **Order has a meaning only for effects.** Pure work runs in any order that obeys its data. Effects keep their written order.
6. **A reference is a path from a root of the context.** Each step is a question to the thing that the path reached. A type is a path into the world.
7. **A language evaluates through the kernel.** The kernel compiles a document one time into a plan, checks it before a run, and evaluates the shared constructs. A language gives its operations and its own rules.

## Packages

| Package | Contents |
| --- | --- |
| [`@mark1russell7/coeval`](./packages/core) | The kernel: envelopes, the ladder, kind contracts, sealed parts, plans, the run side with capabilities, error values with a place, the static kit, the formula kit and a small standard world |
| [`@mark1russell7/coeval-syntax`](./packages/syntax) | The syntax kit with no dependencies: a parser and a printer from a profile, and the reader of GitHub expressions |
| [`@coeval/site`](./packages/site) | The site: a visual grammar where each concept has one glyph, a guide that adds glyphs one page at a time, and a playground. GitHub Pages serves it. |

## What the gates read

`Speed OK` reads the verdicts of two jobs. A case is slower only when two different CPU models read it as slower (D404). A run with one CPU model has no read, thus it holds nothing. Approximately one run in five has two jobs on one model.

The patch in `notes` cures that: the workflow then starts one more job on another model, with two more jobs at most. Until a person applies the patch, no such job starts.

A slower case has one of three results:

- On different arms, the case holds the merge, and `Speed OK` is red (D173).
- A record in `packages/core/bench/accepted` accepts the cost of a case on one head. `Speed OK` is then green, and it names the record.
- On equal arms, the reading is noise of the method. `Speed OK` is green, and it says "slower, report only" (D166).

A green `Speed OK` does not say that no case is slower. Many cases have no read, and `Speed OK` then says "no decision" with their number. When no case has a read, it gives a warning. The line `Speed gate (D163)` answers the stricter question "not slower by more than the margin". This line is report only, and the variable `GATE_MODE` of `bench.yml` changes that (D327).

The margins and the noise caps come from 6 jobs of 3 runs (`packages/core/bench/limits.json`). The noise cap of a family is 3 to 18 times its margin. Thus a noisy job still gives a verdict.

Pairs of jobs with equal built code show how often `Speed OK` is wrong. In 204 such pairs, the hold gave no false block, and the upper end of the 95 % interval is 1.9 %. The same pairs, with a cost on the recorded times of one arm, show the power. The hold finds a cost of 1.2 % in all cases in 80 % of the pairs. A cost in one case alone must be 3.6 %. These counts include the asked jobs, and they have no program that is really slower (D404).

The asked jobs start only when `notes/workflow-changes.patch` is in the workflow. Until then, two jobs on one CPU model hold nothing. In 80 % of the pairs, the hold then finds a cost of 4.3 % in all cases. For one case alone, no cost to 20 % reaches that level.

A crash, a short run, a missing arm or a case with different results turns `Speed OK` red, with the reason in its log. The job `verdict` writes its state, and an empty state is red.

Until K235 merged, a failure of the job `bench` or `verdict` left `Speed OK` green. So a past green `Speed OK` does not show that the bench ran.

Speed OK does not read a slowdown from a dependency, because both arms build with one install. A dependency update starts the bench, and this shows only that the bench still runs.

The measures at the head run on a change of the lock file, and each reads absolute values. `PLAN.LEAN` reads the memory size of a plan against its limit. The smallest dependency cost that these measures catch is not read.

## Commands

```sh
pnpm install
pnpm typecheck                       # the source and the tests of each package
pnpm test                            # the tests of each package
pnpm lint:ste                        # the writing rules
pnpm --filter @coeval/site dev       # the site, with the dev server of Astro
pnpm package add <name> --preset=ts  # make a new package
```

## Writing style

The prose of this repository follows ASD-STE100 Simplified Technical English (STE). STE is a style target. ASD does not certify this repository. The project glossary is in `ste.config.json`. Keep a local copy of the STE dictionary in `.ste/`, and do not commit it.

## Disclosure

An AI model (Claude, from Anthropic) wrote most of the text and the code of this repository, under the direction of the author. The STEMG of ASD-STE100 asks for this disclosure in its white paper on STE and artificial intelligence (June 2026).

## License

MIT. Refer to [`LICENSE`](./LICENSE).
