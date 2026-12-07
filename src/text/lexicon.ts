import { canonical } from './source.js';

export const kinds = ['part', 'material', 'treatment', 'origin', 'appearance'] as const;
export type LexicalKind = typeof kinds[number];
export type Feature = Exclude<LexicalKind, 'part'> | 'mass' | 'size';

export interface Entry {
  kind: LexicalKind;
  code: string;
  aliases: string[];
  parent?: string;
}

export interface Term {
  kind: LexicalKind;
  code: string;
  start: number;
  end: number;
  candidates: string[];
}

interface Node {
  children: Map<string, Node>;
  entries: Entry[];
}

const codePattern = /^[a-z][a-z0-9-]{0,59}$/;
const asciiWord = /[a-z0-9_]/;

function newNode(): Node {
  return { children: new Map(), entries: [] };
}

function hasBoundary(text: string, alias: string, start: number, end: number): boolean {
  const left = start === 0 || !asciiWord.test(alias[0]) || !asciiWord.test(text[start - 1]);
  const right = end === text.length || !asciiWord.test(alias.at(-1)!) || !asciiWord.test(text[end]);
  return left && right;
}

export class Lexicon {
  private readonly root = newNode();
  private readonly byCode = new Map<string, Entry>();

  constructor(readonly revision: string, entries: Entry[]) {
    if (!codePattern.test(revision) || entries.length === 0 || entries.length > 4000) {
      throw new Error('词表版本或条目数量无效');
    }
    for (const entry of entries) {
      if (!kinds.includes(entry.kind) || !codePattern.test(entry.code) || this.byCode.has(entry.code)) {
        throw new Error('重复或无效的术语编号 ' + entry.code);
      }
      if (entry.aliases.length === 0 || entry.aliases.length > 40) {
        throw new Error('术语别名数量无效 ' + entry.code);
      }
      this.byCode.set(entry.code, { ...entry, aliases: [...entry.aliases] });
      for (const raw of new Set(entry.aliases.map(canonical))) {
        this.insert(raw, entry);
      }
    }
    for (const entry of entries) {
      if (entry.parent === undefined) {
        continue;
      }
      const parent = this.byCode.get(entry.parent);
      if (!parent || parent.kind !== entry.kind || entry.kind !== 'material') {
        throw new Error('仅允许已登记材质之间的上下位关系 ' + entry.code);
      }
      this.ancestors(entry.code);
    }
  }

  private insert(alias: string, entry: Entry): void {
    if (!alias || alias.length > 60 || /[\n.;:,，。；：]/.test(alias)) {
      throw new Error('无效的词表别名 ' + entry.code);
    }
    let node = this.root;
    for (let i = 0; i < alias.length; i += 1) {
      const char = alias[i];
      let next = node.children.get(char);
      if (!next) {
        next = newNode();
        node.children.set(char, next);
      }
      node = next;
    }
    if (node.entries.some((other) => other.kind !== entry.kind)) {
      throw new Error('一个别名不能跨属性类别 ' + alias);
    }
    node.entries.push(entry);
  }

  ancestors(code: string): string[] {
    const seen = new Set([code]);
    const result: string[] = [];
    let parent = this.byCode.get(code)?.parent;
    while (parent !== undefined) {
      if (seen.has(parent)) {
        throw new Error('材质分类有循环 ' + code);
      }
      seen.add(parent);
      result.push(parent);
      parent = this.byCode.get(parent)?.parent;
    }
    return result;
  }

  entails(actual: string, stated: string): boolean {
    return actual === stated || this.ancestors(actual).includes(stated);
  }

  scan(text: string, start = 0, end = text.length): Term[] {
    const found: Term[] = [];
    let offset = start;
    while (offset < end) {
      const match = this.longest(text, offset, end);
      if (match) {
        found.push(match);
        offset = match.end;
      } else {
        offset += 1;
      }
    }
    return found;
  }

  private longest(text: string, start: number, end: number): Term | undefined {
    let node: Node | undefined = this.root;
    let match: Term | undefined;
    for (let cursor = start; cursor < end && node; cursor += 1) {
      node = node.children.get(text[cursor]);
      if (node?.entries.length && hasBoundary(text, text.slice(start, cursor + 1), start, cursor + 1)) {
        const candidates = node.entries.map((entry) => entry.code).sort();
        match = {
          kind: node.entries[0].kind,
          code: candidates[0],
          candidates,
          start,
          end: cursor + 1
        };
      }
    }
    return match;
  }
}
