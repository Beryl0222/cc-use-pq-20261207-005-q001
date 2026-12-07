import type { Feature } from '../text/lexicon.js';
import type { Span } from '../text/source.js';

export type Mode = 'asserted' | 'denied' | 'uncertain' | 'quoted' | 'alternatives';
export type DocumentKind = 'listing' | 'certificate';
export type Range = Readonly<{ min: number | null; max: number | null; minClosed: boolean; maxClosed: boolean }>;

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
}

export interface Issue {
  rule: 'unclosed-quote' | 'ambiguous-term' | 'unsupported-reading' |
    'unbound-part' | 'invalid-quantity' | 'incompatible-alternatives' | 'empty-extraction';
  span?: Span;
  detail: string;
}

export interface Extraction {
  kind: DocumentKind;
  lexiconRevision: string;
  claims: Claim[];
  issues: Issue[];
}

export interface Quantity {
  feature: 'mass' | 'size';
  range: Range;
  unit: 'mg' | 'um';
  start: number;
  end: number;
}
