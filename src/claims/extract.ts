import { Source } from '../text/source.js';
import { split } from '../text/segments.js';
import type { Segment } from '../text/segments.js';
import type { Lexicon, Term } from '../text/lexicon.js';
import type { Claim, DocumentKind, Extraction, Issue, MemberScope } from './model.js';
import { carriesPart, modeAt, partBefore } from './scope.js';
import type { BoundPart } from './scope.js';
import { readMeasures } from './measures.js';
import { MemberBinder } from '../parts/bind.js';
import type { MemberAliasSpec, PartSpec } from '../io/schema.js';

export interface ExtractionContext {
  parts?: PartSpec[];
  aliases?: MemberAliasSpec[];
}

interface PositionedClaim {
  claim: Omit<Claim, 'id'>;
  start: number;
  end: number;
}

const alternative = /^(?:或|或者|还是|\/)$/;
const label = /(?:材质|材料|成分|处理|颜色|色泽|产地|来源|重量|尺寸|直径|厚度)[:为是]/;

function lexicalCandidates(
  source: Source, segment: Segment, tokens: Term[], inherited: BoundPart, issues: Issue[]
): PositionedClaim[] {
  const result: PositionedClaim[] = [];
  for (const term of tokens) {
    if (term.kind === 'part') {
      continue;
    }
    const part = partBefore(source, segment, tokens, term.start, inherited, issues);
    const cue = modeAt(source, segment, term.start);
    if (term.candidates.length > 1) {
      issues.push({
        rule: 'ambiguous-term', detail: '同一术语存在多个合法义项', span: source.span(term.start, term.end)
      });
    }
    const claim: PositionedClaim = {
      start: term.start, end: term.end,
      claim: {
        part: part.code, feature: term.kind,
        mode: cue.mode === 'asserted' && term.candidates.length > 1 ? 'alternatives' : cue.mode,
        values: term.candidates,
        span: source.span(term.start, term.end), clause: source.span(segment.start, segment.end),
        scope: part.span, cue: cue.span
      }
    };
    const previous = result.at(-1);
    if (previous && previous.claim.feature === term.kind && previous.claim.part === claim.claim.part &&
      alternative.test(source.value.slice(previous.end, term.start))) {
      if (['asserted','alternatives'].includes(previous.claim.mode) &&
        ['asserted','alternatives'].includes(claim.claim.mode)) {
        previous.claim.mode = 'alternatives';
        previous.claim.values = [...new Set([...previous.claim.values, ...term.candidates])].sort();
        previous.claim.span = source.span(previous.start, term.end);
        previous.end = term.end;
        continue;
      }
      issues.push({
        rule: 'incompatible-alternatives', detail: '选择项使用了不同的陈述模式',
        span: source.span(previous.start, term.end)
      });
      previous.claim.mode = 'uncertain';
      claim.claim.mode = 'uncertain';
    }
    result.push(claim);
  }
  return result;
}

export function extract(
  kind: DocumentKind, input: string, lexicon: Lexicon, context: ExtractionContext = {}
): Extraction {
  return extractBounded(kind, input, lexicon, context);
}

interface Placement {
  part: string | null;
  scope?: MemberScope;
}

function extractBounded(
  kind: DocumentKind, input: string, lexicon: Lexicon, context: ExtractionContext
): Extraction {
  const source = new Source(input);
  const { segments, unclosed } = split(source.value);
  const issues: Issue[] = unclosed.map((index) => ({
    rule: 'unclosed-quote', span: source.span(index, index + 1), detail: '段落中存在未闭合引用'
  }));
  const binder = new MemberBinder(source, context.parts, context.aliases);
  const claims: Claim[] = [];
  let inherited: BoundPart = { code: 'item' };
  let carried: ReturnType<MemberBinder['current']>;
  for (const segment of segments) {
    const scanned = lexicon.scan(source.value, segment.start, segment.end);
    const tokens = binder.tokens(source.value, segment.start, segment.end, scanned);
    const before = binder.current();
    const mentions = binder.scanSegment(segment, tokens, inherited.code ?? 'item', issues);
    const lexical = lexicalCandidates(source, segment, tokens, inherited, issues);
    const quantities: PositionedClaim[] = readMeasures(source, segment, issues).map((value) => {
      const part = partBefore(source, segment, tokens, value.start, inherited, issues);
      const cue = modeAt(source, segment, value.start);
      return {
        start: value.start, end: value.end,
        claim: {
          part: part.code, feature: value.feature, values: [], mode: cue.mode, unit: value.unit,
          range: value.range, span: source.span(value.start, value.end),
          clause: source.span(segment.start, segment.end), scope: part.span, cue: cue.span
        }
      };
    });
    const current = [...lexical, ...quantities].sort((a, b) => a.start - b.start || a.end - b.end);
    for (const entry of current) {
      const places = placements(binder, entry, mentions, before ?? carried);
      for (const place of places) {
        claims.push({
          id: 'c' + (claims.length + 1), ...entry.claim,
          part: place.part,
          ...(place.scope ? { memberScope: place.scope } : {})
        });
      }
    }
    carried = binder.current();
    if (current.length === 0 && label.test(source.value.slice(segment.start, segment.end))) {
      issues.push({
        rule: 'unsupported-reading', detail: '带属性标签的文字没有已支持的读取结果',
        span: source.span(segment.start, segment.end)
      });
    }
    if (carriesPart(segment)) {
      const explicit = tokens.filter((term) => term.kind === 'part' && term.candidates.length === 1).at(-1);
      if (explicit) {
        inherited = { code: explicit.code, span: source.span(explicit.start, explicit.end) };
      }
    } else {
      inherited = { code: 'item' };
    }
  }
  if (!claims.length) {
    issues.push({ rule: 'empty-extraction', detail: '没有可比较的具体属性声明' });
  }
  return {
    kind, lexiconRevision: lexicon.revision, claims, issues, memberStatuses: binder.records
  };
}

function placements(
  binder: MemberBinder, entry: PositionedClaim, mentions: ReturnType<MemberBinder['scanSegment']>,
  carried: ReturnType<MemberBinder['current']>
): Placement[] {
  if (entry.claim.part === null) {
    return [{ part: null }];
  }
  const scoped = binder.scopeAt(entry.claim.part, entry.start, mentions, carried);
  const conjoined = binder.conjoined(mentions, entry.start);
  if (!conjoined || conjoined.length < 2) {
    return [{ part: entry.claim.part, ...(scoped ? { scope: scoped } : {}) }];
  }
  return conjoined.map((mention) => {
    const entryScope = binder.catalogueEntry(mention.part);
    const members = mention.members ?? entryScope?.members ?? null;
    return {
      part: mention.part,
      ...(entryScope ? { scope: { part: mention.part, kind: 'unit' as const,
        members: members ? [...members] : null } } : {})
    };
  });
}
