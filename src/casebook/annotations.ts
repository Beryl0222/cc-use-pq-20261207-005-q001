import type { AuditReport } from './audit.js';
import type { Feature } from '../text/lexicon.js';
import type { Mode } from '../claims/model.js';
import type { Relation } from '../compare/evidence.js';
import { identifier, integer, keys, oneOf, record } from '../io/schema.js';

export interface Label {
  feature: Feature;
  mode: Mode;
  start: number;
  end: number;
  outcome: Relation;
  part: string | null;
}

export interface Annotation {
  caseId: string;
  listingVersion: string;
  certificateVersion: string;
  labels: Label[];
}

export interface Counts {
  expected: number;
  predicted: number;
  exact: number;
}

export interface ScoreReport {
  cases: number;
  claims: Counts;
  comparisons: Counts;
  byFeature: Record<string, Counts>;
  errors: Array<{ caseId: string; missing: Label[]; extra: Label[]; outcomes: Array<{ predicted: Label; expected: Label }> }>;
}

const features = ['material','treatment','origin','appearance','mass','size'] as const;
const modes = ['asserted','denied','uncertain','quoted','alternatives'] as const;
const outcomes = ['supported','contradicted','inconclusive','unasserted'] as const;

function label(value: unknown): Label {
  const data = record(value, '标注');
  keys(data, ['feature','mode','start','end','outcome','part']);
  const start = integer(data.start, 0, 19_999, '起始位置');
  const end = integer(data.end, start + 1, 20_000, '结束位置');
  return {
    feature: oneOf(data.feature, features, '标注属性'),
    mode: oneOf(data.mode, modes, '陈述模式'),
    start, end,
    outcome: oneOf(data.outcome, outcomes, '结论'),
    part: data.part === null ? null : identifier(data.part, '部件')
  };
}

function key(label: Label): string {
  return JSON.stringify([label.feature,label.mode,label.start,label.end,label.part]);
}

export function annotation(value: unknown): Annotation {
  const data = record(value, '标注件');
  keys(data, ['caseId','listingVersion','certificateVersion','labels']);
  if (!Array.isArray(data.labels)) {
    throw new Error('标注件缺少声明数组');
  }
  const labels = data.labels.map(label);
  if (new Set(labels.map(key)).size !== labels.length) {
    throw new Error('同一部件和属性的文本位置重复标注');
  }
  return {
    caseId: identifier(data.caseId, '核对件'),
    listingVersion: identifier(data.listingVersion, '说明版本'),
    certificateVersion: identifier(data.certificateVersion, '证书版本'),
    labels
  };
}

function fromReport(report: AuditReport): Label[] {
  const comparisons = new Map(report.comparisons.map((row) => [row.claimId, row.result]));
  return report.listing.claims.map((claim) => ({
    feature: claim.feature, mode: claim.mode, part: claim.part,
    start: claim.span.start, end: claim.span.end,
    outcome: comparisons.get(claim.id) ?? 'inconclusive'
  }));
}

function blank(): Counts {
  return { expected: 0, predicted: 0, exact: 0 };
}

function update(total: Counts, expected: number, predicted: number, exact: number) {
  total.expected += expected;
  total.predicted += predicted;
  total.exact += exact;
}

export function score(reports: AuditReport[], annotations: Annotation[]): ScoreReport {
  const gold = new Map(annotations.map((item) => [item.caseId, item]));
  if (gold.size !== annotations.length || reports.length !== annotations.length ||
    new Set(reports.map((item) => item.caseId)).size !== reports.length) {
    throw new Error('标注与机器报告须按核对件一一对应');
  }
  const claims = blank();
  const comparisons = blank();
  const byFeature = Object.fromEntries(features.map((feature) => [feature, blank()]));
  const errors: ScoreReport['errors'] = [];
  for (const report of reports) {
    const expected = gold.get(report.caseId);
    if (!expected || expected.listingVersion !== report.input.listingVersion ||
      expected.certificateVersion !== report.input.certificateVersion) {
      throw new Error('人工标注与原文版本不一致：' + report.caseId);
    }
    const predicted = fromReport(report);
    const expectedMap = new Map(expected.labels.map((label) => [key(label), label]));
    const predictedMap = new Map(predicted.map((label) => [key(label), label]));
    const missing = expected.labels.filter((label) => !predictedMap.has(key(label)));
    const extra = predicted.filter((label) => !expectedMap.has(key(label)));
    const outcomes = predicted.flatMap((label) => {
      const match = expectedMap.get(key(label));
      return match && match.outcome !== label.outcome ? [{ predicted: label, expected: match }] : [];
    });
    const aligned = expected.labels.length - missing.length;
    update(claims, expected.labels.length, predicted.length, aligned);
    update(comparisons, expected.labels.length, predicted.length, aligned - outcomes.length);
    for (const feature of features) {
      const predictedCount = predicted.filter((label) => label.feature === feature).length;
      const expectedCount = expected.labels.filter((label) => label.feature === feature).length;
      const exact = predicted.filter((label) => label.feature === feature &&
        expectedMap.get(key(label))?.outcome === label.outcome).length;
      update(byFeature[feature], expectedCount, predictedCount, exact);
    }
    if (missing.length || extra.length || outcomes.length) {
      errors.push({ caseId: report.caseId, missing, extra, outcomes });
    }
  }
  return { cases: reports.length, claims, comparisons, byFeature, errors };
}
