import type { Feature } from '../text/lexicon.js';
import type { Span } from '../text/source.js';

export type Mode = 'asserted' | 'denied' | 'uncertain' | 'quoted' | 'alternatives';
export type DocumentKind = 'listing' | 'certificate';
export type Range = Readonly<{ min: number | null; max: number | null; minClosed: boolean; maxClosed: boolean }>;

/**
 * 件内部件的逐号范围。members 为 null 表示“整组/全部”，成员来自本件部件清单。
 * 例外（exception）只覆盖它明确更改的属性；其余属性仍沿用整组声明。
 */
export interface MemberScope {
  part: string;
  members: string[] | null;
  kind: 'unit' | 'group' | 'exception' | 'sampled' | 'excluded' | 'unresolved';
  span?: Span;
}

/** 编号无法落地、重复指向或被证书排除时保留的可核实状态。不是属性声明，但可被复核引用。 */
export interface MemberStatus {
  id: string;
  part: string;
  members: string[];
  kind: 'excluded' | 'unresolved' | 'duplicate';
  span: Span;
}

export interface Claim {
  id: string;
  part: string | null;
  feature: Feature;
  mode: Mode;
  values: string[];
  range?: Range;
  unit?: 'mg' | 'um';
  span: Span;
  clause: Span;
  scope?: Span;
  cue?: Span;
  memberScope?: MemberScope;
}

export interface Issue {
  rule: 'unclosed-quote' | 'ambiguous-term' | 'unsupported-reading' |
    'unbound-part' | 'invalid-quantity' | 'incompatible-alternatives' | 'empty-extraction' |
    'unresolved-member' | 'duplicate-member' | 'missing-member';
  span?: Span;
  detail: string;
}

export interface Extraction {
  kind: DocumentKind;
  lexiconRevision: string;
  claims: Claim[];
  issues: Issue[];
  memberStatuses: MemberStatus[];
}

export interface Quantity {
  feature: 'mass' | 'size';
  range: Range;
  unit: 'mg' | 'um';
  start: number;
  end: number;
}
