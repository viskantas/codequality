#!/usr/bin/env node
// Code quality metrics per function for TypeScript, modelled on
// `baml codequality`. It only reports: it exits 0 whatever it finds.
//
// Run it from a project root:
//   codequality                       summary of the project
//   codequality --files               the files with the most complex functions
//   codequality --functions           the 10 most complex functions, worst first
//   codequality --functions --all --metrics nesting,cognitive src/app/qa
//   codequality --output-format json  every metric of every function
//   codequality --base origin/main    what changed against a git ref
//                                     (add --output-format markdown for a PR comment)

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ESLint } from "eslint";

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.join(TOOL_DIR, "eslint.config.mjs");
const ROOT = process.cwd();

const METRICS = ["cognitive", "cyclomatic", "nesting", "npath", "exits", "lines", "params"];
const FUNCTION_DEFAULT = ["cognitive", "cyclomatic", "nesting", "npath", "exits", "lines"];
const NOT_ADDITIVE = new Set(["nesting", "npath"]); // a sum of depths or path counts means nothing
const TOP = 10;

// What `--base` treats as a change worth a reviewer's attention: BAML's steps.
const BRANCH_STEP = 3n; // cognitive, cyclomatic
const DEPTH_STEP = 2n; // nesting, exits
const NPATH_STEP = 4n; // on top of doubling or halving
const COMPARED = ["cognitive", "cyclomatic", "npath", "nesting", "exits"];

const HELP = `Usage: codequality [paths...] [options]

Measures every function under the paths (default: src, else .) and prints the
worst first. Lower is simpler. It never fails: the numbers point at code worth
a second look, they aren't a score to lower.

Options:
  --files                 One row per file: each file's worst function per metric
  --functions             One row per function
  --metrics LIST          Metrics to show, comma-separated; rows sort by the first
                          (${METRICS.join(", ")})
  --all                   Show every row instead of the worst ${TOP}
  --base REF              Compare with a git ref: functions that got worse or better
  --output-format FORMAT  text (default), json, or markdown (with --base)
  -h, --help              Show this help

Metrics, as \`baml codequality\` defines them:
  cognitive   How hard the function is to follow: each branch or loop costs 1 plus
              its nesting depth (SonarSource 2017). Flatten nesting to lower it.
  cyclomatic  Decisions plus one: each if, loop, case past the first, catch, ?:,
              &&, ||, ?? and ?. (McCabe 1976).
  nesting     The most branches and loops open at once, callbacks included.
  npath       Distinct paths through the function, which is how many cases a test
              suite needs to cover them all (Nejmeh 1988). Branches in a row multiply;
              a branch that returns or throws ends its path instead.
  exits       Places the function can return: each return and throw, plus the end
              when a path reaches it.
  lines       Lines holding code.
  params      Declared parameters.

Callbacks inside a function are part of it, as lambdas are in BAML: their
branches count one level deeper, and they get no row of their own.`;

// --- measuring --------------------------------------------------------------

const eslint = new ESLint({ cwd: ROOT, overrideConfigFile: CONFIG, errorOnUnmatchedPattern: false });

/** Turns ESLint results into one record per function. */
function functionsOf(results) {
  const functions = [];
  for (const result of results) {
    const file = path.relative(ROOT, result.filePath).split(path.sep).join("/");
    const fatal = result.messages.find((m) => m.fatal);
    if (fatal) {
      console.error(`codequality: skipped ${file}:${fatal.line}: ${fatal.message}`);
      continue;
    }
    for (const m of result.messages) {
      if (m.ruleId !== "codequality/function-metrics") continue;
      const data = JSON.parse(m.message);
      functions.push({
        name: data.name,
        file,
        line: data.line,
        endLine: data.endLine,
        ...Object.fromEntries(METRICS.map((metric) => [metric, BigInt(data[metric])])),
      });
    }
  }
  return functions;
}

async function measure(patterns) {
  return functionsOf(await eslint.lintFiles(patterns));
}

async function measureText(text, file) {
  return functionsOf(await eslint.lintText(text, { filePath: path.resolve(ROOT, file) }));
}

// --- formatting -------------------------------------------------------------

/** As `baml codequality` writes numbers: 1,234 up to a million, then 2.7M. */
function count(n) {
  if (n < 1_000_000n) return n.toLocaleString("en-US");
  const units = [["T", 12], ["B", 9], ["M", 6]];
  for (const [suffix, exp] of units) {
    if (n >= 10n ** BigInt(exp) && exp <= 12 && n < 10n ** 15n) {
      const tenths = (n * 10n + 10n ** BigInt(exp) / 2n) / 10n ** BigInt(exp);
      return `${tenths / 10n}.${tenths % 10n}${suffix}`;
    }
  }
  return Number(n).toExponential(1);
}

function table(header, rows, numeric) {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) =>
    cells.map((c, i) => (numeric[i] ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("  ").trimEnd();
  return [line(header), ...rows.map(line)].join("\n");
}

const location = (f) => `${f.file}:${f.line}`;
const byWorst = (metric) => (a, b) => (a[metric] === b[metric] ? a.name.localeCompare(b.name) : a[metric] > b[metric] ? -1 : 1);
const max = (values) => values.reduce((m, v) => (v > m ? v : m), 0n);
const ratio = (num, den) => (den === 0n ? "-" : (Number((num * 10n) / den) / 10).toFixed(1));

function summaryView(functions, metrics) {
  const rows = metrics.map((m) => {
    const values = functions.map((f) => f[m]);
    const total = values.reduce((s, v) => s + v, 0n);
    const worst = [...functions].sort(byWorst(m))[0];
    return [
      m,
      NOT_ADDITIVE.has(m) ? "-" : count(total),
      ratio(total, BigInt(functions.length)),
      count(max(values)),
      worst?.name ?? "",
      worst ? location(worst) : "",
    ];
  });
  const files = new Set(functions.map((f) => f.file)).size;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return `${plural(functions.length, "function")} in ${plural(files, "file")}\n\n${table(
    ["", "total", "avg", "max", "worst", ""],
    rows,
    [false, true, true, true, false, false],
  )}`;
}

function fileView(functions, metrics, all) {
  const byFile = Map.groupBy(functions, (f) => f.file);
  const files = [...byFile].map(([file, fns]) => {
    const worst = Object.fromEntries(metrics.map((m) => [m, max(fns.map((f) => f[m]))]));
    const lines = BigInt(readFileSync(path.resolve(ROOT, file), "utf8").split("\n").filter((l) => l.trim()).length);
    return { file, ...worst, lines, name: file };
  });
  files.sort(byWorst(metrics[0]));
  const shown = all ? files : files.slice(0, TOP);
  const rows = shown.map((f) => [...metrics.map((m) => count(f[m])), f.file]);
  const more = files.length > shown.length ? `\n\n...and ${files.length - shown.length} more (--all shows every file)` : "";
  return table([...metrics, "file"], rows, [...metrics.map(() => true), false]) + more;
}

function functionView(functions, metrics, all) {
  const sorted = [...functions].sort(byWorst(metrics[0]));
  const shown = all ? sorted : sorted.slice(0, TOP);
  const rows = shown.map((f) => [...metrics.map((m) => count(f[m])), f.name, location(f)]);
  const more = sorted.length > shown.length ? `\n\n...and ${sorted.length - shown.length} more (--all shows every function)` : "";
  return table([...metrics, "function", "location"], rows, [...metrics.map(() => true), false, false]) + more;
}

function json(functions) {
  // JSON has no big integers; NPath past 2^53 becomes a string.
  const plain = (v) => (typeof v === "bigint" ? (v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString()) : v);
  return JSON.stringify(
    { functions: functions.map((f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, plain(v)]))) },
    null,
    2,
  );
}

// --- comparing with a git ref -------------------------------------------------

function git(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 });
}

function significant(metric, before, after) {
  const smaller = before < after ? before : after;
  const larger = before < after ? after : before;
  const step = larger - smaller;
  if (metric === "npath") return larger >= smaller * 2n && step >= NPATH_STEP;
  if (metric === "nesting" || metric === "exits") return step >= DEPTH_STEP;
  return step >= BRANCH_STEP;
}

async function compare(ref, paths) {
  const prefix = git("rev-parse", "--show-prefix").trim();
  const changed = [
    ...git("diff", "--name-only", "--relative", ref, "--", ...paths).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard", "--", ...paths).split("\n"),
  ].filter((f) => /\.tsx?$/.test(f) && existsSync(path.resolve(ROOT, f)));
  const files = [...new Set(changed)];
  const head = await measure(files);
  const measured = new Set(head.map((f) => f.file));
  const base = [];
  for (const file of measured) {
    let text;
    try {
      text = git("show", `${ref}:${prefix}${file}`);
    } catch {
      continue; // new file
    }
    base.push(...(await measureText(text, file)));
  }
  const key = (f) => `${f.file}\0${f.name}`;
  const baseByKey = new Map(base.map((f) => [key(f), f]));
  const headKeys = new Set(head.map(key));
  const changes = [];
  const added = [];
  for (const after of head) {
    const before = baseByKey.get(key(after));
    if (!before) {
      added.push(after);
      continue;
    }
    const moved = COMPARED.filter((m) => before[m] !== after[m]).map((m) => ({ metric: m, before: before[m], after: after[m] }));
    if (!moved.length) continue;
    const worse = moved.some((c) => c.after > c.before);
    const largest = Math.max(
      ...moved.map((c) => {
        const [num, den] = worse ? [c.after, c.before] : [c.before, c.after];
        return Number(num) / Math.max(Number(den), 1);
      }),
    );
    changes.push({ fn: after, moved, worse, largest, significant: moved.some((c) => significant(c.metric, c.before, c.after)) });
  }
  const removed = base.filter((f) => !headKeys.has(key(f))).length;
  changes.sort((a, b) => Number(b.worse) - Number(a.worse) || b.largest - a.largest || key(a.fn).localeCompare(key(b.fn)));
  added.sort(byWorst("cognitive"));
  return { files: measured.size, changes, added, removed };
}

function compareView({ files, changes, added, removed }, markdown) {
  const worse = changes.filter((c) => c.worse).length;
  const better = changes.length - worse;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const headline = changes.length || added.length || removed
    ? `${plural(worse, "function")} got more complex, ${better} simpler; ${added.length} new, ${removed} removed (${plural(files, "changed file")}).`
    : "No function changed complexity.";
  const rows = changes.filter((c) => c.significant);
  const describe = (c) =>
    `${c.worse ? "Worse" : "Better"}: ${c.moved.map((m) => `${m.metric} ${count(m.before)} → ${count(m.after)}`).join(", ")}`;
  const newRows = added.filter((f) => f.cognitive >= BRANCH_STEP).slice(0, TOP);
  if (markdown) {
    const out = [`**${headline}**`];
    if (rows.length) {
      out.push(["| Function | What changed |", "| --- | --- |", ...rows.map((c) => `| \`${c.fn.name}\` (${location(c.fn)}) | ${describe(c).replace(/^(\w+)/, "**$1**")} |`)].join("\n"));
    }
    if (newRows.length) {
      out.push(["New functions, most complex first:", "", "| Function | cognitive | cyclomatic | nesting |", "| --- | ---: | ---: | ---: |",
        ...newRows.map((f) => `| \`${f.name}\` (${location(f)}) | ${count(f.cognitive)} | ${count(f.cyclomatic)} | ${count(f.nesting)} |`)].join("\n"));
    }
    out.push("<sub>Report only. Lower is simpler; the numbers point at code worth a second look.</sub>");
    return out.join("\n\n");
  }
  const out = [headline];
  if (rows.length) out.push(rows.map((c) => `  ${describe(c)}  ${c.fn.name}  ${location(c.fn)}`).join("\n"));
  if (newRows.length) out.push(["New functions, most complex first:", ...newRows.map((f) => `  cognitive ${count(f.cognitive)}, nesting ${count(f.nesting)}  ${f.name}  ${location(f)}`)].join("\n"));
  return out.join("\n\n");
}

// --- main ---------------------------------------------------------------------

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      files: { type: "boolean" },
      functions: { type: "boolean" },
      metrics: { type: "string" },
      all: { type: "boolean" },
      base: { type: "string" },
      "output-format": { type: "string", default: "text" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);
  const format = values["output-format"];
  if (!["text", "json", "markdown"].includes(format)) throw new Error(`unknown --output-format ${format}`);
  if (values.files && values.functions) throw new Error("--files and --functions don't go together");
  const metrics = values.metrics?.split(",").map((m) => m.trim()) ?? FUNCTION_DEFAULT;
  const unknown = metrics.filter((m) => !METRICS.includes(m));
  if (unknown.length) throw new Error(`unknown metric ${unknown.join(", ")}; pick from ${METRICS.join(", ")}`);
  const paths = positionals.length ? positionals : [existsSync(path.join(ROOT, "src")) ? "src" : "."];

  if (values.base) {
    const comparison = await compare(values.base, paths);
    return console.log(format === "json" ? JSON.stringify(comparison, (k, v) => (typeof v === "bigint" ? Number(v) : v), 2) : compareView(comparison, format === "markdown"));
  }
  const functions = await measure(paths);
  if (!functions.length) return console.log(`no functions found in ${paths.join(", ")}`);
  if (format === "json") return console.log(json(functions));
  if (values.functions) return console.log(functionView(functions, metrics, values.all));
  if (values.files) return console.log(fileView(functions, metrics, values.all));
  console.log(summaryView(functions, metrics));
}

main().catch((error) => {
  console.error(`codequality: ${error.message}`);
  process.exitCode = 2; // a usage error, not a finding: findings never fail
});
