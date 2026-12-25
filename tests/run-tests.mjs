#!/usr/bin/env node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SCAN = join(ROOT, 'skills', 'api-drift-guard', 'scripts', 'scan.mjs');
const OPENAPI_DRIFT = {
  baseline: 'tests/fixtures/openapi-drift/baseline.yaml',
  current: 'tests/fixtures/openapi-drift/current.yaml',
};
const TS_DRIFT = {
  openapi: 'tests/fixtures/openapi-ts-drift/openapi.yaml',
  ts: 'tests/fixtures/openapi-ts-drift/types.ts',
  map: 'tests/fixtures/openapi-ts-drift/map.json',
};

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'api-drift-guard-test-'));
  tempDirs.push(dir);
  return dir;
}

process.on('exit', () => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup during process exit; tests clean via helper assertions as well.
    }
  }
});

function runScan(args) {
  const result = spawnSync(process.execPath, [SCAN, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.signal, null, `scanner terminated by signal ${result.signal}`);
  return result;
}

function parseSuccessReport(result) {
  assert.ok(result.status === 0 || result.status === 1, `expected exit 0/1, got ${result.status}: ${result.stderr}`);
  assert.ok(result.stdout.startsWith('{'), `stdout is not a clean JSON document: ${result.stdout.slice(0, 120)}`);
  assert.match(result.stderr, /^API Drift Guard \| overall risk: /);
  return JSON.parse(result.stdout);
}

function triples(report) {
  return report.findings.map((f) => [f.severity, f.code, f.location]);
}

function cleanupDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  const idx = tempDirs.indexOf(dir);
  if (idx !== -1) tempDirs.splice(idx, 1);
}

test('openapi-drift: exact findings count, overallRisk, codes, and locations', () => {
  const result = runScan(['--baseline', OPENAPI_DRIFT.baseline, '--current', OPENAPI_DRIFT.current]);
  const report = parseSuccessReport(result);
  assert.equal(result.status, 1);
  assert.deepEqual(report.summary, {
    overallRisk: 'Breaking',
    total: 4,
    counts: { Breaking: 3, Warning: 0, Info: 1 },
  });
  assert.deepEqual(report.coverage, {
    mode: 'openapi-to-openapi',
    operationsInBaseline: 3,
    operationsInCurrent: 2,
    sharedOperations: 2,
  });
  assert.deepEqual(triples(report), [
    ['Breaking', 'OPERATION_REMOVED', 'GET /legacy'],
    ['Breaking', 'TYPE_CHANGED', 'GET /users/{id} response 200 (application/json).id'],
    ['Breaking', 'REQUEST_REQUIRED_FIELD_ADDED', 'POST /users body (application/json).email'],
    ['Info', 'RESPONSE_OPTIONAL_FIELD_ADDED', 'GET /users/{id} response 200 (application/json).displayName'],
  ]);
  const typeChange = report.findings.find((f) => f.code === 'TYPE_CHANGED');
  assert.deepEqual(typeChange.details, {
    baselineType: 'integer',
    currentType: 'string',
    polarity: 'response',
  });
});

test('openapi-drift: exit-code thresholds and consecutive byte-identical outputs', () => {
  const baseArgs = ['--baseline', OPENAPI_DRIFT.baseline, '--current', OPENAPI_DRIFT.current];
  const defaultRun = runScan(baseArgs);
  assert.equal(defaultRun.status, 1);
  assert.equal(runScan([...baseArgs, '--fail-on', 'breaking']).status, 1);
  assert.equal(runScan([...baseArgs, '--fail-on', 'warning']).status, 1);
  const neverRun = runScan([...baseArgs, '--fail-on', 'never']);
  assert.equal(neverRun.status, 0);
  assert.equal(neverRun.stdout, defaultRun.stdout, 'fail-on threshold must not alter findings JSON');

  const repeatRun = runScan(baseArgs);
  assert.equal(repeatRun.status, defaultRun.status);
  assert.ok(Buffer.compare(Buffer.from(defaultRun.stdout), Buffer.from(repeatRun.stdout)) === 0, 'stdout bytes differ');
  assert.ok(Buffer.compare(Buffer.from(defaultRun.stderr), Buffer.from(repeatRun.stderr)) === 0, 'stderr bytes differ');
});

test('openapi-ts-drift: map, type/optional/enum findings, and order-only enum safety', () => {
  const args = ['--openapi', TS_DRIFT.openapi, '--ts', TS_DRIFT.ts, '--map', TS_DRIFT.map];
  const first = runScan(args);
  const report = parseSuccessReport(first);
  assert.equal(first.status, 1);
  assert.deepEqual(report.summary, {
    overallRisk: 'Breaking',
    total: 3,
    counts: { Breaking: 1, Warning: 2, Info: 0 },
  });
  assert.deepEqual(report.coverage, {
    mode: 'openapi-to-ts',
    openapiSchemas: 1,
    matchedTypeScriptTypes: 1,
    missingTypeScriptTypes: 0,
    totalTypeScriptDeclarations: 1,
  });
  assert.deepEqual(triples(report), [
    ['Breaking', 'TYPE_CHANGED', 'OrderResponse (OrderDto).age'],
    ['Warning', 'REQUIREDNESS_MISMATCH', 'OrderResponse (OrderDto).name'],
    ['Warning', 'ENUM_VALUES_MISMATCH', 'OrderResponse (OrderDto).status'],
  ]);
  assert.ok(report.findings.every((f) => !f.location.includes('.role')), 'set-equal enum with different order must not be reported');
  assert.deepEqual(report.findings.find((f) => f.code === 'ENUM_VALUES_MISMATCH').details, {
    onlyInOpenApi: ['suspended'],
    onlyInTypeScript: ['archived'],
  });

  const second = runScan(args);
  assert.equal(second.status, first.status);
  assert.ok(Buffer.compare(Buffer.from(first.stdout), Buffer.from(second.stdout)) === 0, 'stdout bytes differ');
  assert.ok(Buffer.compare(Buffer.from(first.stderr), Buffer.from(second.stderr)) === 0, 'stderr bytes differ');
  assert.equal(runScan([...args, '--fail-on', 'warning']).status, 1);
  assert.equal(runScan([...args, '--fail-on', 'never']).status, 0);
});

test('illegal input exits 2 and never emits partial JSON on stdout', () => {
  const dir = makeTempDir();
  try {
    const badYaml = join(dir, 'bad.yaml');
    const badMap = join(dir, 'bad-map.json');
    writeFileSync(badYaml, 'openapi: 3.0.0\ninfo:\n  title: &shared Bad\n  version: 1.0.0\n', 'utf8');
    writeFileSync(badMap, '{ "Broken": ', 'utf8');

    const anchorRun = runScan(['--baseline', badYaml, '--current', OPENAPI_DRIFT.current]);
    assert.equal(anchorRun.status, 2);
    assert.equal(anchorRun.stdout, '');
    assert.match(anchorRun.stderr, /exit 2.*Unsupported YAML anchor\/alias\/tag/s);

    const missingRun = runScan(['--baseline', join(dir, 'does-not-exist.yaml'), '--current', OPENAPI_DRIFT.current]);
    assert.equal(missingRun.status, 2);
    assert.equal(missingRun.stdout, '');

    const mapRun = runScan(['--openapi', TS_DRIFT.openapi, '--ts', TS_DRIFT.ts, '--map', badMap]);
    assert.equal(mapRun.status, 2);
    assert.equal(mapRun.stdout, '');
    assert.match(mapRun.stderr, /Cannot read\/parse --map file/);

    const usageRun = runScan(['--baseline', OPENAPI_DRIFT.baseline]);
    assert.equal(usageRun.status, 2);
    assert.equal(usageRun.stdout, '');
  } finally {
    cleanupDir(dir);
  }
});

test('recursive $ref regression: self-referencing models terminate and match cleanly', () => {
  const dir = makeTempDir();
  try {
    const specPath = join(dir, 'recursive.json');
    const tsPath = join(dir, 'recursive.ts');
    writeFileSync(specPath, JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Tree', version: '1.0.0' },
      paths: {},
      components: {
        schemas: {
          TreeNode: {
            type: 'object',
            required: ['value', 'children'],
            properties: {
              value: { type: 'string' },
              children: {
                type: 'array',
                items: { $ref: '#/components/schemas/TreeNode' },
              },
            },
          },
        },
      },
    }, null, 2), 'utf8');
    writeFileSync(tsPath, 'export interface TreeNode {\n  value: string;\n  children: TreeNode[];\n}\n', 'utf8');

    const args = ['--openapi', specPath, '--ts', tsPath];
    const first = runScan(args);
    const report = parseSuccessReport(first);
    assert.equal(first.status, 0);
    assert.deepEqual(report.summary, {
      overallRisk: 'Clean',
      total: 0,
      counts: { Breaking: 0, Warning: 0, Info: 0 },
    });
    const second = runScan(args);
    assert.equal(second.status, 0);
    assert.equal(second.stdout, first.stdout);
    assert.equal(second.stderr, first.stderr);
  } finally {
    cleanupDir(dir);
  }
});

test('UNVERIFIED_* fallback: unsupported TS and external $ref are warnings, never silent clean', () => {
  const dir = makeTempDir();
  try {
    const specPath = join(dir, 'holder.json');
    const tsPath = join(dir, 'holder.ts');
    const tsSource = 'export interface Holder {\n  payload: Partial<Record<string, string>>;\n}\n';
    writeFileSync(tsPath, tsSource, 'utf8');
    writeFileSync(specPath, JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Holder', version: '1.0.0' },
      paths: {},
      components: {
        schemas: {
          Holder: { type: 'object', required: ['payload'], properties: { payload: { type: 'string' } } },
        },
      },
    }), 'utf8');

    const args = ['--openapi', specPath, '--ts', tsPath];
    const first = runScan(args);
    const report = parseSuccessReport(first);
    assert.equal(first.status, 0, 'Warning-only report must pass default breaking threshold');
    assert.deepEqual(report.summary, {
      overallRisk: 'Warning',
      total: 1,
      counts: { Breaking: 0, Warning: 1, Info: 0 },
    });
    assert.deepEqual(triples(report), [
      ['Warning', 'UNVERIFIED_TYPE', 'Holder (Holder).payload'],
    ]);
    assert.match(report.findings[0].details.otherSideReason, /generic type 'Partial<\.\.\.\u003e' is unsupported/);
    assert.equal(runScan([...args, '--fail-on', 'warning']).status, 1);
    assert.equal(runScan([...args, '--fail-on', 'never']).status, 0);
    const second = runScan(args);
    assert.equal(second.stdout, first.stdout);
    assert.equal(second.stderr, first.stderr);

    // External $ref on OpenAPI side must also degrade to an explicit UNVERIFIED_TYPE finding.
    writeFileSync(specPath, JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Holder', version: '1.0.0' },
      paths: {},
      components: {
        schemas: {
          Holder: {
            type: 'object',
            required: ['payload'],
            properties: { payload: { $ref: './external.yaml#/components/schemas/Payload' } },
          },
        },
      },
    }), 'utf8');
    const externalRef = parseSuccessReport(runScan(args));
    assert.equal(externalRef.summary.overallRisk, 'Warning');
    assert.deepEqual(externalRef.findings.map((f) => f.code), ['UNVERIFIED_TYPE']);
  } finally {
    cleanupDir(dir);
  }
});
