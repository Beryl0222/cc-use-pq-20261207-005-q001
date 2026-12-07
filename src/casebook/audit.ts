import { createHash } from 'node:crypto';
import { Lexicon } from '../text/lexicon.js';
import type { Claim, Extraction } from '../claims/model.js';
import { extract } from '../claims/extract.js';
import { compare } from '../compare/evidence.js';
import type { Comparison, Relation } from '../compare/evidence.js';
import { outputFormat } from '../io/schema.js';
import type { BatchItem, DictionaryData } from '../io/schema.js';

export type Decision = 'consistent' | 'review' | 'mismatch';
export type FindingTotals = Record<Relation, number>;

export interface AuditReport {
  format: string;
  caseId: string;
  input: {
    listingVersion: string;
    certificateVersion: string;
    listingDigest: string;
    certificateDigest: string;
    dictionaryDigest: string;
  };
  listing: Extraction;
  certificate: Extraction;
  comparisons: Comparison[];
  totals: FindingTotals;
  decision: Decision;
}

export function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, canonical(value)]));
  }
  return value;
}

export function fingerprintDictionary(dictionary: DictionaryData): string {
  const entries = dictionary.entries.map((entry) => ({
    ...entry, aliases: [...new Set(entry.aliases)].sort()
  })).sort((left, right) => left.code.localeCompare(right.code));
  return digest(JSON.stringify(canonical({ revision: dictionary.revision, entries })));
}

export function totalsFor(comparisons: Comparison[]): FindingTotals {
  const totals: FindingTotals = { supported: 0, contradicted: 0, inconclusive: 0, unasserted: 0 };
  for (const { result } of comparisons) {
    totals[result] += 1;
  }
  return totals;
}

function decide(totals: FindingTotals, listing: Extraction, cert: Extraction): Decision {
  if (totals.contradicted) {
    return 'mismatch';
  }
  if (totals.inconclusive || totals.supported === 0 || listing.issues.length || cert.issues.length) {
    return 'review';
  }
  return 'consistent';
}

export class Auditor {
  private readonly lexicon: Lexicon;
  readonly dictionaryDigest: string;

  constructor(dictionary: DictionaryData) {
    this.lexicon = new Lexicon(dictionary.revision, dictionary.entries);
    this.dictionaryDigest = fingerprintDictionary(dictionary);
  }

  audit(input: BatchItem): AuditReport {
    const listing = extract('listing', input.listing, this.lexicon);
    const certificate = extract('certificate', input.certificate, this.lexicon);
    const comparisons = compare(listing, certificate, this.lexicon);
    const totals = totalsFor(comparisons);
    return {
      format: outputFormat,
      caseId: input.caseId,
      input: {
        listingVersion: input.listingVersion, certificateVersion: input.certificateVersion,
        listingDigest: digest(input.listing), certificateDigest: digest(input.certificate),
        dictionaryDigest: this.dictionaryDigest
      },
      listing, certificate, comparisons, totals,
      decision: decide(totals, listing, certificate)
    };
  }
}

function validateSpans(source: string, items: Claim[]): void {
  for (const claim of items) {
    for (const span of [claim.span, claim.clause, claim.scope, claim.cue]) {
      if (span && (span.start < 0 || span.end > source.length || span.start >= span.end ||
        source.slice(span.start, span.end) !== span.text)) {
        throw new Error('原文位置与证据文本不相符：' + claim.id);
      }
    }
    if (claim.clause.start > claim.span.start || claim.clause.end < claim.span.end) {
      throw new Error('声明位置超出其所在分句');
    }
  }
}

export function verifyEvidence(report: AuditReport, input: BatchItem): void {
  if (report.caseId !== input.caseId || report.input.listingVersion !== input.listingVersion ||
    report.input.certificateVersion !== input.certificateVersion ||
    report.input.listingDigest !== digest(input.listing) || report.input.certificateDigest !== digest(input.certificate)) {
    throw new Error('校验时提供的文案与证书版本不同');
  }
  validateSpans(input.listing, report.listing.claims);
  validateSpans(input.certificate, report.certificate.claims);
  if (report.listing.claims.length !== report.comparisons.length) {
    throw new Error('每条商品声明都应有核对结果');
  }
  const right = new Map(report.certificate.claims.map((claim) => [claim.id, claim]));
  for (const [i, comparison] of report.comparisons.entries()) {
    const left = report.listing.claims[i];
    if (left.id !== comparison.claimId || left.part !== comparison.part || left.feature !== comparison.feature) {
      throw new Error('核对记录没有指向对应的声明');
    }
    for (const id of comparison.evidence) {
      const cert = right.get(id);
      if (!cert || cert.part !== left.part || cert.feature !== left.feature) {
        throw new Error('核对记录跨部件或属性使用了证据');
      }
    }
  }
}
