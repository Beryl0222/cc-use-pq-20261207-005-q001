import type { Claim, Extraction, MemberScope } from '../claims/model.js';
import type { Lexicon } from '../text/lexicon.js';
import type { PartSpec } from '../io/schema.js';
import { contained, disjoint, joinRanges } from './ranges.js';

export type Relation = 'supported' | 'contradicted' | 'inconclusive' | 'unasserted';
export interface Comparison {
  claimId: string;
  part: string | null;
  feature: Claim['feature'];
  result: Relation;
  evidence: string[];
  reason: string;
  /** 逐编号的结论；整组声明在这里保留各成员的证据，避免个别支持被显示成全部支持。 */
  members?: MemberFinding[];
  scope?: MemberScope;
}

export interface MemberFinding {
  member: string;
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

function assessCandidates(subject: Claim, candidates: Claim[], dictionary: Lexicon): Comparison {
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

/** 一条证书声明覆盖哪些编号；null 表示没有逐号限制，对整组有效。 */
function coverage(claim: Claim): string[] | null {
  if (!claim.memberScope || claim.memberScope.members === null) {
    return null;
  }
  return claim.memberScope.members;
}

function covers(claim: Claim, member: string): boolean {
  const members = coverage(claim);
  return members === null || members.includes(member);
}

function scopeKey(part: string, feature: Claim['feature']): string {
  return part + '/' + feature;
}

/**
 * 组内例外只覆盖它明确更改的属性。当同一部件和属性已有覆盖组内其他编号的整组说法，
 * 而某条逐号说法只点到组内一部分时，这条说法就是例外：整组声明在被它覆盖的编号上不再重复计分。
 * 只点到部分编号但没有相应整组说法时，不当作例外，避免把抽检样本误当成整组边界。
 */
function exceptionClaims(claims: Claim[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const claim of claims) {
    if (!claim.memberScope || claim.part === null || claim.memberScope.members === null) {
      continue;
    }
    const key = scopeKey(claim.part, claim.feature);
    const members = groups.get(key) ?? [];
    for (const member of claim.memberScope.members) {
      if (!members.includes(member)) {
        members.push(member);
      }
    }
    groups.set(key, members);
  }
  const exceptions = new Map<string, string[]>();
  for (const claim of claims) {
    if (!claim.memberScope || claim.memberScope.kind !== 'unit' || claim.part === null ||
      claim.memberScope.members === null) {
      continue;
    }
    const key = scopeKey(claim.part, claim.feature);
    const groupMembers = groups.get(key);
    if (!groupMembers || !groupMembers.some((member) => !claim.memberScope!.members!.includes(member))) {
      continue;
    }
    exceptions.set(claim.id, [...claim.memberScope.members]);
  }
  return exceptions;
}

/** 某个编号是否已被同部件、同属性的另一条例外单独说明。 */
function suppliedMember(
  exceptions: Map<string, string[]>, subject: Claim, member: string
): boolean {
  if (!subject.part) {
    return false;
  }
  const key = scopeKey(subject.part, subject.feature);
  const own = exceptions.get(subject.id);
  if (own?.includes(member)) {
    return false;
  }
  for (const [id, members] of exceptions) {
    if (id === subject.id || !members.includes(member)) {
      continue;
    }
    const other = claimParts.get(id);
    if (other === key) {
      return true;
    }
  }
  return false;
}

let claimParts = new Map<string, string>();
let catalogue = new Map<string, Set<string>>();

function catalogueOf(parts: PartSpec[] | undefined): Map<string, Set<string>> {
  return new Map((parts ?? []).map((part) => [part.code, new Set(part.members)]));
}

function catalogueEntry(part: string): Set<string> {
  return catalogue.get(part) ?? new Set<string>();
}

function excludedMembers(parts: PartSpec[] | undefined): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const part of parts ?? []) {
    if (part.excluded.length) {
      map.set(part.code, new Set(part.excluded));
    }
  }
  return map;
}

/** 商品原文点到但本件清单已排除的编号：保留状态，不参与证据比对。 */
function splitExcluded(
  members: string[], excluded: Set<string> | undefined
): { active: string[]; removed: string[] } {
  if (!excluded || excluded.size === 0) {
    return { active: members, removed: [] };
  }
  const active: string[] = [];
  const removed: string[] = [];
  for (const member of members) {
    (excluded.has(member) ? removed : active).push(member);
  }
  return { active, removed };
}

function memberAssess(
  subject: Claim, member: string, candidates: Claim[], dictionary: Lexicon,
  supplied: Set<string>, certificate: Extraction
): MemberFinding {
  const inPart = candidates.filter((claim) => claim.part === subject.part && claim.feature === subject.feature);
  const sampled = samplingOnly(certificate, subject.part!, subject.feature, member);
  if (sampled) {
    return { member, result: 'inconclusive', evidence: [],
      reason: '证书只抽检了组内其他编号，未检测编号 ' + member + '，不能借用邻件结果' };
  }
  if (supplied.has(member)) {
    return { member, result: 'inconclusive', reason: '已由组内例外单独说明，不在本条整组声明中重复计分', evidence: [] };
  }
  const usable = inPart.filter((claim) => covers(claim, member));
  const proof = assessCandidates(subject, usable, dictionary);
  return {
    member,
    result: proof.result,
    evidence: proof.evidence,
    reason: proof.result === 'inconclusive' && proof.evidence.length === 0
      ? '证书未检测或未提及编号 ' + member
      : proof.reason
  };
}

/**
 * 证书以“抽检”等措辞只列出组内部分编号时，未列出的编号视为未检测：
 * 即使同组其他编号有同型号结果，也不能作为该编号的证据。
 */
function samplingOnly(
  certificate: Extraction, part: string, feature: Claim['feature'], member: string
): boolean {
  const scopes = certificate.claims.filter((claim) =>
    claim.part === part && claim.feature === feature && claim.memberScope?.kind === 'sampled');
  return scopes.length > 0 && scopes.every((claim) => !claim.memberScope!.members!.includes(member));
}

function summarizeMembers(
  members: MemberFinding[], exceptional: boolean
): { result: Relation; reason: string } {
  const contradicted = members.filter((item) => item.result === 'contradicted');
  const supported = members.filter((item) => item.result === 'supported');
  const pending = members.filter((item) => item.result !== 'supported' && item.result !== 'contradicted');
  const label = exceptional ? '例外编号' : '整组声明';
  const allSupported = supported.length === members.length;
  if (contradicted.length) {
    return {
      result: 'contradicted',
      reason: label + '中有编号与证书冲突：' +
        contradicted.map((item) => item.member + '（' + item.reason + '）').join('、')
    };
  }
  if (allSupported) {
    return {
      result: 'supported',
      reason: label + '的全部编号 ' + members.map((item) => item.member).join('、') + ' 均有支持证据'
    };
  }
  const detail = [...pending, ...contradicted].map((item) => item.member + '（' + item.reason + '）').join('、');
  return {
    result: 'inconclusive',
    reason: label + '未能全部核实：' + detail +
      (supported.length ? '；已支持 ' + supported.map((item) => item.member).join('、') : '')
  };
}

function assess(
  subject: Claim, candidates: Claim[], dictionary: Lexicon,
  exceptions: Map<string, string[]>, excluded: Map<string, Set<string>>, certificate: Extraction
): Comparison {
  if (!subject.part) {
    return assessCandidates(subject, candidates, dictionary);
  }
  const scope = subject.memberScope
    ? (exceptions.has(subject.id)
      ? { ...subject.memberScope, kind: 'exception' as const }
      : subject.memberScope)
    : undefined;
  if (!active(subject)) {
    const base = assessCandidates(subject, candidates, dictionary);
    return scope ? { ...base, scope } : base;
  }
  const members = subject.memberScope?.members;
  if (!members) {
    return scope
      ? { ...assessCandidates(subject, candidates, dictionary), scope }
      : assessCandidates(subject, candidates, dictionary);
  }
  const known = catalogueEntry(subject.part);
  const unknown = members.filter((member) => !known.has(member));
  const partitioned = splitExcluded(members, excluded.get(subject.part));
  const usable = partitioned.active.filter((member) => !unknown.includes(member));
  if (partitioned.removed.length) {
    return {
      claimId: subject.id, part: subject.part, feature: subject.feature,
      result: 'inconclusive', evidence: [],
      reason: '声明点到本件清单已排除的编号：' + partitioned.removed.join('、') +
        (usable.length ? '；其余编号 ' + usable.join('、') + ' 另行核对，不并入本条结论' : ''),
      scope,
      members: partitioned.removed.map((member) => ({
        member, result: 'inconclusive' as const, evidence: [], reason: '编号已从本件部件清单排除'
      }))
    };
  }
  const exception = exceptions.has(subject.id);
  const selected = usable.filter((member) => {
    if (exception) {
      return true;
    }
    return !suppliedMember(exceptions, subject, member);
  });
  if (selected.length === 0) {
    return {
      claimId: subject.id, part: subject.part, feature: subject.feature,
      result: 'inconclusive', reason: '组内全部编号已由例外单独说明', evidence: [],
      members: [], scope
    };
  }
  const findings: MemberFinding[] = unknown.map((member) => ({
    member, result: 'inconclusive' as const, evidence: [],
    reason: '编号不在本件部件清单中，无法核实'
  }));
  const supplied = new Set(usable.filter((member) => !selected.includes(member)));
  findings.push(...selected.map((member) => memberAssess(subject, member,
    candidates.filter((claim) => claim.part === subject.part && claim.feature === subject.feature),
    dictionary, supplied, certificate)));
  const summary = summarizeMembers(findings, exception);
  return {
    claimId: subject.id, part: subject.part, feature: subject.feature,
    result: summary.result, reason: summary.reason,
    evidence: [...new Set(findings.flatMap((item) => item.evidence))],
    members: findings, scope
  };
}


export function compare(
  listing: Extraction, certificate: Extraction, lexicon: Lexicon,
  parts?: PartSpec[]
): Comparison[] {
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
  const exceptions = exceptionClaims(listing.claims);
  claimParts = new Map(listing.claims.filter((claim) => claim.part !== null)
    .map((claim) => [claim.id, scopeKey(claim.part!, claim.feature)]));
  const excluded = excludedMembers(parts);
  catalogue = catalogueOf(parts);
  return listing.claims.map((claim) =>
    assess(claim, byScope.get(claim.part + '/' + claim.feature) ?? [], lexicon, exceptions, excluded,
      certificate));
}
