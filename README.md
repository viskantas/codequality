# codequality

Code quality metrics for every TypeScript function (`.ts` and `.tsx`; tests and `.d.ts` skipped), modelled on
[`baml codequality`](https://boundaryml.com/blog/teaching-agents-to-write-maintainable-code).
It only reports: it exits 0 whatever it finds. The numbers point at code worth
a second look. They aren't a score to lower.

It brings its own ESLint 9 and typescript-eslint, so it works next to any
project's ESLint setup and doesn't touch it. The metrics come from one ESLint
rule, `function-metrics.mjs`, a port of BAML's metrics crate
(`baml_language/crates/baml_compiler2_metrics`).

## Install

Needs Node 22 or later. Add it to a project as a dev dependency:

```sh
npm i -D github:viskantas/codequality#latest
```

and a script to `package.json`:

```json
"quality": "codequality"
```

`#latest` follows each release when you run `npm update codequality`; until
then the lockfile keeps the version you installed. Use `#v0.1.0` to stay on a
release.

## Use

Run it from a project root (it measures `src/`, or `.` without one):

```sh
npm run quality                                  # project summary
npm run quality -- --functions                   # 10 most complex functions
npm run quality -- --files                       # files with the most complex functions
npm run quality -- --functions --all --metrics nesting,cognitive src/app/qa
npm run quality -- --output-format json
npm run quality -- --base origin/main            # what changed
npm run quality -- --base origin/main --output-format markdown  # as a PR comment
```

## On pull requests

This repository is also a GitHub Action that measures the changed files
against the base branch and keeps one comment on the pull request up to date.
It never fails on what it finds. Copy [`codequality.yml`](codequality.yml)
into the project's `.github/workflows/`, or add the step yourself:

```yaml
permissions:
  contents: read
  pull-requests: write
steps:
  - uses: actions/checkout@v5
    with:
      fetch-depth: 0
  - uses: viskantas/codequality@latest
```

Inputs: `base` (default: the pull request's base branch), `paths`, and
`working-directory`. The report also goes to the job summary.

## Releases

Each release gets a tag (`v0.1.0`) and moves the `latest` branch to it.
`latest` is a branch, not a tag, so a release is an ordinary push.

`--help` explains each metric.

## Metrics

As `baml codequality` defines them. Lower is simpler.

| Metric | Meaning |
| --- | --- |
| cognitive | How hard the function is to follow: +1 plus the nesting depth for each `if`, loop, `switch`, `catch` and `?:`; +1 for each `else` / `else if`, each run of `&&` / `\|\|`, each labelled `break` / `continue`, and recursion |
| cyclomatic | 1 + each `if` and `else if`, loop, `case` past the first, `catch`, `?:`, `&&`, `\|\|`, `??` and `?.` |
| nesting | The most branches and loops open at once, callbacks included |
| npath | Distinct paths through the function; branches in a row multiply, but a branch that returns or throws ends its path |
| exits | Each `return` and `throw`, plus the end when a path reaches it |
| lines | Lines holding code |
| params | Declared parameters |

**Callbacks are part of the function they're written in**, as lambdas are in
BAML. A `subscribe(() => ...)` inside `ngOnInit` gets no row of its own: its
branches count toward `ngOnInit`, one nesting level deeper; its `return`s
aren't `ngOnInit`'s exits; and to NPath it is one path. Functions outside any
function get a row each: methods, top-level functions, and module-level
callbacks such as `selectX = createSelector(() => ...)`.

**Where it differs from BAML**, because TypeScript isn't BAML:

- `?:` counts like an `if` without the `else` increment (BAML has no ternary).
- NPath ends a path at `return` and `throw`; BAML multiplies them like any branch.
- Exits count the end only when a path reaches it; BAML always adds 1, which
  in TypeScript would count `return x;` at the end twice.
- Recursion counts direct self-calls only; BAML finds any cycle in the call graph.

In `--base`, a function is matched by file and name, and a change is listed
when it moves by BAML's steps: cognitive or cyclomatic by 3, nesting or exits by
2, NPath at least doubling and by 4.

## Files

- `codequality.mjs`: the command
- `eslint.config.mjs`: the report-only ESLint config
- `function-metrics.mjs`: the ESLint rule that measures every function
- `CLAUDE.md.snippet`: the paragraph to give agents
- `action.yml`: the GitHub Action
- `codequality.yml`: an example workflow that uses it

## Credits

The metric definitions, the `--base` thresholds and the agent paragraph are
adapted from [BAML](https://github.com/BoundaryML/baml) by BoundaryML
(Apache-2.0). See [NOTICE](NOTICE) for details. This project is not affiliated
with BoundaryML.

## License

[Apache-2.0](LICENSE)
