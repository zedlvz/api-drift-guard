import { listOperations, parameterSchema, requestBodies, responseMap } from './openapi-loader.mjs';

const SEVERITY_ORDER = { Breaking: 0, Warning: 1, Info: 2 };

function baseDetails(extra = {}) {
  return Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined));
}

export function createCollector() {
  const findings = [];
  const emit = (severity, code, location, message, details = {}) => {
    findings.push({ severity, code, location, message, details: baseDetails(details) });
  };
  return { findings, emit };
}

function setDiff(a, b) {
  const setB = new Set(b);
  return a.filter((x) => !setB.has(x));
}

function schemaObjectsIds(schema) {
  if (!schema._id) schema._id = ++nextObjectId;
  return schema._id;
}
let nextObjectId = 0;

export function compareSchemas(base, cur, location, polarity, emit, activePairs = new Set()) {
  if (!base || !cur) return;
  const pairKey = `${schemaObjectsIds(base)}:${schemaObjectsIds(cur)}`;
  if (activePairs.has(pairKey)) return;
  activePairs.add(pairKey);
  try {
    compareSchemasInner(base, cur, location, polarity, emit, activePairs);
  } finally {
    activePairs.delete(pairKey);
  }
}

function compareSchemasInner(base, cur, location, polarity, emit, seen) {
  if (base.kind === 'unsupported' || cur.kind === 'unsupported') {
    emit('Warning', 'UNVERIFIED_TYPE', location, 'Type cannot be deterministically verified; manual review required.', {
      openapiOrBaselineReason: base.kind === 'unsupported' ? base.reason : undefined,
      otherSideReason: cur.kind === 'unsupported' ? cur.reason : undefined,
      polarity,
    });
    return;
  }

  const notes = [...new Set([...(base.notes || []), ...(cur.notes || [])])].sort();
  if (notes.length) {
    emit('Warning', 'UNVERIFIED_CONSTRUCT', location, 'Partially unsupported type construct encountered; listed fields were still compared.', {
      reasons: notes,
      polarity,
    });
  }

  const integerNumberPair = (base.kind === 'integer' && cur.kind === 'number')
    || (base.kind === 'number' && cur.kind === 'integer');
  if (base.kind !== cur.kind && !(polarity === 'model' && integerNumberPair)) {
    let severity = 'Breaking';
    let code = 'TYPE_CHANGED';
    if (base.kind === 'integer' && cur.kind === 'number' && polarity === 'request') severity = 'Info';
    if (base.kind === 'number' && cur.kind === 'integer' && polarity === 'response') severity = 'Info';
    emit(severity, code, location, `Type changed from '${base.kind}' to '${cur.kind}'.`, {
      baselineType: base.kind,
      currentType: cur.kind,
      polarity,
    });
    return;
  }

  if (Boolean(base.nullable) !== Boolean(cur.nullable)) {
    let severity = 'Warning';
    if (polarity === 'request') severity = cur.nullable ? 'Info' : 'Breaking';
    else if (polarity === 'response') severity = cur.nullable ? 'Breaking' : 'Info';
    emit(severity, 'NULLABILITY_CHANGED', location, `Nullable changed from ${Boolean(base.nullable)} to ${Boolean(cur.nullable)}.`, {
      baselineNullable: Boolean(base.nullable),
      currentNullable: Boolean(cur.nullable),
      polarity,
    });
  }

  if (polarity !== 'model' && base.format !== cur.format) {
    emit('Warning', 'FORMAT_CHANGED', location, `Format changed from '${base.format || '(none)'}' to '${cur.format || '(none)'}'.`, {
      baselineFormat: base.format || null,
      currentFormat: cur.format || null,
      polarity,
    });
  }

  if (base.enum || cur.enum) {
    if (!base.enum || !cur.enum) {
      emit(polarity === 'response' ? 'Warning' : 'Breaking', 'ENUM_CONSTRAINT_CHANGED', location, 'Enum constraint presence changed.', {
        baselineEnum: base.enum || null,
        currentEnum: cur.enum || null,
        polarity,
      });
    } else {
      const removed = setDiff(base.enum, cur.enum);
      const added = setDiff(cur.enum, base.enum);
      if (removed.length || added.length) {
        if (polarity === 'request') {
          if (removed.length) emit('Breaking', 'REQUEST_ENUM_VALUES_REMOVED', location, 'Request enum no longer accepts previously allowed values.', { removed, added, polarity });
          if (added.length) emit('Info', 'REQUEST_ENUM_VALUES_ADDED', location, 'Request enum accepts additional values.', { added, polarity });
        } else if (polarity === 'response') {
          if (added.length) emit('Warning', 'RESPONSE_ENUM_VALUES_ADDED', location, 'Response enum introduces values that client unions/switches may not handle.', { added, removed, polarity });
          if (removed.length) emit('Info', 'RESPONSE_ENUM_VALUES_REMOVED', location, 'Response enum no longer emits some values.', { removed, added, polarity });
        } else {
          emit('Warning', 'ENUM_VALUES_MISMATCH', location, 'OpenAPI enum and TypeScript literal/enum values differ.', {
            onlyInOpenApi: removed,
            onlyInTypeScript: added,
          });
        }
      }
    }
  }

  if (base.kind === 'array') {
    if (base.items && cur.items) compareSchemas(base.items, cur.items, `${location}[]`, polarity, emit, seen);
    return;
  }

  if (base.kind === 'object' || cur.kind === 'object' || Object.keys(base.properties || {}).length || Object.keys(cur.properties || {}).length) {
    const baseProps = base.properties || {};
    const curProps = cur.properties || {};
    const baseRequired = new Set(base.required || []);
    const curRequired = new Set(cur.required || []);
    const allKeys = [...new Set([...Object.keys(baseProps), ...Object.keys(curProps)])].sort();

    for (const key of allKeys) {
      const propLocation = `${location}.${key}`;
      const inBase = Object.hasOwn(baseProps, key);
      const inCur = Object.hasOwn(curProps, key);
      if (inBase && !inCur) {
        if (polarity === 'model') {
          const required = baseRequired.has(key);
          emit(required ? 'Breaking' : 'Warning', 'OPENAPI_FIELD_MISSING_IN_TS', propLocation, required
            ? 'Required OpenAPI field is missing in TypeScript.'
            : 'Optional OpenAPI field is missing in TypeScript.', { requiredInOpenApi: required });
        } else {
          emit('Breaking', polarity === 'response' ? 'RESPONSE_FIELD_REMOVED' : 'REQUEST_FIELD_REMOVED', propLocation,
            polarity === 'response' ? 'Response field was removed.' : 'Request field was removed and may now be rejected.',
            { previouslyRequired: baseRequired.has(key), polarity });
        }
        continue;
      }
      if (!inBase && inCur) {
        const isRequired = curRequired.has(key);
        if (polarity === 'model') {
          emit('Warning', 'EXTRA_FIELD_IN_TS', propLocation, 'TypeScript declares a field not present in OpenAPI schema.', {
            requiredInTypeScript: isRequired,
          });
        } else if (polarity === 'request') {
          emit(isRequired ? 'Breaking' : 'Info', isRequired ? 'REQUEST_REQUIRED_FIELD_ADDED' : 'REQUEST_OPTIONAL_FIELD_ADDED', propLocation,
            isRequired ? 'New required request field added.' : 'New optional request field added.', { required: true, polarity });
        } else {
          emit('Info', isRequired ? 'RESPONSE_REQUIRED_FIELD_ADDED' : 'RESPONSE_OPTIONAL_FIELD_ADDED', propLocation,
            'New response field added.', { requiredInResponse: isRequired, polarity });
        }
        continue;
      }

      const wasRequired = baseRequired.has(key);
      const nowRequired = curRequired.has(key);
      if (wasRequired !== nowRequired) {
        if (polarity === 'model') {
          emit('Warning', 'REQUIREDNESS_MISMATCH', propLocation, `Requiredness differs: OpenAPI ${wasRequired ? 'required' : 'optional'}, TypeScript ${nowRequired ? 'required' : 'optional'}.`, {
            requiredInOpenApi: wasRequired,
            requiredInTypeScript: nowRequired,
          });
        } else if (polarity === 'request') {
          emit(nowRequired ? 'Breaking' : 'Info', nowRequired ? 'REQUEST_FIELD_BECAME_REQUIRED' : 'REQUEST_FIELD_BECAME_OPTIONAL', propLocation,
            nowRequired ? 'Request field became required.' : 'Request field became optional.', { previouslyRequired: wasRequired, nowRequired, polarity });
        } else {
          emit(nowRequired ? 'Info' : 'Breaking', nowRequired ? 'RESPONSE_FIELD_BECAME_REQUIRED' : 'RESPONSE_FIELD_BECAME_OPTIONAL', propLocation,
            nowRequired ? 'Response field is now guaranteed.' : 'Response field is no longer guaranteed.', { previouslyRequired: wasRequired, nowRequired, polarity });
        }
      }
      compareSchemas(baseProps[key], curProps[key], propLocation, polarity, emit, seen);
    }
  }
}

function compareParameters(baseList, curList, opId, specBase, specCur, emit) {
  const baseMap = new Map(baseList.map((p) => [`${p.in}:${p.name}`, p]));
  const curMap = new Map(curList.map((p) => [`${p.in}:${p.name}`, p]));
  const keys = [...new Set([...baseMap.keys(), ...curMap.keys()])].sort();
  for (const key of keys) {
    const b = baseMap.get(key);
    const c = curMap.get(key);
    const loc = `${opId} parameter ${key.replace(':', '.')}`;
    if (b && !c) {
      emit('Breaking', 'PARAMETER_REMOVED', loc, `Parameter '${b.name}' (${b.in}) was removed.`);
      continue;
    }
    if (!b && c) {
      const required = Boolean(c.required) || c.in === 'path';
      emit(required ? 'Breaking' : 'Info', required ? 'REQUEST_REQUIRED_PARAMETER_ADDED' : 'REQUEST_OPTIONAL_PARAMETER_ADDED', loc,
        required ? 'New required parameter added.' : 'New optional parameter added.', { in: c.in, required });
      continue;
    }
    const bReq = Boolean(b.required) || b.in === 'path';
    const cReq = Boolean(c.required) || c.in === 'path';
    if (bReq !== cReq) {
      emit(cReq ? 'Breaking' : 'Info', cReq ? 'PARAMETER_BECAME_REQUIRED' : 'PARAMETER_BECAME_OPTIONAL', loc,
        cReq ? 'Parameter became required.' : 'Parameter became optional.', { previouslyRequired: bReq, nowRequired: cReq });
    }
    const bSchema = parameterSchema(b);
    const cSchema = parameterSchema(c);
    if (bSchema || cSchema) compareSchemas(specBase.normalizeSchema(bSchema), specCur.normalizeSchema(cSchema), `${loc} (value)`, 'request', emit);
  }
}

function compareMediaMap(baseMedia, curMedia, loc, polarity, specBase, specCur, emit) {
  const keys = [...new Set([...baseMedia.keys(), ...curMedia.keys()])].sort();
  for (const mediaType of keys) {
    const b = baseMedia.get(mediaType);
    const c = curMedia.get(mediaType);
    const mLoc = `${loc} (${mediaType})`;
    if (b && !c) {
      emit('Breaking', polarity === 'request' ? 'REQUEST_MEDIA_TYPE_REMOVED' : 'RESPONSE_MEDIA_TYPE_REMOVED', mLoc, 'Documented media type was removed.');
      continue;
    }
    if (!b && c) {
      emit('Info', polarity === 'request' ? 'REQUEST_MEDIA_TYPE_ADDED' : 'RESPONSE_MEDIA_TYPE_ADDED', mLoc, 'Media type added.');
      continue;
    }
    if (!b || !c) {
      emit('Warning', 'UNVERIFIED_TYPE', mLoc, 'Media type has no schema object and requires manual review.', { polarity });
      continue;
    }
    compareSchemas(specBase.normalizeSchema(b), specCur.normalizeSchema(c), mLoc, polarity, emit);
  }
}

export function diffOpenApi(baseSpec, curSpec) {
  const { findings, emit } = createCollector();
  const baseOps = new Map(listOperations(baseSpec).map((op) => [op.id, op]));
  const curOps = new Map(listOperations(curSpec).map((op) => [op.id, op]));
  const ids = [...new Set([...baseOps.keys(), ...curOps.keys()])].sort();
  for (const id of ids) {
    const b = baseOps.get(id);
    const c = curOps.get(id);
    if (b && !c) {
      emit('Breaking', 'OPERATION_REMOVED', id, 'Endpoint operation was removed.');
      continue;
    }
    if (!b && c) {
      emit('Info', 'OPERATION_ADDED', id, 'Endpoint operation was added.');
      continue;
    }
    const bDeprecated = Boolean(b.operation.deprecated);
    const cDeprecated = Boolean(c.operation.deprecated);
    if (!bDeprecated && cDeprecated) emit('Info', 'OPERATION_DEPRECATED', id, 'Endpoint operation was marked deprecated.');

    compareParameters(b.parameters, c.parameters, id, baseSpec, curSpec, emit);

    const bBodies = requestBodies(baseSpec, b);
    const cBodies = requestBodies(curSpec, c);
    for (const bodyKey of [...new Set([...bBodies.keys(), ...cBodies.keys()])].sort()) {
      const bb = bBodies.get(bodyKey);
      const cb = cBodies.get(bodyKey);
      const loc = `${id} ${bodyKey}`;
      if (bb && !cb) {
        emit('Breaking', 'REQUEST_BODY_REMOVED', loc, 'Request body was removed from the contract.');
        continue;
      }
      if (!bb && cb) {
        emit(cb.required ? 'Breaking' : 'Info', cb.required ? 'REQUEST_BODY_ADDED_REQUIRED' : 'REQUEST_BODY_ADDED_OPTIONAL', loc,
          cb.required ? 'New required request body added.' : 'New optional request body added.');
        continue;
      }
      if (bb.required !== cb.required) {
        emit(cb.required ? 'Breaking' : 'Info', cb.required ? 'REQUEST_BODY_BECAME_REQUIRED' : 'REQUEST_BODY_BECAME_OPTIONAL', loc,
          cb.required ? 'Request body became required.' : 'Request body became optional.');
      }
      compareMediaMap(bb.media, cb.media, loc, 'request', baseSpec, curSpec, emit);
    }

    const bResp = responseMap(baseSpec, b);
    const cResp = responseMap(curSpec, c);
    for (const status of [...new Set([...bResp.keys(), ...cResp.keys()])].sort()) {
      const br = bResp.get(status);
      const cr = cResp.get(status);
      const loc = `${id} response ${status}`;
      if (br && !cr) {
        emit('Breaking', 'RESPONSE_STATUS_REMOVED', loc, `Response status ${status} was removed.`);
        continue;
      }
      if (!br && cr) {
        emit('Info', 'RESPONSE_STATUS_ADDED', loc, `Response status ${status} was added.`);
        continue;
      }
      compareMediaMap(br.media, cr.media, loc, 'response', baseSpec, curSpec, emit);
    }
  }

  return finalize(findings, {
    mode: 'openapi-to-openapi',
    operationsInBaseline: baseOps.size,
    operationsInCurrent: curOps.size,
    sharedOperations: ids.filter((id) => baseOps.has(id) && curOps.has(id)).length,
  });
}

export function diffOpenApiToTs(spec, tsModel, mapping = {}) {
  const { findings, emit } = createCollector();
  let matched = 0;
  let missing = 0;
  for (const schemaName of spec.schemaNames) {
    const explicit = Object.hasOwn(mapping, schemaName);
    const tsName = explicit ? mapping[schemaName] : schemaName;
    const tsType = tsModel.getType(tsName);
    const baseNorm = spec.normalizeSchema(spec.schemas[schemaName]);
    if (!tsType) {
      missing++;
      emit(explicit ? 'Breaking' : 'Warning', 'TS_TYPE_NOT_FOUND', `${schemaName} -> ${tsName}`,
        `No TypeScript interface/type/enum named '${tsName}' found${explicit ? ' for explicit mapping' : ''}.`, {
          openapiSchema: schemaName,
          expectedTypeScriptName: tsName,
          explicitMapping: explicit,
        });
      continue;
    }
    matched++;
    compareSchemas(baseNorm, tsType, `${schemaName} (${tsName})`, 'model', emit);
  }
  return finalize(findings, {
    mode: 'openapi-to-ts',
    openapiSchemas: spec.schemaNames.length,
    matchedTypeScriptTypes: matched,
    missingTypeScriptTypes: missing,
    totalTypeScriptDeclarations: tsModel.names.length,
  });
}

export function finalize(findings, coverage) {
  findings.sort((a, b) =>
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    || a.location.localeCompare(b.location)
    || a.code.localeCompare(b.code)
    || JSON.stringify(a.details).localeCompare(JSON.stringify(b.details)));
  const counts = { Breaking: 0, Warning: 0, Info: 0 };
  for (const f of findings) counts[f.severity]++;
  const overallRisk = counts.Breaking > 0 ? 'Breaking' : counts.Warning > 0 ? 'Warning' : counts.Info > 0 ? 'Info' : 'Clean';
  return {
    schemaVersion: '1.0.0',
    tool: 'api-drift-guard',
    summary: {
      overallRisk,
      total: findings.length,
      counts,
    },
    coverage,
    findings,
  };
}
