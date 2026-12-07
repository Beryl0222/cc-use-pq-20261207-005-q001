import type { Issue, Quantity, Range } from './model.js';
import type { Source } from '../text/source.js';
import type { Segment } from '../text/segments.js';

const quantifier = '(?:至少|不低于|不超过|至多|超过|大于|小于|约|约为|不小于|不少于|不大于)?';
const numeric = '([0-9]+(?:\\.[0-9]+)?)';
const unit = '(毫克|千克|克拉|克|毫米|厘米|mg|kg|ct|mm|cm|g)';
const pattern = new RegExp(
  '(' + quantifier + ')' + numeric + '(?:' + unit + ')?' +
  '(?:([-~至到±])' + numeric + ')?' + unit + '(?![a-z0-9])', 'g'
);

const unitRatios = new Map<string, readonly ['mg' | 'um', number]>([
  ['毫克', ['mg', 1]], ['mg', ['mg', 1]],
  ['克', ['mg', 1000]], ['g', ['mg', 1000]],
  ['千克', ['mg', 1_000_000]], ['kg', ['mg', 1_000_000]],
  ['克拉', ['mg', 200]], ['ct', ['mg', 200]],
  ['毫米', ['um', 1000]], ['mm', ['um', 1000]],
  ['厘米', ['um', 10_000]], ['cm', ['um', 10_000]]
]);

function canonicalNumber(value: string, multiplier: number): number {
  const [whole, fraction = ''] = value.split('.');
  if (whole.length > 10 || fraction.length > 8) {
    throw new Error('数值长度超限');
  }
  const divisor = 10n ** BigInt(fraction.length);
  const scaled = BigInt(whole + fraction) * BigInt(multiplier);
  if (scaled % divisor !== 0n || scaled / divisor > 1_000_000_000n) {
    throw new Error('超出可表示的精度或范围');
  }
  return Number(scaled / divisor);
}

function closed(min: number, max: number): Range {
  return { min, max, minClosed: true, maxClosed: true };
}

function quantity(operator: string, value: number, separator?: string, second?: number): Range {
  if (second !== undefined && separator) {
    if (operator) {
      throw new Error('请分别提供单值界限和区间');
    }
    if (separator === '±') {
      if (value < second || value + second > 1_000_000_000) {
        throw new Error('公差无法转换成有效区间');
      }
      return closed(value - second, value + second);
    }
    if (second < value) {
      throw new Error('区间上下限倒置');
    }
    return closed(value, second);
  }
  switch (operator) {
    case '超过':
    case '大于':
      return { min: value, max: null, minClosed: false, maxClosed: false };
    case '不少于':
    case '不小于':
    case '不低于':
    case '至少':
      return { min: value, max: null, minClosed: true, maxClosed: false };
    case '小于':
      return { min: null, max: value, minClosed: false, maxClosed: false };
    case '不大于':
    case '不超过':
    case '至多':
      return { min: null, max: value, minClosed: false, maxClosed: true };
    case '约':
    case '约为':
      throw new Error('约数须提供明确公差');
    default:
      return closed(value, value);
  }
}

export function readMeasures(source: Source, segment: Segment, issues: Issue[]): Quantity[] {
  const text = source.value.slice(segment.start, segment.end);
  const results: Quantity[] = [];
  for (const match of text.matchAll(pattern)) {
    const [, operator, amount, firstName, separator, secondAmount, lastName] = match;
    const start = segment.start + match.index!;
    const end = start + match[0].length;
    const last = unitRatios.get(lastName)!;
    const first = firstName ? unitRatios.get(firstName)! : last;
    try {
      if ((!separator && firstName) || first[0] !== last[0] ||
        /[.\d+-]$/.test(source.value.slice(segment.start,start).trimEnd()) || source.value[end] === '²') {
        throw new Error('数值前缀、相邻数字或量纲存在歧义');
      }
      const a = canonicalNumber(amount, first[1]);
      const b = secondAmount === undefined ? undefined : canonicalNumber(secondAmount, last[1]);
      results.push({
        feature: last[0] === 'mg' ? 'mass' : 'size',
        range: quantity(operator, a, separator, b), unit: last[0], start, end
      });
    } catch (error) {
      issues.push({
        rule: 'invalid-quantity', span: source.span(start, end),
        detail: error instanceof Error ? error.message : '不支持的量值'
      });
    }
  }
  return results;
}
