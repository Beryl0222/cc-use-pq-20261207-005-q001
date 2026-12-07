import type { Entry } from '../text/lexicon.js';
import { kinds } from '../text/lexicon.js';
import { normalizeMember } from '../parts/members.js';

/** 本件部件清单中的一项。members 为可引用的编号；excluded 为清单中明确排除的编号。 */
export interface PartSpec {
  code: string;
  aliases: string[];
  members: string[];
  excluded: string[];
}

/** 来件附带的跨文档简称。不同核对件可各自定义同名简称的不同含义。 */
export interface MemberAliasSpec {
  text: string;
  part: string;
  member?: string;
}

export interface BatchItem {
  caseId: string;
  listing: string;
  certificate: string;
  listingVersion: string;
  certificateVersion: string;
  parts?: PartSpec[];
  aliases?: MemberAliasSpec[];
}
export interface DictionaryData {
  revision: string;
  entries: Entry[];
}

export const outputFormat = 'stone-audit-1';
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(label + '须为 JSON 对象');
  }
  return value as Record<string, unknown>;
}

export function keys(value: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    throw new Error('未识别的字段 ' + unknown.join('、'));
  }
}

export function lineText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) || /[\uD800-\uDFFF]/u.test(value)) {
    throw new Error(label + '缺失、太长或含有不支持的字符');
  }
  return value;
}

export function identifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !namePattern.test(value)) {
    throw new Error(label + '须由字母数字开头，且仅使用字母、数字、点、连字符或下划线');
  }
  return value;
}

export function integer(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(label + '超出整数范围');
  }
  return value;
}

export function oneOf<const T extends readonly string[]>(value: unknown, values: T, label: string): T[number] {
  if (typeof value !== 'string' || !values.includes(value)) {
    throw new Error(label + '不在允许值内');
  }
  return value;
}

export function dictionary(value: unknown): DictionaryData {
  const raw = record(value, '词表');
  keys(raw, ['revision','entries']);
  const revision = identifier(raw.revision, '词表版本');
  if (!Array.isArray(raw.entries)) {
    throw new Error('词表条目须为数组');
  }
  const entries: Entry[] = raw.entries.map((value) => {
    const item = record(value, '术语');
    keys(item, ['kind','code','aliases','parent']);
    if (!Array.isArray(item.aliases)) {
      throw new Error('术语别名须为数组');
    }
    return {
      kind: oneOf(item.kind, kinds, '术语类别'),
      code: identifier(item.code, '术语编号'),
      aliases: item.aliases.map((alias) => lineText(alias, '别名', 60)),
      parent: item.parent === undefined ? undefined : identifier(item.parent, '上位术语')
    };
  });
  if (!entries.some((entry) => entry.kind === 'part' && entry.code === 'item')) {
    throw new Error('词表须含整件饰品 item');
  }
  return { revision, entries };
}

export function batchItem(value: unknown): BatchItem {
  const raw = record(value, '待核对件');
  keys(raw, ['caseId','listing','certificate','listingVersion','certificateVersion','parts','aliases']);
  const parts = raw.parts === undefined ? undefined : parseParts(raw.parts);
  const aliases = raw.aliases === undefined ? undefined : parseAliases(raw.aliases);
  const item: BatchItem = {
    caseId: identifier(raw.caseId, '核对件编号'),
    listing: lineText(raw.listing, '商品说明', 20_000),
    certificate: lineText(raw.certificate, '原鉴定结论', 20_000),
    listingVersion: identifier(raw.listingVersion, '商品说明版本'),
    certificateVersion: identifier(raw.certificateVersion, '鉴定结论版本')
  };
  if (parts !== undefined) {
    item.parts = parts;
  }
  if (aliases !== undefined) {
    item.aliases = aliases;
  }
  return item;
}

function memberSet(values: unknown, label: string): string[] {
  if (!Array.isArray(values) || values.length > 200) {
    throw new Error(label + '须为不超过二百项的数组');
  }
  const normalized = values.map((value) => {
    if (typeof value !== 'string') {
      throw new Error(label + '须为字符串');
    }
    const member = normalizeMember(value);
    if (member === undefined) {
      throw new Error(label + '含有无法识别的编号 ' + value);
    }
    return member;
  });
  if (new Set(normalized).size !== normalized.length) {
    throw new Error(label + '含重复编号');
  }
  return normalized;
}

function parseParts(value: unknown): PartSpec[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 40) {
    throw new Error('部件清单须为不超过四十项的数组');
  }
  const parts = value.map((entry) => {
    const item = record(entry, '部件清单项');
    keys(item, ['code','aliases','members','excluded']);
    if (!Array.isArray(item.aliases) || item.aliases.length === 0 || item.aliases.length > 40) {
      throw new Error('部件别名数量无效');
    }
    const aliases = item.aliases.map((alias) => lineText(alias, '部件别名', 60));
    const members = memberSet(item.members, '部件编号');
    const excluded = item.excluded === undefined ? [] : memberSet(item.excluded, '排除编号');
    const overlap = members.filter((member) => excluded.includes(member));
    if (overlap.length) {
      throw new Error('排除编号不能同时列入可核对编号');
    }
    return { code: identifier(item.code, '部件编号'), aliases, members, excluded };
  });
  if (new Set(parts.map((entry) => entry.code)).size !== parts.length) {
    throw new Error('部件清单含重复部件');
  }
  return parts;
}

function parseAliases(value: unknown): MemberAliasSpec[] {
  if (!Array.isArray(value) || value.length > 200) {
    throw new Error('跨文档别名须为不超过二百项的数组');
  }
  const aliases = value.map((entry) => {
    const item = record(entry, '跨文档别名');
    keys(item, ['text','part','member']);
    const text = lineText(item.text, '别名原文', 60);
    const part = identifier(item.part, '别名部件');
    const member = item.member === undefined ? undefined : normalizeMember(lineText(item.member, '别名编号', 12));
    if (item.member !== undefined && member === undefined) {
      throw new Error('别名编号无法识别');
    }
    return member === undefined ? { text, part } : { text, part, member };
  });
  const texts = aliases.map((entry) => entry.text);
  if (new Set(texts).size !== texts.length) {
    throw new Error('同名简称在同一来件中只能定义一个含义');
  }
  return aliases;
}
