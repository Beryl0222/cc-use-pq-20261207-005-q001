import type { Claim, Extraction } from '../claims/model.js';
import type { Lexicon } from '../text/lexicon.js';
import { contained, disjoint, joinRanges } from './ranges.js';

export type Relation = 'supported' | 'contradicted' | 'inconclusive' | 'unasserted';
export interface Comparison {
  claimId: string;
  part: string | null;
  feature: Claim['feature'];
  result: Relation;
  evidence: string[];
  reason: string;
}

type Directed = Exclude<Relation, 'unasserted'>;
type Proof = { relation: Directed; rule: string };
const active = (claim: Claim) => claim.mode === 'asserted' ||
  claim.mode === 'denied' || claim.mode === 'alternatives';
const uniqueFeature = new Set(['material', 'origin']);

function categorical(listing: Claim, certificate: Claim, dictionary: Lexicon): Proof {
  const forward = (actual: string, declared: string) => dictionary.entails(actual, declared);
  const compatible = (actual: string, declared: string) => forward(actual, declared) || forward(declared, actual);
  const allCertificateInside = certificate.values.every((actual) =>
    listing.values.some((declared) => forward(actual, declared)));
  const allListingInside = listing.values.every((declared) =>
    certificate.values.some((actual) => forward(declared, actual)));
  const anyCompatible = certificate.values.some((actual) =>
    listing.values.some((declared) => compatible(actual, declared)));

  if (listing.mode === 'denied') {
    if (certificate.mode === 'denied' && allListingInside) {
      return { relation: 'supported', rule: '同类否认' };
    }
    if (certificate.mode !== 'denied' && allCertificateInside) {
      return { relation: 'contradicted', rule: '检出已否认的属性' };
    }
    if (certificate.mode !== 'denied' && uniqueFeature.has(listing.feature) && !anyCompatible) {
      return { relation: 'supported', rule: '互斥结果排除该属性' };
    }
    return { relation: 'inconclusive', rule: '证据无法确认否认的全部范围' };
  }

  if (certificate.mode === 'denied') {
    return allListingInside
      ? { relation: 'contradicted', rule: '结论排除了全部声明值' }
      : { relation: 'inconclusive', rule: '否认证据不足以排除全部声明值' };
  }
  if (allCertificateInside) {
    return { relation: 'supported', rule: '结论义项包含在声明范围内' };
  }
  if (!anyCompatible && uniqueFeature.has(listing.feature)) {
    return { relation: 'contradicted', rule: '互斥义项' };
  }
  return { relation: 'inconclusive', rule: '相关义项不足以支持声明' };
}

function quantitative(listing: Claim, certificate: Claim): Proof {
  if (listing.unit !== certificate.unit || !listing.range || !certificate.range ||
    listing.mode === 'denied' || certificate.mode === 'denied') {
    return { relation: 'inconclusive', rule: '量值口径无法直接比较' };
  }
  if (contained(certificate.range, listing.range)) {
    return { relation: 'supported', rule: '结论区间完全落入声明' };
  }
  if (disjoint(certificate.range, listing.range)) {
    return { relation: 'contradicted', rule: '结论区间与声明不相交' };
  }
  return { relation: 'inconclusive', rule: '区间部分重合' };
}

function conflictingPair(a: Claim, b: Claim, dictionary: Lexicon): boolean {
  if (a.range && b.range && a.mode !== 'denied' && b.mode !== 'denied') {
    return disjoint(a.range, b.range);
  }
  if (a.mode === 'denied' && b.mode === 'denied') {
    return false;
  }
  return categorical(a, b, dictionary).relation === 'contradicted' &&
    categorical(b, a, dictionary).relation === 'contradicted';
}

function contradictory(source: Claim[], dictionary: Lexicon): string[] {
  const ids = new Set<string>();
  for (const [i, a] of source.entries()) {
    for (const b of source.slice(i + 1)) {
      if (conflictingPair(a, b, dictionary)) {
        ids.add(a.id);
        ids.add(b.id);
      }
    }
  }
  return [...ids];
}

function compareQuantitySet(subject: Claim, candidates: Claim[]): Proof | undefined {
  if (!subject.range || subject.mode === 'denied') {
    return undefined;
  }
  const numerical = candidates.filter((claim) => claim.range &&
    claim.unit === subject.unit && claim.mode !== 'denied');
  if (numerical.length < 2) {
    return undefined;
  }
  let combined = numerical[0].range!;
  for (const claim of numerical.slice(1)) {
    const intersected = joinRanges(combined, claim.range!);
    if (!intersected) {
      return { relation: 'inconclusive', rule: '证书量值限定相互冲突' };
    }
    combined = intersected;
  }
  return quantitative(subject, { ...numerical[0], range: combined });
}

function assess(subject: Claim, candidates: Claim[], dictionary: Lexicon): Comparison {
  const base = { claimId: subject.id, part: subject.part, feature: subject.feature };
  if (!active(subject)) {
    return { ...base, result: 'unasserted', reason: '原文为引用或不确定陈述', evidence: [] };
  }
  if (subject.part === null) {
    return { ...base, result: 'inconclusive', reason: '声明部件未能确定', evidence: [] };
  }
  const accepted = candidates.filter(active);
  if (!accepted.length) {
    return { ...base, result: 'inconclusive', reason: '证书缺少同部件同属性确认证据',
      evidence: candidates.map((claim) => claim.id) };
  }
  const inconsistent = contradictory(accepted, dictionary);
  if (inconsistent.length) {
    return { ...base, result: 'inconclusive', reason: '证书内部证据冲突', evidence: inconsistent };
  }
  const numericProof = compareQuantitySet(subject, accepted);
  if (numericProof) {
    return { ...base, result: numericProof.relation, reason: numericProof.rule,
      evidence: accepted.map((claim) => claim.id) };
  }
  const comparisons = accepted.map((claim) => ({
    id: claim.id, proof: subject.range ? quantitative(subject, claim) : categorical(subject, claim, dictionary)
  }));
  const supporting = comparisons.filter((item) => item.proof.relation === 'supported');
  const opposing = comparisons.filter((item) => item.proof.relation === 'contradicted');
  if (supporting.length && opposing.length) {
    return { ...base, result: 'inconclusive', reason: '支持和反证同时存在',
      evidence: [...supporting, ...opposing].map((item) => item.id) };
  }
  const directional = supporting.length ? supporting : opposing;
  const relevant = directional.length ? directional : comparisons;
  return { ...base, result: relevant[0].proof.relation,
    reason: [...new Set(relevant.map((item) => item.proof.rule))].join('；'),
    evidence: relevant.map((item) => item.id) };
}

export function compare(listing: Extraction, certificate: Extraction, lexicon: Lexicon): Comparison[] {
  if (listing.kind !== 'listing' || certificate.kind !== 'certificate' ||
    listing.lexiconRevision !== lexicon.revision || certificate.lexiconRevision !== lexicon.revision) {
    throw new Error('只能比较使用同一词表版本的商品说明及鉴定结论');
  }
  const byScope = new Map<string, Claim[]>();
  for (const claim of certificate.claims) {
    if (claim.part === null) {
      continue;
    }
    const key = claim.part + '/' + claim.feature;
    const list = byScope.get(key) ?? [];
    list.push(claim);
    byScope.set(key, list);
  }
  return listing.claims.map((claim) =>
    assess(claim, byScope.get(claim.part + '/' + claim.feature) ?? [], lexicon));
}
