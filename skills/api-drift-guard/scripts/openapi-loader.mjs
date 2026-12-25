import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { parseYaml, YamlLiteError } from './yaml-lite.mjs';

const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'options', 'head', 'patch', 'trace'];

export function unsupported(reason) {
  return { kind: 'unsupported', reason, properties: {}, required: [], nullable: false, enum: null, format: null, items: null, additionalProperties: null };
}

function baseSchema(kind) {
  return { kind, properties: {}, required: [], nullable: false, enum: null, format: null, items: null, additionalProperties: null };
}

export function loadOpenApi(filePath) {
  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read OpenAPI file '${filePath}': ${error.message}`);
  }
  let doc;
  try {
    doc = extname(filePath).toLowerCase() === '.json' || /^[\s\uFEFF]*\{/.test(text)
      ? JSON.parse(text)
      : parseYaml(text);
  } catch (error) {
    const prefix = error instanceof YamlLiteError ? 'Unsupported/invalid YAML' : 'Invalid JSON/YAML';
    throw new Error(`${prefix} in '${filePath}': ${error.message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error(`OpenAPI root must be an object in '${filePath}'`);
  }
  const isSwagger2 = (typeof doc.swagger === 'string' || typeof doc.swagger === 'number') && String(doc.swagger).startsWith('2');
  const isOpenApi3 = (typeof doc.openapi === 'string' || typeof doc.openapi === 'number') && String(doc.openapi).startsWith('3');
  if (!isSwagger2 && !isOpenApi3) {
    throw new Error(`Unsupported specification version in '${filePath}': expected Swagger 2.x or OpenAPI 3.x`);
  }
  if (doc.paths !== undefined && (!doc.paths || typeof doc.paths !== 'object' || Array.isArray(doc.paths))) {
    throw new Error(`'paths' must be a mapping in '${filePath}'`);
  }

  const rawSchemas = isSwagger2 ? (doc.definitions || {}) : ((doc.components && doc.components.schemas) || {});
  const cache = new Map();

  function resolvePointer(ref) {
    if (!ref.startsWith('#/')) throw new Error(`External or non-pointer $ref is unsupported: ${ref}`);
    let current = doc;
    for (const rawPart of ref.slice(2).split('/')) {
      const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~');
      if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) {
        throw new Error(`Unresolved $ref '${ref}'`);
      }
      current = current[part];
    }
    return current;
  }

  function normalizeSchema(node, seen = new Set()) {
    if (node === true || node === undefined) return baseSchema('object');
    if (node === false) return { ...baseSchema('unsupported'), reason: 'schema false is unsupported' };
    if (!node || typeof node !== 'object' || Array.isArray(node)) return unsupported('non-object schema');
    if (cache.has(node)) return cache.get(node);

    if (node.$ref) {
      if (typeof node.$ref !== 'string' || !node.$ref.startsWith('#/')) {
        return unsupported(`external $ref ${String(node.$ref)}`);
      }
      const ref = node.$ref;
      const target = resolvePointer(ref);
      if (seen.has(ref)) {
        return cache.get(target) || { ...baseSchema('unsupported'), reason: `recursive non-cached $ref ${ref}` };
      }
      const nextSeen = new Set(seen);
      nextSeen.add(ref);
      const resolved = normalizeSchema(target, nextSeen);
      cache.set(node, resolved);
      return resolved;
    }

    let result;
    if (Array.isArray(node.allOf)) {
      const parts = node.allOf.map((part) => normalizeSchema(part, seen));
      if (parts.some((p) => p.kind === 'unsupported' || (p.kind !== 'object' && Object.keys(p.properties).length === 0))) {
        result = unsupported('allOf with non-object or unsupported members');
      } else {
        result = baseSchema('object');
        result.nullable = Boolean(node.nullable || node['x-nullable']);
        result.format = node.format || null;
        for (const part of parts) {
          Object.assign(result.properties, part.properties);
          result.required = [...new Set([...result.required, ...part.required])];
        }
        if (node.properties) {
          for (const [key, value] of Object.entries(node.properties)) result.properties[key] = normalizeSchema(value, seen);
        }
        if (Array.isArray(node.required)) result.required = [...new Set([...result.required, ...node.required])];
      }
    } else if (node.oneOf || node.anyOf) {
      const variants = (node.oneOf || node.anyOf).map((part) => normalizeSchema(part, seen));
      const nonNull = variants.filter((v) => v.kind !== 'null');
      const hasNull = variants.some((v) => v.kind === 'null');
      if (nonNull.length === 1 && hasNull) {
        result = { ...nonNull[0], nullable: true };
      } else {
        result = unsupported(`${node.oneOf ? 'oneOf' : 'anyOf'} composition`);
      }
    } else {
      result = baseSchema('object');
      cache.set(node, result);
      let type = node.type;
      if (Array.isArray(type)) {
        const nonNull = type.filter((t) => t !== 'null');
        result.nullable = result.nullable || type.includes('null');
        type = nonNull.length === 1 ? nonNull[0] : undefined;
        if (nonNull.length !== 1) result = unsupported('multi-type array schema');
      }
      result.nullable = Boolean(node.nullable || node['x-nullable']) || result.nullable;
      result.format = node.format || null;

      if (type === undefined && node.properties && typeof node.properties === 'object') type = 'object';
      if (type === undefined && Array.isArray(node.enum) && node.enum.length > 0) {
        const nonNullEnums = node.enum.filter((v) => v !== null);
        if (node.enum.some((v) => v === null)) result.nullable = true;
        if (nonNullEnums.every((v) => typeof v === 'string')) type = 'string';
        else if (nonNullEnums.every((v) => Number.isInteger(v))) type = 'integer';
        else if (nonNullEnums.every((v) => typeof v === 'number')) type = 'number';
        else if (nonNullEnums.every((v) => typeof v === 'boolean')) type = 'boolean';
      }
      if (!type) {
        if (result.kind === 'unsupported') return result;
        if (!node.properties) result = unsupported('missing schema type');
      } else if (['object', 'string', 'number', 'integer', 'boolean', 'array', 'null'].includes(type)) {
        result.kind = type;
      } else {
        result = unsupported(`unsupported schema type '${type}'`);
      }

      if (result.kind === 'object' || node.properties) {
        result.kind = result.kind === 'object' ? 'object' : result.kind;
        for (const [key, value] of Object.entries(node.properties || {})) result.properties[key] = normalizeSchema(value, seen);
        result.required = Array.isArray(node.required) ? [...node.required].filter((k) => typeof k === 'string') : [];
        if (typeof node.additionalProperties === 'boolean') result.additionalProperties = node.additionalProperties;
        else if (node.additionalProperties && typeof node.additionalProperties === 'object') {
          result.additionalProperties = normalizeSchema(node.additionalProperties, seen);
        }
      }
      if (result.kind === 'array') result.items = node.items ? normalizeSchema(node.items, seen) : unsupported('array missing items');
    }

    if (Array.isArray(node.enum)) {
      result.enum = [...node.enum].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      if (result.enum.includes(null)) result.nullable = true;
    }
    cache.set(node, result);
    return result;
  }

  return {
    filePath,
    raw: doc,
    versionKind: isSwagger2 ? 'swagger2' : 'openapi3',
    schemas: rawSchemas,
    paths: doc.paths || {},
    schemaNames: Object.keys(rawSchemas).sort(),
    normalizeSchema,
    resolvePointer,
  };
}

export function listOperations(spec) {
  const out = [];
  for (const [path, pathItemRaw] of Object.entries(spec.paths)) {
    const pathItem = pathItemRaw && pathItemRaw.$ref ? spec.resolvePointer(pathItemRaw.$ref) : pathItemRaw;
    if (!pathItem || typeof pathItem !== 'object') continue;
    const baseParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (!op || typeof op !== 'object') continue;
      const merged = new Map();
      for (const rawParam of [...baseParams, ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
        const param = rawParam && rawParam.$ref ? spec.resolvePointer(rawParam.$ref) : rawParam;
        if (!param || !param.name || !param.in) continue;
        merged.set(`${param.in}:${param.name}`, param);
      }
      out.push({
        id: `${method.toUpperCase()} ${path}`,
        method: method.toUpperCase(),
        path,
        operation: op,
        parameters: [...merged.values()].filter((p) => !(spec.versionKind === 'swagger2' && p.in === 'body')),
      });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function mediaSchemas(content) {
  if (!content || typeof content !== 'object') return new Map();
  return new Map(Object.entries(content)
    .filter(([, v]) => v && typeof v === 'object')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([mediaType, mediaObj]) => [mediaType, mediaObj.schema || null]));
}

export function requestBodies(spec, op) {
  const bodies = new Map();
  if (spec.versionKind === 'openapi3') {
    const rb = op.operation.requestBody && op.operation.requestBody.$ref
      ? spec.resolvePointer(op.operation.requestBody.$ref)
      : op.operation.requestBody;
    if (rb && typeof rb === 'object') {
      const media = mediaSchemas(rb.content);
      if (media.size > 0) bodies.set('body', { required: Boolean(rb.required), media });
    }
  } else {
    const rawOp = op.operation;
    const bodyParams = (Array.isArray(rawOp.parameters) ? rawOp.parameters : [])
      .map((p) => (p && p.$ref ? spec.resolvePointer(p.$ref) : p))
      .filter((p) => p && p.in === 'body');
    if (bodyParams.length) {
      bodies.set('body', { required: Boolean(bodyParams[0].required), media: new Map([['application/json', bodyParams[0].schema]]) });
    }
  }
  return bodies;
}

export function responseMap(spec, op) {
  const result = new Map();
  const responses = op.operation.responses || {};
  for (const [status, rawResp] of Object.entries(responses)) {
    const resp = rawResp && rawResp.$ref ? spec.resolvePointer(rawResp.$ref) : rawResp;
    const media = spec.versionKind === 'openapi3'
      ? mediaSchemas(resp && resp.content)
      : (resp && resp.schema ? new Map([['application/json', resp.schema]]) : new Map());
    result.set(String(status), { media });
  }
  return result;
}

export function parameterSchema(param) {
  if (param.schema) return param.schema;
  if (param.content) {
    const media = mediaSchemas(param.content);
    if (media.has('application/json')) return media.get('application/json');
    const first = media.values().next();
    if (!first.done) return first.value;
  }
  // Swagger 2 non-body parameter types live directly on the parameter object.
  const subset = {};
  for (const key of ['type', 'format', 'enum', 'items', 'required', 'properties']) {
    if (param[key] !== undefined) subset[key] = param[key];
  }
  return Object.keys(subset).length ? subset : null;
}
