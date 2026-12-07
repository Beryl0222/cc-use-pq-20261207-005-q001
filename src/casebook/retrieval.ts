import { Source } from '../text/source.js';
import { split } from '../text/segments.js';
import type { Span } from '../text/source.js';
import type { Lexicon } from '../text/lexicon.js';
import type { BatchItem } from '../io/schema.js';

interface Passage {
  caseId: string;
  side: 'listing' | 'certificate';
  version: string;
  span: Span;
  terms: Map<string, number>;
  length: number;
}

interface Posting {
  index: number;
  frequency: number;
}

export interface Hit {
  caseId: string;
  side: Passage['side'];
  version: string;
  span: Span;
  score: number;
  matched: string[];
}

export interface SearchFilter {
  caseId?: string;
  side?: Passage['side'];
  limit: number;
}

function graphemeTerms(text: string): string[] {
  const result: string[] = [];
  for (const group of text.matchAll(/[\p{Script=Han}]+|[a-z0-9]+/gu)) {
    const token = group[0];
    if (/^[a-z0-9]/.test(token) || token.length === 1) {
      result.push(token);
    } else {
      const chars = [...token];
      for (let i = 0; i + 1 < chars.length; i += 1) {
        result.push(chars[i] + chars[i + 1]);
      }
    }
  }
  return result;
}

function bag(input: string, lexicon: Lexicon): Map<string, number> {
  const features = graphemeTerms(input);
  for (const term of lexicon.scan(input)) {
    for (const code of term.candidates) {
      features.push('@' + code);
    }
  }
  const counts = new Map<string, number>();
  for (const feature of features) {
    counts.set(feature, (counts.get(feature) ?? 0) + 1);
  }
  return counts;
}

function passages(item: BatchItem, side: Passage['side'], lexicon: Lexicon): Passage[] {
  const source = new Source(item[side]);
  const version = side === 'listing' ? item.listingVersion : item.certificateVersion;
  const result: Passage[] = [];
  let start: number | undefined;
  for (const segment of split(source.value).segments) {
    start ??= segment.start;
    if (segment.boundary === 'clause' && segment.end - start < 220) {
      continue;
    }
    const terms = bag(source.value.slice(start, segment.end), lexicon);
    if (terms.size > 0) {
      result.push({
        caseId: item.caseId, side, version, span: source.span(start, segment.end), terms,
        length: [...terms.values()].reduce((sum, count) => sum + count, 0)
      });
    }
    start = undefined;
  }
  return result;
}

export class PassageIndex {
  private readonly passages: Passage[];
  private readonly index = new Map<string, Posting[]>();
  private readonly averageLength: number;

  constructor(cases: BatchItem[], private readonly lexicon: Lexicon) {
    this.passages = cases.flatMap((item) =>
      [...passages(item, 'listing', lexicon), ...passages(item, 'certificate', lexicon)]);
    this.averageLength = this.passages.reduce((sum, passage) => sum + passage.length, 0) /
      Math.max(1, this.passages.length);
    for (const [index, passage] of this.passages.entries()) {
      for (const [term, frequency] of passage.terms) {
        const entries = this.index.get(term) ?? [];
        entries.push({ index, frequency });
        this.index.set(term, entries);
      }
    }
  }

  search(query: string, filter: SearchFilter): Hit[] {
    if (query.length > 360 || filter.limit < 1 || filter.limit > 100 || !Number.isInteger(filter.limit)) {
      throw new Error('检索条件超出范围');
    }
    const terms = bag(new Source(query).value, this.lexicon);
    const matches = new Map<number, { score: number; matched: string[] }>();
    for (const term of terms.keys()) {
      const postings = this.index.get(term);
      if (!postings) {
        continue;
      }
      const inverse = Math.log1p((this.passages.length - postings.length + 0.5) / (postings.length + 0.5));
      for (const { index, frequency } of postings) {
        const entry = this.passages[index];
        if ((filter.caseId && filter.caseId !== entry.caseId) || (filter.side && filter.side !== entry.side)) {
          continue;
        }
        const hit = matches.get(index) ?? { score: 0, matched: [] };
        const lengthWeight = 0.25 + 0.75 * entry.length / this.averageLength;
        const boost = term.startsWith('@') ? 1.6 : 1;
        hit.score += boost * inverse * (2.2 * frequency) / (frequency + 1.2 * lengthWeight);
        hit.matched.push(term);
        matches.set(index, hit);
      }
    }
    return [...matches.entries()].map(([i, hit]) => {
      const { caseId, side, version, span } = this.passages[i];
      return { caseId, side, version, span, score: Number(hit.score.toFixed(6)), matched: hit.matched.sort() };
    }).sort((a, b) => b.score - a.score || a.caseId.localeCompare(b.caseId) ||
      a.side.localeCompare(b.side) || a.span.start - b.span.start).slice(0, filter.limit);
  }
}
