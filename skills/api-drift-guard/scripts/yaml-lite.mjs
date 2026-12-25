// Zero-dependency YAML subset parser for OpenAPI/Swagger documents.
// Supports block maps/sequences, flow arrays/objects, quoted/plain scalars, and
// block description strings. Rejects anchors, aliases, merge keys, and custom tags.

export class YamlLiteError extends Error {}

function stripComment(line) {
  let single = false;
  let double = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (double && ch === '\\') {
      i++;
      continue;
    }
    if (single && ch === "'") {
      if (line[i + 1] === "'") i++;
      else single = false;
      continue;
    }
    if (!single && ch === '"') double = !double;
    else if (!double && ch === "'") single = true;
    else if (!single && !double && ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitPair(text, lineNo) {
  let single = false;
  let double = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (double && ch === '\\') {
      i++;
      continue;
    }
    if (single && ch === "'") {
      if (text[i + 1] === "'") i++;
      else single = false;
      continue;
    }
    if (!single && ch === '"') {
      double = !double;
      continue;
    }
    if (double) continue;
    if (ch === "'") {
      single = true;
      continue;
    }
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    else if (ch === ':' && depth === 0 && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      return [text.slice(0, i).trim(), text.slice(i + 1).trim()];
    }
  }
  throw new YamlLiteError(`Unsupported YAML mapping entry at line ${lineNo}: ${text}`);
}

function isSeqItem(text) {
  return text === '-' || text.startsWith('- ');
}

function parseQuoted(str, lineNo) {
  const q = str[0];
  if (q === "'") {
    if (!str.endsWith("'") || str.length < 2) throw new YamlLiteError(`Unclosed quote at line ${lineNo}`);
    return str.slice(1, -1).replace(/''/g, "'");
  }
  try {
    return JSON.parse(str);
  } catch {
    throw new YamlLiteError(`Invalid double-quoted string at line ${lineNo}`);
  }
}

function scalarFromBare(raw, lineNo) {
  const s = raw.trim();
  if (!s) return '';
  if (/^[&*!]/.test(s)) {
    throw new YamlLiteError(`Unsupported YAML anchor/alias/tag at line ${lineNo}: ${s.slice(0, 24)}`);
  }
  if (/^(null|Null|NULL|~)$/.test(s)) return null;
  if (/^(true|True|TRUE)$/.test(s)) return true;
  if (/^(false|False|FALSE)$/.test(s)) return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s)) return Number(s);
  if (s.startsWith('[') || s.startsWith('{')) return parseFlow(s, lineNo);
  if (s[0] === "'" || s[0] === '"') return parseQuoted(s, lineNo);
  return s;
}

function parseFlow(input, lineNo) {
  let pos = 0;
  function skipWs() {
    while (pos < input.length && /\s/.test(input[pos])) pos++;
  }
  function parseKey() {
    skipWs();
    if (input[pos] === "'" || input[pos] === '"') {
      const q = input[pos++];
      let raw = q;
      while (pos < input.length) {
        const ch = input[pos++];
        raw += ch;
        if (q === "'" && ch === "'" && input[pos] === "'") {
          raw += input[pos++];
        } else if (ch === q) {
          return parseQuoted(raw, lineNo);
        } else if (q === '"' && ch === '\\' && pos < input.length) {
          raw += input[pos++];
        }
      }
      throw new YamlLiteError(`Unclosed flow key at line ${lineNo}`);
    }
    const start = pos;
    while (pos < input.length && input[pos] !== ':') pos++;
    return input.slice(start, pos).trim();
  }
  function value() {
    skipWs();
    const ch = input[pos];
    if (ch === '[') {
      pos++;
      const arr = [];
      skipWs();
      if (input[pos] === ']') {
        pos++;
        return arr;
      }
      for (;;) {
        arr.push(value());
        skipWs();
        if (input[pos] === ']') {
          pos++;
          return arr;
        }
        if (input[pos] !== ',') throw new YamlLiteError(`Expected ',' or ']' in flow array at line ${lineNo}`);
        pos++;
      }
    }
    if (ch === '{') {
      pos++;
      const obj = {};
      skipWs();
      if (input[pos] === '}') {
        pos++;
        return obj;
      }
      for (;;) {
        const key = String(parseKey());
        skipWs();
        if (input[pos++] !== ':') throw new YamlLiteError(`Expected ':' in flow object at line ${lineNo}`);
        if (Object.hasOwn(obj, key)) throw new YamlLiteError(`Duplicate flow key '${key}' at line ${lineNo}`);
        obj[key] = value();
        skipWs();
        if (input[pos] === '}') {
          pos++;
          return obj;
        }
        if (input[pos] !== ',') throw new YamlLiteError(`Expected ',' or '}' in flow object at line ${lineNo}`);
        pos++;
      }
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      let raw = q;
      pos++;
      while (pos < input.length) {
        const c = input[pos++];
        raw += c;
        if (q === "'" && c === "'" && input[pos] === "'") {
          raw += input[pos++];
        } else if (c === q) {
          return parseQuoted(raw, lineNo);
        } else if (q === '"' && c === '\\' && pos < input.length) {
          raw += input[pos++];
        }
      }
      throw new YamlLiteError(`Unclosed flow string at line ${lineNo}`);
    }
    const start = pos;
    while (pos < input.length && !',]}'.includes(input[pos])) pos++;
    return scalarFromBare(input.slice(start, pos), lineNo);
  }
  const result = value();
  skipWs();
  if (pos !== input.length) throw new YamlLiteError(`Unexpected flow content at line ${lineNo}`);
  return result;
}

function tokenize(text) {
  const rawLines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const tokens = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const leading = raw.match(/^[ \t]*/)[0];
    if (leading.includes('\t')) throw new YamlLiteError(`Tab indentation is unsupported at line ${i + 1}`);
    const trimmedRaw = raw.trim();
    if (!trimmedRaw || trimmedRaw === '---' || trimmedRaw === '...') continue;
    const clean = stripComment(raw).trimEnd();
    if (!clean.trim()) continue;
    const indent = clean.length - clean.trimStart().length;
    tokens.push({ indent, text: clean.slice(indent), line: i + 1 });
  }
  return tokens;
}

export function parseYaml(text) {
  const tokens = tokenize(text);

  function block(pos, indent) {
    const t = tokens[pos];
    if (!t || t.indent < indent) return { value: null, pos };
    if (isSeqItem(t.text)) return sequence(pos, t.indent);
    return mapping(pos, t.indent, null, 0);
  }

  function sequence(pos, indent) {
    const out = [];
    while (pos < tokens.length && tokens[pos].indent === indent && isSeqItem(tokens[pos].text)) {
      const t = tokens[pos];
      const afterDash = t.text.slice(1);
      const rest = afterDash.trimStart();
      const contentIndent = indent + 1 + (afterDash.length - rest.length);
      pos++;
      if (!rest) {
        if (pos < tokens.length && tokens[pos].indent > indent) {
          const child = block(pos, tokens[pos].indent);
          out.push(child.value);
          pos = child.pos;
        } else out.push(null);
      } else if (looksLikePair(rest)) {
        const child = mapping(pos, contentIndent, rest, t.line, indent);
        out.push(child.value);
        pos = child.pos;
      } else {
        out.push(scalarFromBare(rest, t.line));
        if (pos < tokens.length && tokens[pos].indent > indent) {
          throw new YamlLiteError(`Unsupported sequence item continuation at line ${tokens[pos].line}`);
        }
      }
    }
    return { value: out, pos };
  }

  function looksLikePair(text) {
    try {
      splitPair(text, 0);
      return true;
    } catch {
      return false;
    }
  }

  function mapping(pos, indent, firstText, firstLine, seqIndent = -1) {
    const obj = {};
    let pending = firstText !== null ? { text: firstText, line: firstLine } : null;
    for (;;) {
      let text;
      let lineNo;
      if (pending) {
        ({ text, line: lineNo } = pending);
        pending = null;
      } else {
        if (pos >= tokens.length || tokens[pos].indent <= seqIndent) break;
        if (tokens[pos].indent < indent) break;
        if (tokens[pos].indent > indent) {
          throw new YamlLiteError(`Unexpected indentation at line ${tokens[pos].line}`);
        }
        if (isSeqItem(tokens[pos].text)) break;
        text = tokens[pos].text;
        lineNo = tokens[pos].line;
        pos++;
      }
      const [rawKey, valueText] = splitPair(text, lineNo);
      const key = rawKey[0] === "'" || rawKey[0] === '"' ? String(parseQuoted(rawKey, lineNo)) : rawKey;
      if (!key) throw new YamlLiteError(`Empty YAML key at line ${lineNo}`);
      if (key === '<<') throw new YamlLiteError(`YAML merge keys are unsupported at line ${lineNo}`);
      if (Object.hasOwn(obj, key)) throw new YamlLiteError(`Duplicate YAML key '${key}' at line ${lineNo}`);
      let value;
      if (!valueText) {
        if (pos < tokens.length && tokens[pos].indent > indent) {
          const child = block(pos, tokens[pos].indent);
          value = child.value;
          pos = child.pos;
        } else value = null;
      } else if (/^[|>][+-]?$/.test(valueText)) {
        const parts = [];
        while (pos < tokens.length && tokens[pos].indent > indent) {
          parts.push(tokens[pos].text);
          pos++;
        }
        value = valueText[0] === '>' ? parts.join(' ') : parts.join('\n');
      } else {
        value = scalarFromBare(valueText, lineNo);
      }
      obj[key] = value;
    }
    return { value: obj, pos };
  }

  if (tokens.length === 0) return null;
  const result = block(0, tokens[0].indent);
  if (result.pos !== tokens.length) {
    throw new YamlLiteError(`Unparsed YAML content at line ${tokens[result.pos].line}`);
  }
  return result.value;
}
