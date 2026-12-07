import { canonical } from '../text/source.js';
import { normalizeMember } from './members.js';
import type { Source, Span } from '../text/source.js';
import type { Segment } from '../text/segments.js';
import type { Term } from '../text/lexicon.js';
import type { MemberScope, MemberStatus, Issue } from '../claims/model.js';
import type { MemberAliasSpec, PartSpec } from '../io/schema.js';

const chineseDigits: Readonly<Record<string, number>> = {
  '〇': 0, '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9
};

interface NumberToken {
  value: number;
  end: number;
}

interface MemberExpression {
  members: string[];
  end: number;
  numbered: boolean;
}

interface Mention {
  start: number;
  end: number;
  part: string;
  members: string[] | null;
  kind: MemberScope['kind'];
}

interface Alias {
  text: string;
  part: string;
  member?: string;
}

interface CatalogueEntry {
  members: string[];
  excluded: string[];
}

export interface ExclusionRecord {
  start: number;
  end: number;
  part: string;
  members: string[];
}

const groupCue = /^(?:均为|都是|均|全部|所有|全体|整组)/;
const sampleCue = /^(?:抽检|抽查|抽验|检测了|检测|仅检测|只检测|仅验|只验)/;
const exclusionPrefix = /^(?:除了|除|不包括|不包含|不含|排除)/;
const classifier = /[颗粒个件块枚只串条支份克吨斤卡毫米厘米寸]/;
const listSeparator = ['、', '/', '和', '及', '与'];

function numberAt(text: string, at: number): NumberToken | undefined {
  let end = at;
  while (end < text.length && /[0-9]/.test(text[end]) && end - at < 3) {
    end += 1;
  }
  if (end > at) {
    return { value: Number(text.slice(at, end)), end };
  }
  const chinese = text[at];
  if (chinese === undefined || !/[〇零一二两三四五六七八九十]/.test(chinese)) {
    return undefined;
  }
  if (chinese === '十') {
    if (/[〇零一二两三四五六七八九]/.test(text[at + 1] ?? '')) {
      return { value: 10 + chineseDigits[text[at + 1]], end: at + 2 };
    }
    return { value: 10, end: at + 1 };
  }
  if (text[at + 1] === '十') {
    const low = text[at + 2];
    if (/[〇零一二两三四五六七八九]/.test(low ?? '')) {
      return { value: chineseDigits[chinese] * 10 + chineseDigits[low], end: at + 3 };
    }
    return { value: chineseDigits[chinese] * 10, end: at + 2 };
  }
  return { value: chineseDigits[chinese], end: at + 1 };
}

function spaces(text: string, from: number): number {
  let cursor = from;
  while (text[cursor] === ' ') {
    cursor += 1;
  }
  return cursor;
}

function rangeMembers(from: number, to: number): string[] | undefined {
  if (to < from || to - from > 50) {
    return undefined;
  }
  return Array.from({ length: to - from + 1 }, (_, index) => String(from + index));
}

/** 解析部件名后的编号表达：二至四号、二号、三号、02、4 号。 */
function memberExpression(text: string, at: number, bareAllowed: boolean): MemberExpression | undefined {
  let cursor = at;
  let numbered = false;
  if (text[cursor] === '第') {
    numbered = true;
    cursor += 1;
  }
  const first = numberAt(text, spaces(text, cursor));
  if (!first) {
    return undefined;
  }
  cursor = first.end;
  const afterNumber = spaces(text, cursor);
  if (text[afterNumber] === '号') {
    numbered = true;
    cursor = afterNumber + 1;
  }
  // “1 号”“2 号”法文里的空格：只有数字后有空白且不在分类量词前才按编号读取。
  const initial = [String(first.value)];
  const separator = text[cursor];
  if ((separator === '至' || separator === '到' || separator === '-' || separator === '~') &&
    !(separator === '-' && /[0-9]/.test(text[cursor - 1] ?? '') && /[0-9]/.test(text[cursor + 1] ?? ''))) {
    const second = numberAt(text, spaces(text, cursor + 1));
    if (!second) {
      return undefined;
    }
    let end = second.end;
    if (text[spaces(text, end)] === '号') {
      end = spaces(text, end) + 1;
    }
    const expanded = rangeMembers(first.value, second.value);
    return expanded ? { members: expanded, end, numbered: numbered || text[spaces(text, end - 1)] === '号' } : undefined;
  }
  if (listSeparator.includes(separator ?? '')) {
    const list = [...initial];
    let position = cursor;
    while (listSeparator.includes(text[position] ?? '')) {
      const next = numberAt(text, spaces(text, position + 1));
      if (!next) {
        break;
      }
      list.push(String(next.value));
      position = spaces(text, next.end);
      if (text[position] === '号') {
        position += 1;
      }
    }
    if (list.length > 1) {
      const qualifies = numbered || list.every((_, index) => index === 0 ||
        /^[\s]*号/.test(text.slice(position)));
      return { members: [...new Set(list)], end: position, numbered: numbered || qualifies };
    }
  }
  if (!numbered) {
    if (!bareAllowed) {
      return undefined;
    }
    const next = text[spaces(text, cursor)];
    if (next !== undefined && (classifier.test(next) || /[.0-9a-z]/i.test(next))) {
      return undefined;
    }
    cursor = spaces(text, cursor);
  }
  return { members: initial, end: cursor, numbered };
}

function boundaries(text: string, start: number, end: number): boolean {
  const ascii = /[a-z0-9_]/i;
  return (start === 0 || !ascii.test(text[start - 1])) && (end === text.length || !ascii.test(text[end]));
}

export class MemberBinder {
  private readonly aliases: Alias[] = [];
  private readonly catalogue = new Map<string, CatalogueEntry>();
  private readonly referenced = new Map<string, string>();
  private readonly statuses: MemberStatus[] = [];
  private live: Mention | undefined;

  constructor(
    private readonly source: Source,
    parts: PartSpec[] | undefined,
    aliases: MemberAliasSpec[] | undefined
  ) {
    const register = (entry: Alias) => {
      if (entry.text && !this.aliases.some((known) =>
        known.text === entry.text && known.part === entry.part && known.member === entry.member)) {
        this.aliases.push(entry);
      }
    };
    for (const part of parts ?? []) {
      this.catalogue.set(part.code, { members: [...part.members], excluded: [...part.excluded] });
      for (const alias of part.aliases) {
        register({ text: canonical(alias), part: part.code });
      }
    }
    for (const alias of aliases ?? []) {
      register({
        text: canonical(alias.text), part: alias.part,
        ...(alias.member === undefined ? {} : { member: alias.member })
      });
      if (!this.catalogue.has(alias.part)) {
        this.catalogue.set(alias.part, { members: [], excluded: [] });
      }
    }
    this.aliases.sort((left, right) => right.text.length - left.text.length ||
      left.part.localeCompare(right.part));
  }

  get records(): MemberStatus[] {
    return [...this.statuses];
  }

  catalogueEntry(part: string): CatalogueEntry | undefined {
    return this.catalogue.get(part);
  }

  /** 把本件登记的部件简称并入词表扫描结果；同件简称优先于通用词表。 */
  tokens(text: string, start: number, end: number, lexiconTerms: Term[]): Term[] {
    const aliasTerms: Term[] = [];
    for (const alias of this.aliases) {
      let at = text.indexOf(alias.text, start);
      while (at >= 0 && at < end) {
        const after = at + alias.text.length;
        if (after <= end && boundaries(text, at, after) &&
          !aliasTerms.some((term) => term.start === at && term.end === after)) {
          aliasTerms.push({ kind: 'part', code: alias.part, start: at, end: after, candidates: [alias.part] });
        }
        at = text.indexOf(alias.text, at + 1);
      }
    }
    const kept = lexiconTerms.filter((term) =>
      term.kind !== 'part' || !aliasTerms.some((alias) => alias.start < term.end && term.start < alias.end));
    return [...kept, ...aliasTerms].sort((left, right) => left.start - right.start || right.end - left.end);
  }

  /**
   * 识别本段内的部件—编号指向。段落与句子重新判定部件，逗号内沿用前一处编号。
   * 编号缺失、重复指向或被排除的部件记录为可核实状态。
   */
  scanSegment(segment: Segment, terms: Term[], inherited: string, issues: Issue[]): Mention[] {
    const text = this.source.value;
    const mentions: Mention[] = [];
    for (const term of terms) {
      if (term.kind !== 'part') {
        continue;
      }
      const direct = this.aliases.find((entry) =>
        entry.member !== undefined && entry.text === text.slice(term.start, term.end));
      let cursor = term.end;
      const sample = sampleCue.exec(text.slice(cursor));
      if (sample) {
        cursor = spaces(text, cursor + sample[0].length);
        if (text[cursor] === '了' || text[cursor] === '的') {
          cursor = spaces(text, cursor + 1);
        }
      }
      let members: string[] | null = direct?.member === undefined ? null : [direct.member];
      let kind: MemberScope['kind'] = sample ? 'sampled' : 'unit';
      let expressionEnd = cursor;
      if (members === null) {
        const expression = memberExpression(text, cursor, true);
        if (expression) {
          members = expression.members.map((member) => normalizeMember(member)!);
          expressionEnd = expression.end;
        }
      }
      if (members === null) {
        kind = 'group';
        const group = groupCue.exec(text.slice(cursor));
        if (group) {
          expressionEnd = cursor + group[0].length;
        }
      }
      const mention: Mention = { start: term.start, end: expressionEnd, part: term.code, members, kind };
      mentions.push(mention);
      this.record(mention, issues);
    }
    for (const found of this.bareMembers(segment, mentions, inherited, terms, issues)) {
      mentions.push(found);
      this.record(found, issues);
    }
    for (const excluded of this.exclusions(segment, terms, issues)) {
      for (const member of excluded.members) {
        this.mark(excluded.part, [member], 'excluded', this.span(excluded.start, excluded.end));
      }
    }
    mentions.sort((left, right) => left.start - right.start || left.end - right.end);
    this.live = mentions.at(-1) ?? this.live;
    if (segment.boundary !== 'clause' && segment.boundary !== 'end') {
      this.live = undefined;
    }
    return mentions;
  }

  /** 把一条声明落到它实际覆盖的编号。逐号/整组/抽检由原文形态决定，例外在比对上判定。 */
  scopeAt(
    part: string | null, position: number, mentions: Mention[], before: Mention | undefined
  ): MemberScope | undefined {
    const entry = part === null ? undefined : this.catalogue.get(part);
    if (!entry) {
      return undefined;
    }
    const prior = mentions.filter((mention) =>
      mention.part === part && mention.end <= position).at(-1) ??
      (before && before.part === part ? before : undefined);
    if (!prior) {
      return { part: part!, members: entry.members.length ? [...entry.members] : null, kind: 'group' };
    }
    const selected = prior.members ?? entry.members;
    let kind: MemberScope['kind'] = prior.kind;
    if (kind === 'unit' && prior.members && entry.members.length &&
      entry.members.every((member) => selected.includes(member)) &&
      selected.every((member) => entry.members.includes(member))) {
      // 原文逐号说法正好覆盖本件清单的全部编号：等同整组声明。
      kind = 'group';
    }
    return {
      part: part!, kind,
      members: selected.length ? [...selected] : null,
      span: this.span(prior.start, prior.end)
    };
  }

  /** 供下一分句沿用的当前编号指向。 */
  current(): Mention | undefined {
    return this.live ? { ...this.live, members: this.live.members ? [...this.live.members] : null } : undefined;
  }

  /**
   * 同一分句里由“与/和/及/、”并列的部件（如“主石一号与配石一号”），
   * 后面的属性若以“均为/都是”收束，应对每个部件各生成一条声明。
   */
  conjoined(mentions: Mention[], position: number): Array<{ part: string; members: string[] | null }> | undefined {
    const before = mentions.filter((mention) => mention.end <= position);
    if (before.length < 2) {
      return undefined;
    }
    const run: Mention[] = [before.at(-1)!];
    for (let index = before.length - 2; index >= 0; index -= 1) {
      const gap = this.source.value.slice(before[index].end, run[0].start).trim();
      if (!/^(?:与|和|及|、|以及)$/.test(gap)) {
        break;
      }
      run.unshift(before[index]);
    }
    if (run.length < 2) {
      return undefined;
    }
    return run.map((mention) => ({ part: mention.part, members: mention.members }));
  }

  private span(start: number, end: number): Span {
    return this.source.span(start, end);
  }

  private mark(part: string, members: string[], kind: MemberStatus['kind'], span: Span): void {
    this.statuses.push({ id: 'm' + (this.statuses.length + 1), part, members, kind, span });
  }

  private record(mention: Mention, issues: Issue[]): void {
    const entry = this.catalogue.get(mention.part);
    if (!entry) {
      return;
    }
    const members = mention.members ?? entry.members;
    const at = this.span(mention.start, mention.end);
    for (const member of members) {
      if (entry.excluded.includes(member)) {
        this.mark(mention.part, [member], 'excluded', at);
        continue;
      }
      if (!entry.members.includes(member)) {
        this.mark(mention.part, [member], 'unresolved', at);
        issues.push({
          rule: 'unresolved-member', span: at,
          detail: '编号在本件部件清单中没有对应部件：' + mention.part + '/' + member
        });
        continue;
      }
      const owner = this.referenced.get(member);
      if (owner !== undefined && owner !== mention.part) {
        this.mark(mention.part, [member], 'duplicate', at);
        issues.push({
          rule: 'duplicate-member', span: at,
          detail: '同一编号被指向多个部件：' + owner + ' 与 ' + mention.part
        });
      } else {
        // 同一编号在同一份材料里再次指向同一部件，是可沿用的复指，不记为重复。
        this.referenced.set(member, mention.part);
      }
    }
  }

  private bareMembers(
    segment: Segment, existing: Mention[], inherited: string, terms: Term[], issues: Issue[]
  ): Mention[] {
    const text = this.source.value;
    const found: Mention[] = [];
    const covered = (position: number) => existing.some((mention) =>
      mention.start <= position && position < mention.end) ||
      terms.some((term) => term.start <= position && position < term.end);
    const context = existing.at(-1)?.part ?? inherited;
    for (let index = segment.start; index < segment.end; index += 1) {
      if (covered(index)) {
        continue;
      }
      if (exclusionPrefix.test(text.slice(index))) {
        continue;
      }
      const expression = memberExpression(text, index, false);
      // 没有本件清单时，只有明确写成“第N号”“N号”的裸编号才视为编号：
      // 否则“5~6克”这类计量区间会被误当成部件编号。
      if (!expression || (!this.catalogue.has(context) && !expression.numbered)) {
        continue;
      }
      const members = expression.members.map((member) => normalizeMember(member)!);
      const at = this.span(index, expression.end);
      const sampled = sampleCue.test(text.slice(Math.max(segment.start, index - 24), index));
      if (!this.catalogue.has(context)) {
        this.mark(context, members, 'unresolved', at);
        issues.push({
          rule: 'unresolved-member', span: at,
          detail: '文字使用编号但本件没有对应的部件清单'
        });
      } else {
        found.push({ start: index, end: expression.end, part: context, members,
          kind: sampled ? 'sampled' : 'unit' });
      }
      index = expression.end - 1;
    }
    return found;
  }

  private exclusions(segment: Segment, terms: Term[], issues: Issue[]): ExclusionRecord[] {
    const text = this.source.value;
    const results: ExclusionRecord[] = [];
    for (let index = segment.start; index < segment.end; index += 1) {
      const prefix = exclusionPrefix.exec(text.slice(index));
      if (!prefix) {
        continue;
      }
      const expression = memberExpression(text, spaces(text, index + prefix[0].length), true);
      if (!expression) {
        continue;
      }
      let end = expression.end;
      const suffix = /^(?:之外|以外|外)/.exec(text.slice(end));
      if (suffix) {
        end += suffix[0].length;
      }
      const part = terms.filter((term) => term.kind === 'part' && term.end <= index).at(-1)?.code ??
        this.live?.part;
      if (part === undefined) {
        issues.push({
          rule: 'unresolved-member', span: this.span(index, end),
          detail: '排除说明没有指明所属部件'
        });
      } else {
        results.push({
          start: index, end, part,
          members: expression.members.map((member) => normalizeMember(member)!)
        });
      }
      index = end - 1;
    }
    return results;
  }
}

export function memberKey(part: string, member: string): string {
  return part + '/' + member;
}

export type { Mention };
