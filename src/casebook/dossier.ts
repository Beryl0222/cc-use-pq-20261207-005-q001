import type { Claim } from '../claims/model.js';
import type { AuditReport } from './audit.js';
import { digest } from './audit.js';
import { reportDigest } from './review.js';
import type { BatchItem } from '../io/schema.js';
import type { Span } from '../text/source.js';
import type { Relation } from '../compare/evidence.js';

interface Reference {
  side: 'listing' | 'certificate';
  claimId: string;
  attribute: Claim['feature'];
  part: string | null;
  mode: Claim['mode'];
  matched: Span;
  clause: Span;
  scope?: Span;
  cue?: Span;
  members?: string[];
  memberKind?: string;
}

interface MemberNote {
  side: 'listing' | 'certificate';
  part: string;
  members: string[];
  kind: string;
  span: Span;
}

interface DocumentCopy {
  version: string;
  digest: string;
  text: string;
}

interface Packet {
  format: 'stone-dossier-1';
  caseId: string;
  dictionaryDigest: string;
  originReport: string;
  status: AuditReport['decision'];
  documents: { listing: DocumentCopy; certificate: DocumentCopy };
  references: Reference[];
  memberNotes: MemberNote[];
  verdicts: Array<{
    claimId: string;
    relation: Relation;
    evidence: string[];
    explanation: string;
  }>;
}

function reference(side: Reference['side'], claim: Claim): Reference {
  return {
    side,
    claimId: claim.id,
    attribute: claim.feature,
    part: claim.part,
    mode: claim.mode,
    matched: claim.span,
    clause: claim.clause,
    scope: claim.scope,
    cue: claim.cue,
    ...(claim.memberScope ? {
      members: claim.memberScope.members ?? undefined,
      memberKind: claim.memberScope.kind
    } : {})
  };
}

function copy(text: string, version: string): DocumentCopy {
  return { text, version, digest: digest(text) };
}

function refKey(side: Reference['side'], id: string): string {
  return side + '/' + id;
}

function verifySpan(span: Span, text: string): void {
  if (span.start < 0 || span.end <= span.start || span.end > text.length ||
    !Number.isInteger(span.start) || !Number.isInteger(span.end) ||
    text.slice(span.start,span.end) !== span.text) {
    throw new Error('证据包的原文位置无效');
  }
}

export function inspectPacket(packet: Packet) {
  if (packet.format !== 'stone-dossier-1' || !/^[a-f0-9]{64}$/.test(packet.originReport) ||
    !/^[a-f0-9]{64}$/.test(packet.dictionaryDigest)) {
    throw new Error('证据包缺少有效来源指纹');
  }
  if (!Array.isArray(packet.memberNotes) || !Array.isArray(packet.references)) {
    throw new Error('证据包缺少编号状态列表');
  }
  for (const note of packet.memberNotes) {
    verifySpan(note.span, packet.documents[note.side].text);
    if (!note.members.length) {
      throw new Error('编号状态没有指向具体编号');
    }
  }
  for (const side of ['listing','certificate'] as const) {
    const doc = packet.documents[side];
    if (digest(doc.text) !== doc.digest || !doc.version) {
      throw new Error('证据包携带的原文发生变化');
    }
  }
  const byId = new Map<string,Reference>();
  for (const row of packet.references) {
    const key = refKey(row.side,row.claimId);
    if (byId.has(key)) {
      throw new Error('证据包包含重复的声明编号');
    }
    const text = packet.documents[row.side].text;
    for (const span of [row.matched,row.clause,row.scope,row.cue]) {
      if (span) {
        verifySpan(span,text);
      }
    }
    if (row.clause.start > row.matched.start || row.clause.end < row.matched.end) {
      throw new Error('引用片段超出所在分句');
    }
    byId.set(key,row);
  }
  const seen = new Set<string>();
  let definite = 0;
  for (const verdict of packet.verdicts) {
    const key = refKey('listing',verdict.claimId);
    const left = byId.get(key);
    if (!left || seen.has(key)) {
      throw new Error('证据结论没有唯一的商品声明');
    }
    seen.add(key);
    if (verdict.relation === 'supported' || verdict.relation === 'contradicted') {
      definite += 1;
      if (verdict.evidence.length === 0) {
        throw new Error('确定结论缺少鉴定证据');
      }
    }
    for (const id of verdict.evidence) {
      const right = byId.get(refKey('certificate',id));
      if (!right || left.part !== right.part || left.attribute !== right.attribute) {
        throw new Error('证据不能跨部件或类型使用');
      }
    }
  }
  const listingCount = packet.references.filter((row) => row.side === 'listing').length;
  if (listingCount !== packet.verdicts.length) {
    throw new Error('证据包未收录全部商品声明的结论');
  }
  return { caseId:packet.caseId, declarations:listingCount, definite, verified:true };
}

export function collectPacket(report: AuditReport, input: BatchItem): Packet {
  const documents = {
    listing:copy(input.listing,input.listingVersion),
    certificate:copy(input.certificate,input.certificateVersion)
  };
  if (report.caseId !== input.caseId || report.input.listingVersion !== documents.listing.version ||
    report.input.certificateVersion !== documents.certificate.version ||
    report.input.listingDigest !== documents.listing.digest ||
    report.input.certificateDigest !== documents.certificate.digest) {
    throw new Error('出具时的文案和证书必须对应原报告');
  }
  const packet: Packet = {
    format:'stone-dossier-1',
    caseId:report.caseId,
    dictionaryDigest:report.input.dictionaryDigest,
    originReport:reportDigest(report),
    status:report.decision,
    documents,
    references:[
      ...report.listing.claims.map((claim) => reference('listing',claim)),
      ...report.certificate.claims.map((claim) => reference('certificate',claim))
    ],
    memberNotes:[
      ...report.listing.memberStatuses.map((status) => ({
        side:'listing' as const, part:status.part, members:[...status.members],
        kind:status.kind, span:status.span
      })),
      ...report.certificate.memberStatuses.map((status) => ({
        side:'certificate' as const, part:status.part, members:[...status.members],
        kind:status.kind, span:status.span
      }))
    ],
    verdicts:report.comparisons.map((row) => ({
      claimId:row.claimId, relation:row.result, evidence:[...row.evidence], explanation:row.reason
    }))
  };
  inspectPacket(packet);
  return packet;
}

function intervals(refs: Reference[], maximum: number): Span[] {
  const ordered = refs.map((row) => row.clause).sort((a, b) => a.start - b.start || a.end - b.end);
  const unique = new Set<string>();
  const excerpts: Span[] = [];
  for (const span of ordered) {
    const key = span.start + ':' + span.end;
    if (!unique.has(key)) {
      unique.add(key);
      excerpts.push(span);
      if (excerpts.length === maximum) {
        break;
      }
    }
  }
  return excerpts;
}

export function readPacket(packet: Packet, selected: string, maximum: number) {
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 20) {
    throw new Error('附带分句条数超出范围');
  }
  inspectPacket(packet);
  const verdict = packet.verdicts.find((row) => row.claimId === selected);
  if (!verdict) {
    throw new Error('证据包中没有该商品声明');
  }
  const left = packet.references.filter((row) => row.side === 'listing' && row.claimId === selected);
  const right = packet.references.filter((row) => row.side === 'certificate' && verdict.evidence.includes(row.claimId));
  return {
    caseId:packet.caseId,
    report:packet.originReport,
    verdict,
    listing:{ refs:left, excerpts:intervals(left,maximum) },
    certificate:{ refs:right, excerpts:intervals(right,maximum) }
  };
}
