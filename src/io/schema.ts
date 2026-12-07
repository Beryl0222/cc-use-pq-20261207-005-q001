import type { Entry } from '../text/lexicon.js';
import { kinds } from '../text/lexicon.js';

export interface BatchItem {
  caseId: string;
  listing: string;
  certificate: string;
  listingVersion: string;
  certificateVersion: string;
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
  keys(raw, ['caseId','listing','certificate','listingVersion','certificateVersion']);
  return {
    caseId: identifier(raw.caseId, '核对件编号'),
    listing: lineText(raw.listing, '商品说明', 20_000),
    certificate: lineText(raw.certificate, '原鉴定结论', 20_000),
    listingVersion: identifier(raw.listingVersion, '商品说明版本'),
    certificateVersion: identifier(raw.certificateVersion, '鉴定结论版本')
  };
}
