#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { loadOpenApi } from './openapi-loader.mjs';
import { parseTypeScript } from './ts-parser.mjs';
import { diffOpenApi, diffOpenApiToTs } from './diff.mjs';

const HELP = `api-drift-guard - deterministic OpenAPI / TypeScript contract drift scanner

Usage:
  node scripts/scan.mjs --baseline old.yaml --current new.yaml [options]
  node scripts/scan.mjs --openapi spec.yaml --ts types.ts [--map mapping.json] [options]

Options:
  --map <file.json>         Map OpenAPI schema name to TypeScript declaration name.
  --json-out <file>         Write JSON report to an existing directory path.
  --summary-out <file>      Write plain-text summary to an existing directory path.
  --fail-on <threshold>     breaking (default) | warning | info | never
  --help                    Show this help.

Exit codes:
  0  Scan completed with no findings at or above --fail-on threshold.
  1  Scan completed with findings at or above --fail-on threshold.
  2  Usage error, unreadable file, or unsupported/invalid input syntax.

Output streams:
  stdout  Structured JSON report (machine-readable).
  stderr  Human-readable summary (or fatal error on exit code 2).
`;

function parseArgs(argv) {
  const opts = { failOn: 'breaking' };
  const valueFlags = new Map([
    ['--baseline', 'baseline'], ['--current', 'current'], ['--openapi', 'openapi'],
    ['--ts', 'ts'], ['--map', 'map'], ['--json-out', 'jsonOut'],
    ['--summary-out', 'summaryOut'], ['--fail-on', 'failOn'],
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (!valueFlags.has(arg)) throw new Error(`Unknown argument '${arg}'. Use --help for usage.`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for '${arg}'.`);
    opts[valueFlags.get(arg)] = value;
    i++;
  }
  if (!['breaking', 'warning', 'info', 'never'].includes(opts.failOn)) {
    throw new Error(`Invalid --fail-on '${opts.failOn}'; expected breaking, warning, info, or never.`);
  }
  return opts;
}

function readMapping(filePath) {
  let data;
  try {
    data = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read/parse --map file '${filePath}': ${error.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`--map must be a JSON object of OpenAPI schema name to TypeScript type name: ${filePath}`);
  }
  const normalized = {};
  for (const [key, value] of Object.entries(data).sort(([a], [b]) => a.localeCompare(b))) {
    if (!key || typeof value !== 'string' || !value) {
      throw new Error(`Invalid mapping entry '${key}': values must be non-empty strings.`);
    }
    normalized[key] = value;
  }
  return normalized;
}

export function formatSummary(report) {
  const { summary, coverage, findings } = report;
  const lines = [
    `API Drift Guard | overall risk: ${summary.overallRisk}`,
    `Mode: ${coverage.mode}`,
    `Counts: Breaking=${summary.counts.Breaking}, Warning=${summary.counts.Warning}, Info=${summary.counts.Info} (total ${summary.total})`,
    `Coverage: ${Object.entries(coverage).filter(([k]) => k !== 'mode').map(([k, v]) => `${k}=${v}`).join(', ')}`,
  ];
  const maxLines = 50;
  for (const f of findings.slice(0, maxLines)) {
    lines.push(`[${f.severity}] ${f.location} | ${f.code} | ${f.message}`);
  }
  if (findings.length > maxLines) {
    lines.push(`... ${findings.length - maxLines} additional findings omitted from summary; see JSON findings[].`);
  }
  if (findings.some((f) => f.code === 'UNVERIFIED_TYPE' || f.code === 'UNVERIFIED_CONSTRUCT')) {
    lines.push('Review required: UNVERIFIED_* findings indicate constructs the deterministic parser could not verify.');
  }
  return `${lines.join('\n')}\n`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP);
    return;
  }
  const specMode = Boolean(opts.baseline || opts.current);
  const tsMode = Boolean(opts.openapi || opts.ts);
  if (specMode && tsMode) {
    throw new Error('Choose one mode: (--baseline + --current) OR (--openapi + --ts). Do not mix flags.');
  }
  let result;
  let inputs;
  if (specMode) {
    if (!opts.baseline || !opts.current) throw new Error('OpenAPI mode requires both --baseline and --current.');
    if (opts.map) throw new Error('--map is only valid with (--openapi + --ts).');
    const baseSpec = loadOpenApi(opts.baseline);
    const curSpec = loadOpenApi(opts.current);
    result = diffOpenApi(baseSpec, curSpec);
    inputs = { baseline: opts.baseline, current: opts.current };
  } else if (tsMode) {
    if (!opts.openapi || !opts.ts) throw new Error('TypeScript mode requires both --openapi and --ts.');
    const spec = loadOpenApi(opts.openapi);
    const tsModel = parseTypeScript(opts.ts);
    const mapping = opts.map ? readMapping(opts.map) : {};
    result = diffOpenApiToTs(spec, tsModel, mapping);
    inputs = { openapi: opts.openapi, ts: opts.ts, map: opts.map || null };
  } else {
    throw new Error('Missing comparison inputs. Provide (--baseline + --current) or (--openapi + --ts), or --help.');
  }

  const report = { schemaVersion: result.schemaVersion, tool: result.tool, inputs, summary: result.summary, coverage: result.coverage, findings: result.findings };
  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  const summaryText = formatSummary(report);

  if (opts.jsonOut) writeFileSync(opts.jsonOut, jsonText, 'utf8');
  if (opts.summaryOut) writeFileSync(opts.summaryOut, summaryText, 'utf8');

  const thresholdCounts = { breaking: ['Breaking'], warning: ['Breaking', 'Warning'], info: ['Breaking', 'Warning', 'Info'], never: [] }[opts.failOn];
  const failed = report.findings.some((f) => thresholdCounts.includes(f.severity));
  process.stdout.write(jsonText);
  process.stderr.write(summaryText);
  process.exitCode = failed ? 1 : 0;
}

try {
  main();
} catch (error) {
  process.stderr.write(`api-drift-guard error (exit 2): ${error && error.message ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
