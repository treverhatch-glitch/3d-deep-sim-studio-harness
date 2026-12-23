/**
 * harness/cs-strip.mjs — strip C# comments and string/char literal text while preserving executable code inside
 * interpolated string holes ($"...", $@"...", @$"...", $"""...""", $$"""...""") and exact line breaks so
 * harness/engines/unity/unity.mjs#simPurity reports banned APIs at their original line numbers.
 */

function countRun(src, pos, ch) {
  let k = 0;
  while (pos + k < src.length && src[pos + k] === ch) k += 1;
  return k;
}

function scanPlainRaw(src, pos, q) {
  let out = ' '.repeat(q);
  let i = pos + q;
  while (i < src.length) {
    if (src[i] === '"') {
      const k = countRun(src, i, '"');
      if (k >= q) { out += ' '.repeat(k); i += k; break; }
      out += ' '.repeat(k); i += k; continue;
    }
    out += src[i] === '\n' ? '\n' : ' ';
    i += 1;
  }
  return { out, next: i };
}

function scanInterpRaw(src, pos, dollars, quotes) {
  let out = ' '.repeat(dollars + quotes);
  let i = pos + dollars + quotes;
  while (i < src.length) {
    if (src[i] === '"') {
      const k = countRun(src, i, '"');
      if (k >= quotes) { out += ' '.repeat(k); i += k; break; }
      out += ' '.repeat(k); i += k; continue;
    }
    if (src[i] === '{') {
      const k = countRun(src, i, '{');
      if (k >= dollars) {
        out += ' '.repeat(k);
        const hole = scanCode(src, i + k, dollars);
        out += hole.out;
        i = hole.next;
        continue;
      }
      out += ' '.repeat(k); i += k; continue;
    }
    out += src[i] === '\n' ? '\n' : ' ';
    i += 1;
  }
  return { out, next: i };
}

function scanInterp(src, pos, verbatim) {
  let out = verbatim ? '   ' : '  ';
  let i = pos + (verbatim ? 3 : 2);
  while (i < src.length) {
    const c = src[i];
    if (verbatim) {
      if (c === '"' && src[i + 1] === '"') { out += '  '; i += 2; continue; }
      if (c === '"') { out += ' '; i += 1; break; }
    } else {
      if (c === '\\') {
        out += src[i + 1] === '\n' ? ' \n' : '  ';
        i += Math.min(2, src.length - i);
        continue;
      }
      if (c === '"') { out += ' '; i += 1; break; }
      if (c === '\n') { out += '\n'; i += 1; break; }
    }
    if ((c === '{' || c === '}') && src[i + 1] === c) { out += '  '; i += 2; continue; }
    if (c === '{') {
      out += ' ';
      const hole = scanCode(src, i + 1, 1);
      out += hole.out;
      i = hole.next;
      continue;
    }
    out += c === '\n' ? '\n' : ' ';
    i += 1;
  }
  return { out, next: i };
}

function scanFormatSpec(src, pos, stopBraces) {
  let out = ' ';
  let i = pos + 1;
  while (i < src.length) {
    if (src[i] === '}') {
      const k = countRun(src, i, '}');
      if (k >= stopBraces) { out += ' '.repeat(stopBraces); i += stopBraces; break; }
      out += ' '.repeat(k); i += k; continue;
    }
    out += src[i] === '\n' ? '\n' : ' ';
    i += 1;
  }
  return { out, next: i };
}

function scanCode(src, pos, stopBraces) {
  let out = '';
  let i = pos;
  let braces = 0;
  let parens = 0;
  let brackets = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i += 1; continue; }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i += 1; }
      if (i < n) i += 2;
      continue;
    }
    if ((c === '$' && d === '@' && src[i + 2] === '"') || (c === '@' && d === '$' && src[i + 2] === '"')) {
      const r = scanInterp(src, i, true); out += r.out; i = r.next; continue;
    }
    if (c === '$') {
      const dollars = countRun(src, i, '$');
      if (src[i + dollars] === '"') {
        const quotes = countRun(src, i + dollars, '"');
        if (quotes >= 3) { const r = scanInterpRaw(src, i, dollars, quotes); out += r.out; i = r.next; continue; }
        if (dollars === 1) { const r = scanInterp(src, i, false); out += r.out; i = r.next; continue; }
      }
    }
    if (c === '@' && d === '"') {
      i += 2;
      while (i < n && !(src[i] === '"' && src[i + 1] !== '"')) {
        if (src[i] === '"') i += 1;
        out += src[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < n) i += 1;
      out += '""';
      continue;
    }
    if (c === '"') {
      const quotes = countRun(src, i, '"');
      if (quotes >= 3) { const r = scanPlainRaw(src, i, quotes); out += r.out; i = r.next; continue; }
    }
    if (c === '"' || c === "'") {
      const q = c; i += 1;
      while (i < n && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') i += 1; i += 1; }
      if (i < n && src[i] === q) i += 1;
      out += `${q}${q}`;
      continue;
    }
    if (stopBraces > 0) {
      if (c === '(') parens += 1;
      else if (c === ')') parens = Math.max(0, parens - 1);
      else if (c === '[') brackets += 1;
      else if (c === ']') brackets = Math.max(0, brackets - 1);
      else if (c === '{') braces += 1;
      else if (c === '}') {
        if (braces > 0) braces -= 1;
        else {
          const k = countRun(src, i, '}');
          if (k >= stopBraces) return { out: `${out}${' '.repeat(stopBraces)}`, next: i + stopBraces };
        }
      } else if (c === ':' && braces === 0 && parens === 0 && brackets === 0 && d !== ':') {
        const r = scanFormatSpec(src, i, stopBraces);
        return { out: out + r.out, next: r.next };
      } else if (c === ':' && d === ':') {
        out += '::'; i += 2; continue;
      }
    }
    out += c;
    i += 1;
  }
  return { out, next: i };
}

/** Strip C# comments and string literal text while retaining executable code inside interpolation holes. */
export const stripCs = (src) => scanCode(String(src || ''), 0, 0).out;

const TEXT = /@"(?:[^"]|"")*"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
const blank = (s) => s.replace(/[^\n]/g, ' ');

/** Where the statement or block that starts at `from` ends (in code whose strings are blanked). */
function statementEnd(mask, from) {
  let depth = 0;
  for (let i = from; i < mask.length; i += 1) {
    if (mask[i] === '(' || mask[i] === '{') depth += 1;
    else if (mask[i] === ')') depth -= 1;
    else if (mask[i] === '}') { depth -= 1; if (depth <= 0) return i + 1; }
    else if (mask[i] === ';' && !depth) return i + 1;
  }
  return mask.length;
}

/** C# whose comments are already gone, with what can never run blanked: `#if false` to its #else or #endif, and `if (false)`. */
export function liveCs(code) {
  const nesting = [];
  let out = code.split('\n').map((line) => {
    const word = /^\s*#\s*(if|elif|else|endif)\b\s*(.*)$/.exec(line);
    if (word?.[1] === 'if') nesting.push(word[2].trim() === 'false');
    else if (word?.[1] === 'endif') nesting.pop();
    else if (word && nesting.length) nesting[nesting.length - 1] = false;
    return nesting.includes(true) ? blank(line) : line;
  }).join('\n');
  const mask = out.replace(TEXT, blank);
  for (const m of mask.matchAll(/\bif\s*\(\s*false\s*\)/g)) {
    const end = statementEnd(mask, m.index + m[0].length);
    out = out.slice(0, m.index) + blank(out.slice(m.index, end)) + out.slice(end);
  }
  return out;
}
