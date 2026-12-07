import { Lexicon } from './lexicon.js';
import type { Entry, Term } from './lexicon.js';
import { canonical, Source } from './source.js';
import type { Span } from './source.js';
import { split } from './segments.js';
import type { BatchItem, DictionaryData } from '../io/schema.js';

interface Usage {
  caseId: string;
  side: 'listing' | 'certificate';
  span: Span;
  candidates: string[];
}

interface AliasHealth {
  alias: string;
  codes: string[];
  usageCount: number;
  examples: Usage[];
  hiddenBy: string[];
}

interface LabelCoverage {
  label: string;
  recognized: number;
  unresolved: number;
  examples: Array<{ caseId: string; side: Usage['side']; span: Span }>;
}

const labelled = new RegExp(
  '(材质|成分|结构|产地|颜色|色泽|外观|处理)[:为是]+', 'g'
);

function aliasCatalogue(entries: Entry[]): Map<string, AliasHealth> {
  const map = new Map<string, AliasHealth>();
  for (const entry of entries) {
    const aliases = [...new Set(entry.aliases.map(canonical))];
    for (const alias of aliases) {
      const before = map.get(alias) ?? { alias, codes: [], usageCount: 0, examples: [], hiddenBy: [] };
      before.codes.push(entry.code);
      map.set(alias, before);
    }
  }
  const list = [...map.keys()];
  for (const [alias, data] of map) {
    data.hiddenBy = list.filter((long) => long !== alias && long.includes(alias)).sort()
      .slice(0, 20);
    data.codes.sort();
  }
  return map;
}

function uses(
  source: Source, terms: Term[], aliases: Map<string, AliasHealth>, caseId: string, side: Usage['side']
): void {
  for (const found of terms) {
    const alias = source.value.slice(found.start, found.end);
    const entry = aliases.get(alias);
    if (!entry) {
      continue;
    }
    entry.usageCount += 1;
    if (entry.examples.length < 3) {
      entry.examples.push({ caseId, side, span: source.span(found.start, found.end), candidates: found.candidates });
    }
  }
}

function labelRanges(text: string, start: number, end: number) {
  const markers = [...text.slice(start, end).matchAll(labelled)];
  return markers.map((marker, index) => ({
    label: marker[1],
    labelStart: start + marker.index!,
    start: start + marker.index! + marker[0].length,
    end: index + 1 < markers.length ? start + markers[index + 1].index! : end
  }));
}

function isLabelMatch(label: string, term: Term): boolean {
  switch (label) {
    case '材质':
    case '成分':
    case '结构':
      return term.kind === 'material';
    case '产地':
      return term.kind === 'origin';
    case '颜色':
    case '色泽':
    case '外观':
      return term.kind === 'appearance';
    default:
      return term.kind === 'treatment';
  }
}

export function vocabularyHealth(items: BatchItem[], dictionary: DictionaryData) {
  const lexicon = new Lexicon(dictionary.revision, dictionary.entries);
  const aliases = aliasCatalogue(dictionary.entries);
  const coverage = new Map<string, LabelCoverage>();
  for (const item of items) {
    for (const side of ['listing', 'certificate'] as const) {
      const source = new Source(item[side]);
      for (const segment of split(source.value).segments) {
        const terms = lexicon.scan(source.value, segment.start, segment.end);
        uses(source, terms, aliases, item.caseId, side);
        for (const field of labelRanges(source.value, segment.start, segment.end)) {
          const row = coverage.get(field.label) ?? {
            label: field.label, recognized: 0, unresolved: 0, examples: []
          };
          const found = terms.some((term) => field.start <= term.start && term.end <= field.end &&
            term.candidates.length === 1 && isLabelMatch(field.label, term));
          if (found) {
            row.recognized += 1;
          } else {
            row.unresolved += 1;
            if (row.examples.length < 5) {
              row.examples.push({ caseId: item.caseId, side, span: source.span(field.labelStart, field.end) });
            }
          }
          coverage.set(row.label, row);
        }
      }
    }
  }
  return {
    dictionaryRevision: lexicon.revision,
    examinedCases: items.length,
    labels: [...coverage.values()].sort((a, b) => b.unresolved - a.unresolved || a.label.localeCompare(b.label)),
    ambiguous: [...aliases.values()].filter((row) => row.codes.length > 1)
      .sort((a, b) => b.usageCount - a.usageCount || a.alias.localeCompare(b.alias)),
    shadowed: [...aliases.values()].filter((row) => row.hiddenBy.length && row.usageCount === 0)
      .map((row) => ({ alias: row.alias, codes: row.codes, hiddenBy: row.hiddenBy })),
    unused: [...aliases.values()].filter((row) => row.usageCount === 0).length
  };
}
