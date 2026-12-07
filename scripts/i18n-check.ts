/**
 * Compare UI language files with English (the source of truth).
 *
 *   bun run i18n:check [lang]
 *   bun run i18n:check --pack <folder>
 *   bun run i18n:check --hardcoded [files...]
 *
 * Checks every namespace of `lang`, or of all languages under ui/src/locales
 * when omitted (English included). Lists missing keys, extra keys, keys whose
 * {{placeholders}} differ from English and values containing "(s)". Exits 1
 * when a language has missing keys, placeholder mismatches or "(s)" (extra
 * keys are only reported). It also warns, without failing, about a non-plural
 * key that puts a count placeholder next to a word ("{{count}} failed"): such
 * a number needs a plural group (`key_one`/`key_other`, plus `_few` for ro)
 * and must be passed as `count`. PLURAL_ALLOWLIST silences genuine non-counts.
 *
 * `--pack <folder>` checks an external language pack (the folder an operator
 * installs as `<DATA_DIR>/locales/<code>/`) the same way, plus the rules the
 * board enforces when serving it: manifest, file size, symlinks, string values.
 *
 * `--hardcoded` lists likely untranslated user-facing literals in
 * `ui/src/**\/*.tsx` (or the given files) as `file:line: text`. It is a
 * heuristic report, skips test files and lines with `// i18n-ignore`, and
 * always exits 0.
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import {
  LOCALE_CODE_PATTERN,
  LOCALE_FILE_MAX_BYTES,
  LOCALE_NAMESPACE_PATTERN,
  describeLocaleContentError,
  describeManifestError,
} from '../src/lib/locale-pack-rules.ts';

const LOCALES_DIR = join(import.meta.dir, '..', 'ui', 'src', 'locales');
const SOURCE_LANGUAGE = 'en';
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

/** Placeholder names that stand for a number; a word on either side flags them. */
const COUNT_NAMES = new Set(['count', 'n', 'total']);
/**
 * Other names that carry a number of things; only "{{name}} word" flags them
 * (a word before them is usually a label, as in "importance {{value}}").
 */
const COUNT_NAMES_BEFORE_WORD = new Set([
  'value',
  'tokens',
  'applied',
  'priced',
  'unpriced',
  'formatted',
  'done',
  'loaded',
  'shown',
  'hidden',
  'rest',
  'extra',
  'selected',
  'processed',
  'approved',
  'rejected',
  'failed',
  'skipped',
  'covered',
  'discovered',
  'proposed',
  'completed',
  'used',
  'remaining',
  'min',
  'max',
]);

/** `namespace:key` values the plural warning skips, with the reason. */
const PLURAL_ALLOWLIST: { key: string; reason: string }[] = [
  {
    key: 'admin-providers:usage.capacityLeft',
    reason: 'unitless relative capacity estimate, no counted noun',
  },
  {
    key: 'admin-providers:credits.usedOf',
    reason: 'money amounts, not a count',
  },
  { key: 'workspace-tabs:json.loaded', reason: 'byte sizes, not a count' },
  {
    key: 'account-security:appPin.setHint',
    reason: 'range modifier ("a 4–16 digit PIN")',
  },
  {
    key: 'account-security:duress.setHint',
    reason: 'range modifier ("a 4–16 digit PIN")',
  },
  {
    key: 'task-detail:usage.in',
    reason: 'compact token total followed by a direction word ("12k in")',
  },
  {
    key: 'task-detail:usage.out',
    reason: 'compact token total followed by a direction word ("3k out")',
  },
  {
    key: 'objectives:runs.stepTokens',
    reason: 'compact token total followed by the abbreviation "tok"',
  },
  {
    key: 'objectives:card.ago.minutes',
    reason: 'abbreviated time unit ("5m ago")',
  },
  {
    key: 'objectives:card.ago.hours',
    reason: 'abbreviated time unit ("5h ago")',
  },
  {
    key: 'objectives:card.ago.days',
    reason: 'abbreviated time unit ("5d ago")',
  },
];

type Flat = Map<string, string>;

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function flatten(value: unknown, prefix: string, out: Flat): Flat {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out);
    }
  } else {
    out.set(prefix, typeof value === 'string' ? value : String(value));
  }
  return out;
}

function namespaces(dir: string): string[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json') && file !== 'manifest.json')
    .map((file) => file.slice(0, -'.json'.length));
}

function placeholders(text: string, plural: boolean): string {
  const names = new Set(
    [...text.matchAll(/\{\{\s*([^}\s,]+)[^}]*\}\}/g)].map((m) => m[1]),
  );
  // Plural forms may drop {{count}} ("one item" instead of "1 item").
  if (plural) names.delete('count');
  return [...names].sort().join(', ');
}

/**
 * Keys `lang` must define: the English keys, with every plural group
 * (`x_one`/`x_other`) expanded to the plural categories of `lang`.
 */
function expectedKeys(en: Flat, lang: string): Map<string, string> {
  const categories = new Intl.PluralRules(lang).resolvedOptions()
    .pluralCategories;
  const expected = new Map<string, string>();
  for (const key of en.keys()) {
    if (!PLURAL_SUFFIX.test(key)) {
      expected.set(key, key);
      continue;
    }
    const base = key.replace(PLURAL_SUFFIX, '');
    if (!en.has(`${base}_other`)) {
      expected.set(key, key);
      continue;
    }
    for (const category of categories) {
      expected.set(`${base}_${category}`, `${base}_other`);
    }
  }
  return expected;
}

/** The first count placeholder of `text` that touches a word, if any. */
function countPlaceholder(text: string): string | undefined {
  for (const match of text.matchAll(/\{\{\s*([^}\s,]+)[^}]*\}\}/g)) {
    const name = match[1];
    const always = COUNT_NAMES.has(name);
    if (!always && !COUNT_NAMES_BEFORE_WORD.has(name)) continue;
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (
      (always && /\p{L}{2,}\s+$/u.test(before)) ||
      /^\s+\p{L}{2,}/u.test(after)
    ) {
      return name;
    }
  }
  return undefined;
}

function isAllowlisted(ns: string, key: string): boolean {
  return PLURAL_ALLOWLIST.some((entry) => entry.key === `${ns}:${key}`);
}

/** Why the board would refuse to read a pack file (empty when fine or absent). */
function describeFileProblem(path: string): string {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return '';
  }
  if (!stat.isFile()) return 'is a symlink or not a regular file';
  if (stat.size > LOCALE_FILE_MAX_BYTES) {
    return `is larger than ${LOCALE_FILE_MAX_BYTES} bytes`;
  }
  return '';
}

/**
 * Compare the files in `dir` with English. `pack` also applies the board's
 * serving rules (what `GET /api/locales` and `/api/locales/:code/:ns` refuse).
 */
function checkLanguage(
  lang: string,
  dir: string,
  pack = false,
): { errors: number; extras: number; warnings: number } {
  let errors = 0;
  let extras = 0;
  let warnings = 0;
  const report = (kind: string, ns: string, key: string, detail = '') => {
    console.log(`  ${kind} ${lang}/${ns}: ${key}${detail}`);
  };

  const manifestPath = join(dir, 'manifest.json');
  const manifestProblem = pack ? describeFileProblem(manifestPath) : '';
  let manifest: unknown = null;
  if (!manifestProblem) {
    try {
      manifest = readJson(manifestPath);
    } catch {
      // Missing or malformed: reported below.
    }
  }
  const manifestError =
    manifestProblem || describeManifestError(manifest, lang);
  if (manifestError) {
    console.log(`  invalid ${lang}/manifest.json: ${manifestError}`);
    errors++;
  }
  if (pack) {
    if (!LOCALE_CODE_PATTERN.test(lang)) {
      console.log(
        `  invalid code "${lang}": must match ${LOCALE_CODE_PATTERN}`,
      );
      errors++;
    }
    for (const file of readdirSync(dir)) {
      const ns = file.slice(0, -'.json'.length);
      if (!file.endsWith('.json') || file === 'manifest.json') continue;
      let problem = LOCALE_NAMESPACE_PATTERN.test(ns)
        ? describeFileProblem(join(dir, file))
        : `namespace must match ${LOCALE_NAMESPACE_PATTERN}`;
      if (!problem) {
        try {
          problem = describeLocaleContentError(readJson(join(dir, file))) ?? '';
        } catch {
          problem = 'is not valid JSON';
        }
      }
      if (problem) {
        console.log(`  invalid ${lang}/${file}: ${problem}`);
        errors++;
      }
    }
  }

  const sourceDir = join(LOCALES_DIR, SOURCE_LANGUAGE);
  const sourceNamespaces = namespaces(sourceDir);
  for (const ns of sourceNamespaces) {
    const en = flatten(readJson(join(sourceDir, `${ns}.json`)), '', new Map());
    const file = join(dir, `${ns}.json`);
    const translated = new Map<string, string>();
    try {
      if (existsSync(file)) flatten(readJson(file), '', translated);
    } catch (err) {
      // Malformed JSON: in pack mode already reported as invalid above.
      if (!pack) throw err;
    }
    const expected = expectedKeys(en, lang);

    for (const [key, sourceKey] of expected) {
      const text = translated.get(key);
      if (text === undefined) {
        report('missing', ns, key);
        errors++;
        continue;
      }
      const plural = PLURAL_SUFFIX.test(key);
      const want = placeholders(en.get(sourceKey) ?? '', plural);
      const have = placeholders(text, plural);
      if (want !== have) {
        report(
          'placeholders',
          ns,
          key,
          ` has {${have}}, English has {${want}}`,
        );
        errors++;
      }
    }
    for (const [key, text] of translated) {
      if (!expected.has(key)) {
        report('extra', ns, key);
        extras++;
      }
      if (text.includes('(s)')) {
        report('"(s)"', ns, key, ' use a plural group (key_one/key_other)');
        errors++;
      }
      const name = PLURAL_SUFFIX.test(key) ? undefined : countPlaceholder(text);
      if (name && !isAllowlisted(ns, key)) {
        report(
          'plural?',
          ns,
          key,
          ` {{${name}}} sits next to a word: make it a plural group and pass the number as count`,
        );
        warnings++;
      }
    }
  }
  for (const ns of namespaces(dir)) {
    if (!sourceNamespaces.includes(ns)) {
      report('extra namespace', ns, '(no English file)');
      extras++;
    }
  }
  return { errors, extras, warnings };
}

function checkPack(folder: string): number {
  const dir = resolve(folder);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(`Not a folder: ${folder}`);
    return 1;
  }
  const lang = basename(dir);
  console.log(`${lang} (pack):`);
  const { errors, extras, warnings } = checkLanguage(lang, dir, true);
  console.log(
    `  ${errors} error(s), ${extras} extra key(s), ${warnings} warning(s)`,
  );
  return errors > 0 ? 1 : 0;
}

const UI_SRC_DIR = join(import.meta.dir, '..', 'ui', 'src');
const TEST_FILE = /(\.(test|vitest)\.|(^|\/)ui\/src\/test\/)/;
const LETTER = /\p{L}/u;
const ATTRIBUTE_LITERAL =
  /\b(?:placeholder|title|aria-label|alt)=(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)')\s*\})/g;
const TOAST_LITERAL =
  /\btoast(?:\.\w+)?\(\s*(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)/g;
// Text after a tag's `>` (not `=>`/`->`) that starts with a letter.
const JSX_TEXT = /(?<![=-])>\s*(\p{L}[^<>{}=;]*)(?=<|$)/gu;
// Code, not text: `a.b`, `f(`, brackets, quotes or backticks.
const CODE_LIKE = /[\w)]\(|\w\.[A-Za-z_]{2,}|[\[\]"`]/;
// A line of plain prose in multi-line JSX: capitalised, no code punctuation.
const PROSE_LINE = /^\p{Lu}[\p{L}\p{N}'\u2019 .,!?:-]*[\p{L}.!?:]$/u;

function isUiSourceFile(file: string): boolean {
  return file.endsWith('.tsx') && !TEST_FILE.test(file.replaceAll('\\', '/'));
}

function* walkTsx(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walkTsx(path);
    else if (isUiSourceFile(path)) yield path;
  }
}

/** Likely untranslated literals on one source line. */
function hardcodedLiterals(line: string): string[] {
  if (line.includes('// i18n-ignore')) return [];
  const found: string[] = [];
  for (const re of [ATTRIBUTE_LITERAL, TOAST_LITERAL]) {
    for (const match of line.matchAll(re)) {
      const text = match.slice(1).find((group) => group !== undefined) ?? '';
      if (LETTER.test(text)) found.push(text.trim());
    }
  }
  const trimmed = line.trim();
  if (/^(\/\/|\/?\*|import |export )/.test(trimmed)) return found;
  for (const match of line.matchAll(JSX_TEXT)) {
    if (!CODE_LIKE.test(match[1])) found.push(match[1].trim());
  }
  if (/\p{L}+\s+\p{L}+|[.!?:]$/u.test(trimmed) && PROSE_LINE.test(trimmed)) {
    found.push(trimmed);
  }
  return found;
}

function reportHardcoded(files: string[]): number {
  const root = join(UI_SRC_DIR, '..', '..');
  const targets = files.length
    ? files.map((file) => resolve(file)).filter(isUiSourceFile)
    : [...walkTsx(UI_SRC_DIR)].sort();
  for (const file of targets) {
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      continue; // deleted or unreadable file: nothing to report
    }
    source.split('\n').forEach((line, index) => {
      for (const text of hardcodedLiterals(line)) {
        console.log(`${relative(root, file)}:${index + 1}: ${text}`);
      }
    });
  }
  return 0;
}

function main(): number {
  if (process.argv[2] === '--hardcoded') {
    return reportHardcoded(process.argv.slice(3));
  }
  if (process.argv[2] === '--pack') {
    const folder = process.argv[3];
    if (!folder) {
      console.error('Usage: bun run i18n:check --pack <folder>');
      return 1;
    }
    return checkPack(folder);
  }
  const requested = process.argv[2];
  const all = readdirSync(LOCALES_DIR).filter((entry) =>
    statSync(join(LOCALES_DIR, entry)).isDirectory(),
  );
  if (requested && !all.includes(requested)) {
    console.error(
      `Unknown language "${requested}". Available: ${all.join(', ')}`,
    );
    return 1;
  }
  const languages = requested ? [requested] : all;
  let failed = false;
  for (const lang of languages) {
    console.log(`${lang}:`);
    const { errors, extras, warnings } = checkLanguage(
      lang,
      join(LOCALES_DIR, lang),
    );
    console.log(
      `  ${errors} error(s), ${extras} extra key(s), ${warnings} warning(s)`,
    );
    if (errors > 0) failed = true;
  }
  return failed ? 1 : 0;
}

process.exit(main());
