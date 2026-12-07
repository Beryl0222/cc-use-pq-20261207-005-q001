import type { Term } from '../text/lexicon.js';
import type { Source, Span } from '../text/source.js';
import type { Segment } from '../text/segments.js';
import type { Issue, Mode } from './model.js';

export interface BoundPart {
  code: string | null;
  span?: Span;
}

export interface Cue {
  mode: Mode;
  span?: Span;
}

const incompatibleSection = /(?:示例|模板|型号|卖点|描述|标准|包装|运费|根据|参照|同款|与[^,;]{0,12}对比)/;
const newActor = /^(?:主石|裸石|配石|副石|底座|链条|扣头|镶座|整件|整体|其余|另有|另一)/;
const nestedUncertainty = /(?:不能确认|无法确认|无法确定|未能确认|不能说)[:为]?(?:未|没有|并非|无)?$/;
const denial = /(?:并非|不是|不含|未做|未经|未见|未检出|不属于|没有|并无|未作|未经过|不做|无|未)$/;
const uncertainty = /(?:可能为|可能是|尚不能排除|不能排除|不排除|疑似为|疑似|暂无法确认|无法确认|待核实是否|尚未证实|或为|或是)$/;
const marketing = /(?:俗称|商家称|宣传称|视觉上像|仿照|类似|色似|外观像|风格像)[:为]?$/;
const nested = new Map([
  ['"', '"'], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'],
  ['(', ')'], ['[', ']'], ['【', '】']
]);

export function quoteAt(text: string, from: number, point: number): number | undefined {
  const stack: Array<{ close: string; start: number }> = [];
  for (let i = from; i < point; i += 1) {
    const char = text[i];
    if (char === stack.at(-1)?.close) {
      stack.pop();
    } else if (nested.has(char)) {
      stack.push({ close: nested.get(char)!, start: i });
    }
  }
  return stack.at(-1)?.start;
}

export function partBefore(
  source: Source, segment: Segment, terms: Term[], position: number,
  inherited: BoundPart, issues: Issue[]
): BoundPart {
  const subject = terms.filter((term) => term.kind === 'part' && term.end <= position).at(-1);
  if (!subject) {
    const same = source.value.slice(segment.start, position);
    return newActor.test(same) ? { code: null } : inherited;
  }
  const between = source.value.slice(subject.end, position);
  if (between.length > 70 || incompatibleSection.test(between) || subject.candidates.length !== 1) {
    issues.push({
      rule: 'unbound-part', span: source.span(subject.start, subject.end),
      detail: '无法把属性唯一落到局部部件'
    });
    return { code: null };
  }
  return { code: subject.code, span: source.span(subject.start, subject.end) };
}

function lastCue(prefix: string): { mode: Mode; length: number } | undefined {
  for (const [mode, expression] of [
    ['uncertain', uncertainty], ['uncertain', nestedUncertainty], ['quoted', marketing], ['denied', denial]
  ] as const) {
    const match = expression.exec(prefix);
    if (match) {
      return { mode, length: match[0].length };
    }
  }
  return undefined;
}

export function modeAt(source: Source, segment: Segment, start: number): Cue {
  const quoted = quoteAt(source.value, segment.start, start);
  if (quoted !== undefined) {
    return { mode: 'quoted', span: source.span(quoted, quoted + 1) };
  }
  const prefix = source.value.slice(Math.max(segment.start, start - 17), start);
  const nearest = lastCue(prefix.replace(/[: ]+$/g, ''));
  if (nearest) {
    const trimmed = prefix.replace(/[: ]+$/g, '');
    return { mode: nearest.mode, span: source.span(start - prefix.length + trimmed.length - nearest.length,
      start - prefix.length + trimmed.length) };
  }
  return { mode: 'asserted' };
}

export function carriesPart(segment: Segment): boolean {
  return segment.boundary === 'clause';
}
