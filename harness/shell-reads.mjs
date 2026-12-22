/**
 * harness/shell-reads.mjs — what a shell command (Bash or PowerShell) reads, for the path guard (.claude/hooks/guard-paths.mjs).
 *   secretIn(command)    the file with keys or tokens the command names, or null
 *   readsOf(command)     the paths its read commands name (cat, type, Get-Content, grep, ls, ...)
 *   SECRET, GENERATED    the two path rules, also for the Read, Grep and Glob tools
 * Every line, pipe, subshell and quoted program (node -e "...") is looked at. A secret is refused whatever the command is,
 * but for the few that cannot print a file's text: a list of the commands that can has no end. It is a seat belt against a
 * careless read, not a jail: a name put together at run time gets past it. Keys an agent must not have are kept from its
 * environment and its folders (docs/SECURITY.md).
 */
const NAMES = ['.env', '.studio-owner', 'owner-ed25519.pem', 'studio-ed25519.pem'];
export const SECRET = new RegExp(String.raw`(^|[\/\\])(\.env(\.(?!example$)[\w.-]+)?|\.studio-owner|owner-ed25519\.pem|studio-ed25519\.pem)`
  + String.raw`([\/\\]|$)`
  + String.raw`|(^|[\/\\])\.studio[\/\\]keys([\/\\]|$)`, 'i');
/** Generated folders. A package's own source, Library/PackageCache/<package>/..., is the one part worth a read. */
export const GENERATED = /(^|[/\\])(node_modules|build|dist|\.godot|\.import|Library(?![/\\]PackageCache[/\\]\w))([/\\]|$)/;

const READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'grep', 'rg', 'find', 'ls', 'tree', 'wc', 'sed', 'awk', 'cp', 'mv',
  'base64', 'xxd',
  'od', 'strings', 'source', '.', 'nl', 'tac', 'type', 'dir', 'copy', 'findstr', 'get-content', 'gc', 'get-childitem', 'gci',
    'select-string',
  'sls', 'copy-item', 'cpi']);
/** Their first argument that is not an option is a pattern, not a file. */
const PATTERN_FIRST = new Set(['grep', 'rg', 'sed', 'awk', 'findstr', 'select-string', 'sls']);
/** They name a file and cannot print what is in it. */
const HARMLESS = new Set(['echo', 'printf', 'test', 'touch', 'stat', 'mkdir', 'cd', 'chmod', 'rm', 'true', 'test-path', 'remove-item',
  'new-item',
  'write-output', 'write-host', 'del']);
const HARMLESS_GIT = new Set(['status', 'check-ignore', 'rm', 'commit', 'branch', 'tag', 'push', 'fetch']);
/** Words in front of the command itself. */
const BEFORE = new Set(['sudo', 'env', 'command', 'time', 'xargs', 'exec', 'nohup', 'then', 'do', 'else', 'if', 'while', '!', '&']);
const INTERPRETER = /(^|[\s|;&/\\])(node|deno|bun|python[\d.]*|perl|ruby|php|bash|sh|zsh|pwsh|powershell)(\.exe)?(\s|$)/i;

/** Text no shell runs: the body of a document written with <<, and the words of a commit, a title or a note. */
function withoutProse(command) {
  return command
    .replace(/([^\n]*)<<-?\s*(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3(?=\s|$)/g,
      (all, before, _q, _w, after) => (INTERPRETER.test(`${before} ${after}`) ? all : `${before} ${after}`))
    .replace(/(\s(?:-m|--message|--title|--body|--note|--why|--reason))(?:=|\s+)(?:'[^']*'|"(?:[^"`$\\]|\\.|\$(?!\())*")/g, '$1 text');
}

/** The simple commands of a command line: [{ name, words }], words without their quotes. */
function commandsOf(command) {
  const text = withoutProse(String(command || '')).replace(/[\\`]\r?\n/g, ' ').replace(/""|''/g, '');
  return text.split(/[\r\n;&|(){}`]|\$\(/).map((part) => {
    const isTest = /^\s*(\[\[?|then\s+\[|if\s+\[\[?)\s/.test(part);
    const words = part.split(/[\s'",<>]+/).filter(Boolean);
    while (words.length && (BEFORE.has(words[0]) || /^\w+=/.test(words[0]))) {
      const [, value] = /^\w+=(.*)$/.exec(words[0]) || [];
      words.shift();
      if (value) words.push(value);
    }
    const name = isTest ? 'test' : String(words[0] || '').split(/[/\\]/).pop().toLowerCase().replace(/\.exe$/, '')
      || String(words[0] || '');
    return { name, words };
  }).filter((c) => c.words.length);
}

const harmless = (c) => HARMLESS.has(c.name) || (c.name === 'git' && HARMLESS_GIT.has(c.words.slice(1).find((w) => !w.startsWith('-'))));

/** The words that may be files: options and a search pattern left out. */
function filesOf(c) {
  const rest = c.words.slice(1).filter((w) => !/^-/.test(w));
  return PATTERN_FIRST.has(c.name) && !c.words.some((w) => /^-(e|f|Pattern|Path)$/i.test(w)) ? rest.slice(1) : rest;
}

/** A name with * ? or [..] that a file with keys answers to (.e*, owner-*.pem); a bare * is not one. */
function globHit(word) {
  const base = word.split(/[/\\]/).pop();
  if (!/[*?[]/.test(base) || !/^\.\w|pem|owner|ed25519/i.test(base)) return false;
  const re = new RegExp(`^${base.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  return NAMES.some((n) => re.test(n));
}

export function secretIn(command) {
  for (const c of commandsOf(command)) {
    if (harmless(c)) continue;
    const words = PATTERN_FIRST.has(c.name) ? filesOf(c) : c.words.flatMap((w) => (w.startsWith('-') ? [] : w.split(/[=:]/)));
    const hit = words.find((w) => { try { return SECRET.test(w) || globHit(w); } catch { return SECRET.test(w); } });
    if (hit) return hit;
  }
  return null;
}

export const readsOf = (command) => commandsOf(command).filter((c) => READERS.has(c.name)).flatMap(filesOf);
