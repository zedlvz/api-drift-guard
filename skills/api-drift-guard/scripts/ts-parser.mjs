import { readFileSync } from 'node:fs';

function unescapeString(raw) {
  return raw.slice(1, -1).replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/gs, (_, esc) => {
    if (esc === 'n') return '\n';
    if (esc === 'r') return '\r';
    if (esc === 't') return '\t';
    if (esc.startsWith('u{')) return String.fromCodePoint(parseInt(esc.slice(2, -1), 16));
    if (esc.startsWith('u')) return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (esc.startsWith('x')) return String.fromCharCode(parseInt(esc.slice(1), 16));
    return esc;
  });
}

function tokenizeTs(source) {
  const tokens = [];
  let i = 0;
  let line = 1;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      if (ch === '\n') line++;
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++;
        i++;
      }
      i = Math.min(source.length, i + 2);
      continue;
    }
    const startLine = line;
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      let raw = ch;
      let templateExpr = false;
      i++;
      while (i < source.length) {
        const c = source[i++];
        raw += c;
        if (c === '\n') line++;
        if (c === '\\' && i < source.length) {
          raw += source[i++];
          continue;
        }
        if (q === '`' && c === '$' && source[i] === '{') templateExpr = true;
        if (c === q) break;
      }
      tokens.push(templateExpr
        ? { kind: 'unsupported', value: raw, line: startLine }
        : { kind: q === '`' ? 'str' : 'str', value: unescapeString(raw), line: startLine });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i++;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i++;
      tokens.push({ kind: 'id', value: source.slice(start, i), line: startLine });
      continue;
    }
    if (/\d/.test(ch)) {
      const start = i++;
      while (i < source.length && /[0-9a-fA-FxXoObBn._]/.test(source[i])) i++;
      tokens.push({ kind: 'num', value: source.slice(start, i), line: startLine });
      continue;
    }
    const three = source.slice(i, i + 3);
    const two = source.slice(i, i + 2);
    if (['...', '===', '!==', '=>', '?.', '&&', '||', '??'].includes(three)) {
      tokens.push({ kind: 'punct', value: three, line: startLine });
      i += 3;
    } else if (['=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--'].includes(two)) {
      tokens.push({ kind: 'punct', value: two, line: startLine });
      i += 2;
    } else {
      tokens.push({ kind: 'punct', value: ch, line: startLine });
      i++;
    }
  }
  return tokens;
}

const PRIMITIVES = new Map([
  ['string', 'string'], ['number', 'number'], ['boolean', 'boolean'], ['integer', 'integer'],
  ['object', 'object'], ['any', 'unsupported'], ['unknown', 'unsupported'], ['never', 'unsupported'],
  ['void', 'unsupported'], ['bigint', 'unsupported'], ['symbol', 'unsupported'],
]);

export function parseTypeScript(filePath) {
  let source;
  try {
    source = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read TypeScript file '${filePath}': ${error.message}`);
  }
  const tokens = tokenizeTs(source);
  let pos = 0;
  const declarations = new Map();
  const externalNames = new Set();

  const peek = (offset = 0) => tokens[pos + offset];
  const value = (offset = 0) => (peek(offset) ? peek(offset).value : undefined);

  function skipBalanced(open, close) {
    if (value() !== open) return;
    let depth = 0;
    while (pos < tokens.length) {
      const v = value();
      pos++;
      if (v === open) depth++;
      else if (v === close) {
        depth--;
        if (depth === 0) return;
      }
    }
    throw new Error(`Unbalanced '${open}${close}' in ${filePath}`);
  }

  function skipGenericParams() {
    if (value() !== '<') return false;
    skipBalanced('<', '>');
    return true;
  }

  function skipStatement() {
    while (pos < tokens.length) {
      const v = value();
      if (v === ';') {
        pos++;
        return;
      }
      if (v === '{') {
        skipBalanced('{', '}');
        continue;
      }
      if (v === '}') return;
      pos++;
    }
  }

  function parsePrimary() {
    const t = peek();
    if (!t) return { type: 'unknown', reason: 'unexpected end of file' };
    if (t.value === '{') {
      pos++;
      return parseObjectBody();
    }
    if (t.value === '(') {
      // Distinguish parenthesized types from function types by matching ')'.
      let depth = 0;
      let scan = pos;
      for (; scan < tokens.length; scan++) {
        if (tokens[scan].value === '(') depth++;
        else if (tokens[scan].value === ')') {
          depth--;
          if (depth === 0) break;
        }
      }
      if (tokens[scan + 1] && tokens[scan + 1].value === '=>') {
        skipBalanced('(', ')');
        pos++; // =>
        parseType();
        return { type: 'unknown', reason: 'function type is not a wire schema' };
      }
      pos++;
      const inner = parseType();
      if (value() !== ')') throw new Error(`Expected ')' near line ${t.line} in ${filePath}`);
      pos++;
      return inner;
    }
    if (t.value === '[') {
      skipBalanced('[', ']');
      return { type: 'unknown', reason: 'tuple type is unsupported' };
    }
    if (t.kind === 'unsupported') {
      pos++;
      return { type: 'unknown', reason: 'template literal type with interpolation' };
    }
    if (t.kind === 'str') {
      pos++;
      return { type: 'literal', value: t.value, valueKind: 'string' };
    }
    if (t.kind === 'num' || (t.value === '-' && peek(1) && peek(1).kind === 'num')) {
      let raw = '';
      if (t.value === '-') {
        raw = '-';
        pos++;
      }
      raw += peek().value;
      pos++;
      const n = Number(raw.replace(/_/g, ''));
      return { type: 'literal', value: n, valueKind: Number.isInteger(n) ? 'integer' : 'number' };
    }
    if (t.value === 'true' || t.value === 'false') {
      pos++;
      return { type: 'literal', value: t.value === 'true', valueKind: 'boolean' };
    }
    if (t.value === 'null') {
      pos++;
      return { type: 'named', name: 'null' };
    }
    if (t.value === 'undefined') {
      pos++;
      return { type: 'undefined' };
    }
    if (t.value === 'keyof' || t.value === 'typeof' || t.value === 'infer' || t.value === 'readonly') {
      pos++;
      // Consume a compact operand (reference, indexed access, or type literal).
      if (value() === '{') skipBalanced('{', '}');
      else if (peek()) pos++;
      while (value() === '[') skipBalanced('[', ']');
      return { type: 'unknown', reason: `${t.value} type operator is unsupported` };
    }
    if (PRIMITIVES.has(t.value)) {
      pos++;
      const kind = PRIMITIVES.get(t.value);
      return kind === 'unsupported'
        ? { type: 'unknown', reason: `TypeScript '${t.value}' cannot be matched deterministically` }
        : { type: 'named', name: kind };
    }
    if (t.kind === 'id') {
      pos++;
      if (value() === '<') {
        pos++; // consume '<'
        if (t.value === 'Array' || t.value === 'ReadonlyArray') {
          const item = parseType();
          if (value() !== '>') throw new Error(`Expected '>' for ${t.value} in ${filePath}`);
          pos++;
          return { type: 'array', item };
        }
        if (t.value === 'Record') {
          parseType(); // key constraint
          if (value() !== ',') throw new Error(`Expected ',' in Record<...> in ${filePath}`);
          pos++;
          const valueAst = parseType();
          if (value() !== '>') throw new Error(`Expected '>' for Record<...> in ${filePath}`);
          pos++;
          return { type: 'record', valueAst };
        }
        pos--; // step back to '<' for skipBalanced
        skipBalanced('<', '>');
        return { type: 'unknown', reason: `generic type '${t.value}<...>' is unsupported` };
      }
      return { type: 'named', name: t.value };
    }
    pos++;
    return { type: 'unknown', reason: `unsupported token '${t.value}'` };
  }

  function parsePostfix() {
    let base = parsePrimary();
    while (value() === '[' && value(1) === ']') {
      pos += 2;
      base = { type: 'array', item: base };
    }
    return base;
  }

  function parseIntersection() {
    const parts = [parsePostfix()];
    while (value() === '&') {
      pos++;
      parts.push(parsePostfix());
    }
    return parts.length === 1 ? parts[0] : { type: 'intersection', parts };
  }

  function parseType() {
    const parts = [parseIntersection()];
    while (value() === '|') {
      pos++;
      parts.push(parseIntersection());
    }
    return parts.length === 1 ? parts[0] : { type: 'union', parts };
  }

  function stripUndefined(ast) {
    if (ast.type !== 'union') return { ast, optional: false };
    const kept = ast.parts.filter((p) => p.type !== 'undefined');
    const optional = kept.length !== ast.parts.length;
    return { ast: kept.length === 1 ? kept[0] : { type: 'union', parts: kept }, optional };
  }

  function parseObjectBody() {
    // Opening '{' was already consumed.
    const members = [];
    const notes = [];
    let additionalProperties = null;
    while (pos < tokens.length && value() !== '}') {
      if (value() === ';' || value() === ',') {
        pos++;
        continue;
      }
      let visibility = null;
      while (['readonly', 'public', 'private', 'protected', 'abstract', 'static', 'declare'].includes(value())) {
        visibility = value() === 'private' || value() === 'protected' ? value() : visibility;
        pos++;
      }
      if (value() === '[') {
        let depth = 0;
        const bracketTokens = [];
        do {
          const tok = tokens[pos++];
          bracketTokens.push(tok.value);
          if (tok.value === '[') depth++;
          else if (tok.value === ']') depth--;
        } while (pos < tokens.length && depth > 0);
        if (bracketTokens.includes('in')) {
          notes.push('mapped type member is unsupported');
          if (value() === '?') pos++;
          if (value() === ':') {
            pos++;
            parseType();
          }
        } else {
          const isStringIndex = bracketTokens.some((v) => v === 'string' || v === 'number');
          if (!isStringIndex) notes.push('non-string index signature is unsupported');
          if (value() === '?') pos++;
          if (value() === ':') {
            pos++;
            additionalProperties = parseType();
          } else notes.push('malformed index signature');
        }
        if (value() === ';' || value() === ',') pos++;
        continue;
      }
      if (value() === '<' || value() === '(' || value() === '...') {
        notes.push(`unsupported member syntax near '${value()}'`);
        skipStatement();
        continue;
      }
      const keyToken = peek();
      if (!keyToken || !['id', 'str', 'num'].includes(keyToken.kind)) {
        notes.push(`unexpected token '${keyToken ? keyToken.value : 'EOF'}' in type body`);
        skipStatement();
        continue;
      }
      pos++;
      const key = String(keyToken.value);
      if (value() === '<') {
        skipGenericParams();
        notes.push(`generic method '${key}' is not a wire field`);
        skipStatement();
        continue;
      }
      if (value() === '(') {
        skipBalanced('(', ')');
        if (value() === ':') {
          pos++;
          parseType();
        }
        notes.push(`method signature '${key}' is not a wire field`);
        if (value() === ';' || value() === ',') pos++;
        continue;
      }
      let optional = false;
      if (value() === '?') {
        optional = true;
        pos++;
      }
      if (value() !== ':') {
        notes.push(`member '${key}' without ':' type annotation is unsupported`);
        skipStatement();
        continue;
      }
      pos++;
      const parsed = stripUndefined(parseType());
      optional = optional || parsed.optional;
      if (visibility !== 'private' && visibility !== 'protected') {
        members.push({ name: key, optional, ast: parsed.ast });
      }
      if (value() === ';' || value() === ',') pos++;
    }
    if (value() !== '}') throw new Error(`Expected '}' in ${filePath}`);
    pos++;
    return { type: 'object', members, notes, additionalPropertiesAst: additionalProperties };
  }

  function skipImport() {
    let inNamed = false;
    while (pos < tokens.length) {
      const t = tokens[pos++];
      if (t.value === '{') inNamed = true;
      else if (t.value === '}') inNamed = false;
      else if (t.kind === 'id' && inNamed && t.value !== 'type' && t.value !== 'as') externalNames.add(t.value);
      else if (t.kind === 'id' && inNamed && tokens[pos - 2]?.value === 'as') externalNames.add(t.value);
      if (t.value === 'from') {
        if (peek() && peek().kind === 'str') pos++;
        break;
      }
      if (t.kind === 'str' || t.value === ';') break;
    }
    if (value() === ';') pos++;
  }

  while (pos < tokens.length) {
    let exported = false;
    if (value() === 'export') {
      exported = true;
      pos++;
      if (value() === 'default') pos++;
    }
    if (value() === 'declare' || value() === 'abstract') {
      pos++;
      continue;
    }
    if (value() === 'import') {
      pos++;
      skipImport();
      continue;
    }
    if (value() === 'interface') {
      pos++;
      if (!peek() || peek().kind !== 'id') throw new Error(`Expected interface name in ${filePath}`);
      const name = peek().value;
      pos++;
      const generic = skipGenericParams();
      const extendsNames = [];
      if (value() === 'extends') {
        pos++;
        do {
          if (!peek() || peek().kind !== 'id') break;
          extendsNames.push(peek().value);
          pos++;
          if (skipGenericParams()) extendsNames.push('__generic_heritage__');
        } while (value() === ',' && (pos++, true));
      }
      if (value() !== '{') throw new Error(`Expected '{' for interface ${name}`);
      pos++;
      const ast = parseObjectBody();
      const existing = declarations.get(name);
      if (existing && existing.kind === 'interface') {
        existing.asts.push(ast);
        existing.extends.push(...extendsNames);
      } else {
        declarations.set(name, { kind: 'interface', asts: [ast], extends: extendsNames, exported, generic });
      }
      continue;
    }
    if (value() === 'type') {
      pos++;
      if (!peek() || peek().kind !== 'id') throw new Error(`Expected type alias name in ${filePath}`);
      const name = peek().value;
      pos++;
      const generic = skipGenericParams();
      if (value() !== '=') throw new Error(`Expected '=' in type alias ${name}`);
      pos++;
      const ast = parseType();
      if (value() === ';') pos++;
      declarations.set(name, { kind: 'type', ast, exported, generic });
      continue;
    }
    if (value() === 'enum') {
      pos++;
      if (!peek() || peek().kind !== 'id') throw new Error(`Expected enum name in ${filePath}`);
      const name = peek().value;
      pos++;
      const values = [];
      let nextNumeric = 0;
      let heterogeneous = false;
      if (value() !== '{') throw new Error(`Expected '{' for enum ${name}`);
      pos++;
      while (pos < tokens.length && value() !== '}') {
        if (value() === ',') {
          pos++;
          continue;
        }
        const keyToken = peek();
        pos++;
        if (value() === '=') {
          pos++;
          if (peek() && peek().kind === 'str') {
            values.push(peek().value);
            nextNumeric = null;
            pos++;
          } else {
            let sign = 1;
            if (value() === '-') {
              sign = -1;
              pos++;
            }
            const num = Number(peek().value) * sign;
            values.push(num);
            nextNumeric = num + 1;
            pos++;
          }
        } else {
          if (nextNumeric === null) {
            values.push(keyToken.value);
          } else {
            values.push(nextNumeric);
            nextNumeric++;
          }
        }
        if (value() === ',') pos++;
      }
      if (value() === '}') pos++;
      if (values.some((v) => typeof v !== typeof values[0])) heterogeneous = true;
      const numeric = typeof values[0] === 'number';
      declarations.set(name, {
        kind: 'enum',
        exported,
        generic: false,
        enumValues: heterogeneous ? null : values,
        enumKind: numeric ? 'number' : 'string',
      });
      continue;
    }
    if (value() === '{') skipBalanced('{', '}');
    else pos++;
  }

  const resolvedCache = new Map();
  const resolving = new Set();

  function baseNorm(kind) {
    return { kind, properties: {}, required: [], nullable: false, enum: null, format: null, items: null, additionalProperties: null, notes: [] };
  }

  function mergeObjectNorm(target, source) {
    for (const [k, v] of Object.entries(source.properties || {})) target.properties[k] = v;
    target.required = [...new Set([...target.required, ...(source.required || [])])].sort();
    for (const n of source.notes || []) if (!target.notes.includes(n)) target.notes.push(n);
    if (source.additionalProperties) target.additionalProperties = source.additionalProperties;
    target.nullable = target.nullable || Boolean(source.nullable);
  }

  function resolveDecl(name) {
    if (resolvedCache.has(name)) return resolvedCache.get(name);
    if (resolving.has(name)) return null;
    const decl = declarations.get(name);
    if (!decl) {
      const external = externalNames.has(name) || /^[A-Z]/.test(name);
      return { ...baseNorm('unsupported'), reason: external ? `unresolved or external type '${name}'` : `unknown type '${name}'` };
    }
    resolving.add(name);
    const out = baseNorm('object');
    resolvedCache.set(name, out);
    try {
      if (decl.generic) {
        Object.assign(out, baseNorm('unsupported'), { reason: `generic declaration '${name}' is unsupported` });
      } else if (decl.kind === 'enum') {
        if (!decl.enumValues) Object.assign(out, baseNorm('unsupported'), { reason: `heterogeneous enum '${name}' is unsupported` });
        else Object.assign(out, baseNorm(decl.enumKind), { enum: [...decl.enumValues] });
      } else if (decl.kind === 'type') {
        const resolved = resolveAst(decl.ast);
        Object.keys(out).forEach((k) => delete out[k]);
        Object.assign(out, resolved);
      } else {
        for (const ext of decl.extends) {
          if (ext === '__generic_heritage__') {
            out.notes.push('generic heritage is unsupported');
            continue;
          }
          const base = resolveDecl(ext);
          if (!base || (base.kind !== 'object' && Object.keys(base.properties || {}).length === 0)) {
            out.notes.push(`heritage '${ext}' could not be resolved as an object interface`);
          } else mergeObjectNorm(out, base);
        }
        for (const partAst of decl.asts) {
          const part = resolveAst(partAst);
          mergeObjectNorm(out, part);
        }
        out.notes.sort();
      }
    } finally {
      resolving.delete(name);
    }
    return out;
  }

  function resolveAst(ast) {
    if (!ast) return baseNorm('unsupported');
    if (ast.type === 'unknown') return { ...baseNorm('unsupported'), reason: ast.reason };
    if (ast.type === 'undefined') return baseNorm('undefined');
    if (ast.type === 'literal') return { ...baseNorm(ast.valueKind), enum: [ast.value] };
    if (ast.type === 'array') return { ...baseNorm('array'), items: resolveAst(ast.item) };
    if (ast.type === 'record') {
      const val = resolveAst(ast.valueAst);
      return { ...baseNorm('object'), additionalProperties: val, notes: ['Record<K,V> allows arbitrary keys not listed in properties'] };
    }
    if (ast.type === 'named') {
      if (['string', 'number', 'integer', 'boolean', 'object'].includes(ast.name)) return baseNorm(ast.name);
      if (ast.name === 'null') return { ...baseNorm('null'), nullable: true };
      return resolveDecl(ast.name);
    }
    if (ast.type === 'union') {
      const stripped = stripUndefined(ast);
      const cleanParts = stripped.ast.type === 'union' ? stripped.ast.parts : [stripped.ast];
      const nullCount = cleanParts.filter((p) => p.type === 'named' && p.name === 'null').length;
      const nonNull = cleanParts.filter((p) => !(p.type === 'named' && p.name === 'null'));
      if (nonNull.length === 1) {
        const resolved = resolveAst(nonNull[0]);
        if (nullCount === 0) return resolved;
        return { ...resolved, nullable: true };
      }
      const resolvedParts = nonNull.map((p) => resolveAst(p));
      const kinds = [...new Set(resolvedParts.map((p) => p.kind))];
      const allLiteralEnum = resolvedParts.every((p) => Array.isArray(p.enum) && p.enum.length === 1 && p.enum.every((v) => v !== null));
      if (allLiteralEnum && kinds.length === 1 && (kinds[0] === 'string' || kinds[0] === 'number' || kinds[0] === 'integer')) {
        const values = [...new Set(resolvedParts.flatMap((p) => p.enum))].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        return { ...baseNorm(kinds[0] === 'integer' && kinds[0] === 'number' ? 'number' : kinds[0]), enum: values, nullable: nullCount > 0 };
      }
      return { ...baseNorm('unsupported'), reason: `union of ${resolvedParts.map((p) => p.kind).join(' | ')} is unsupported` };
    }
    if (ast.type === 'intersection') {
      const parts = ast.parts.map((p) => resolveAst(p));
      const out = baseNorm('object');
      for (const part of parts) {
        if (part.kind !== 'object' && Object.keys(part.properties || {}).length === 0) {
          return { ...baseNorm('unsupported'), reason: 'non-object intersection is unsupported' };
        }
        mergeObjectNorm(out, part);
      }
      return out;
    }
    if (ast.type === 'object') {
      const out = baseNorm('object');
      for (const note of ast.notes || []) if (!out.notes.includes(note)) out.notes.push(note);
      for (const member of ast.members) {
        out.properties[member.name] = resolveAst(member.ast);
        if (!member.optional) out.required.push(member.name);
      }
      out.required.sort();
      if (ast.additionalPropertiesAst) {
        out.additionalProperties = resolveAst(ast.additionalPropertiesAst);
      }
      return out;
    }
    return { ...baseNorm('unsupported'), reason: 'unknown internal AST node' };
  }

  for (const name of declarations.keys()) resolveDecl(name);

  return {
    filePath,
    names: [...declarations.keys()].sort(),
    exportedNames: [...declarations.entries()].filter(([, d]) => d.exported).map(([n]) => n).sort(),
    getType: (name) => (declarations.has(name) ? resolveDecl(name) : null),
  };
}
