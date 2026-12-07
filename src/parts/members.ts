import { canonical } from '../text/source.js';

const chineseDigits: Readonly<Record<string, number>> = {
  '〇': 0, '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9
};

function chineseNumber(text: string): number | undefined {
  if (text.length === 0 || !/^[〇零一二两三四五六七八九十]+$/.test(text)) {
    return undefined;
  }
  const ten = text.indexOf('十');
  if (ten < 0) {
    return text.length === 1 ? chineseDigits[text] : undefined;
  }
  if (ten !== text.length - 1 && text.length - ten > 2) {
    return undefined;
  }
  const high = ten === 0 ? 1 : chineseDigits[text.slice(0, ten)];
  const low = ten === text.length - 1 ? 0 : chineseDigits[text.slice(ten + 1)];
  if (high === undefined || low === undefined) {
    return undefined;
  }
  return high * 10 + low;
}

/** 把“02”“二”“第十二号”等编号归并为稳定的小写十进制字符串。 */
export function normalizeMember(raw: string): string | undefined {
  const text = canonical(raw).replace(/^第/, '').replace(/号$/, '');
  if (!text || text.length > 8) {
    return undefined;
  }
  if (/^[0-9]+$/.test(text)) {
    const value = Number(text);
    return Number.isSafeInteger(value) ? String(value) : undefined;
  }
  const chinese = chineseNumber(text);
  if (chinese !== undefined) {
    return String(chinese);
  }
  return /^[a-z0-9]{1,8}$/.test(text) ? text : undefined;
}

export function memberNumber(raw: string): number | undefined {
  const value = normalizeMember(raw);
  return value !== undefined && /^[0-9]{1,3}$/.test(value) ? Number(value) : undefined;
}

export function memberList(values: string[]): string[] | undefined {
  const result: string[] = [];
  for (const value of values) {
    const member = normalizeMember(value);
    if (member === undefined) {
      return undefined;
    }
    result.push(member);
  }
  return [...new Set(result)];
}
