import { digest } from './audit.js';
import type { AuditReport, Decision } from './audit.js';
import type { Comparison, Relation } from '../compare/evidence.js';
import { identifier, keys, lineText, oneOf, record } from '../io/schema.js';

export interface Resolution {
  claimId: string;
  outcome: Relation;
  reason: string;
  evidence: string[];
  /** 可选的逐编号复核；只允许改动该声明实际覆盖的编号。 */
  members?: Array<{ member: string; outcome: Relation; reason: string; evidence: string[] }>;
}

export interface ReviewRequest {
  caseId: string;
  reportDigest: string;
  reviewer: string;
  changes: Resolution[];
}

export interface Reviewed {
  caseId: string;
  reportDigest: string;
  reviewer: string;
  decisions: Comparison[];
  status: Decision;
  review: Resolution[];
}

export function reportDigest(report: AuditReport): string {
  return digest(JSON.stringify(report));
}

export function readReview(value: unknown): ReviewRequest {
  const row = record(value, '人工复核');
  keys(row, ['caseId','reportDigest','reviewer','changes']);
  const fingerprint = lineText(row.reportDigest, '报告指纹', 64);
  if (!/^[0-9a-f]{64}$/.test(fingerprint) || !Array.isArray(row.changes) ||
    row.changes.length === 0 || row.changes.length > 500) {
    throw new Error('需指定真实报告指纹及至少一项复核决定');
  }
  const changes: Resolution[] = row.changes.map((item) => {
    const data = record(item, '复核决定');
    keys(data, ['claimId','outcome','reason','evidence','members']);
    if (!Array.isArray(data.evidence) || data.evidence.length > 50) {
      throw new Error('复核证据须为不超过五十项的列表');
    }
    const evidence = data.evidence.map((name) => identifier(name, '证据编号'));
    if (new Set(evidence).size !== evidence.length) {
      throw new Error('复核证据编号重复');
    }
    let members: Resolution['members'];
    if (data.members !== undefined) {
      if (!Array.isArray(data.members) || data.members.length > 50) {
        throw new Error('逐编号复核须为不超过五十项的列表');
      }
      members = data.members.map((entry) => {
        const row = record(entry, '逐编号复核');
        keys(row, ['member','outcome','reason','evidence']);
        if (!Array.isArray(row.evidence) || row.evidence.length > 50) {
          throw new Error('逐编号证据须为不超过五十项的列表');
        }
        const rowEvidence = row.evidence.map((name) => identifier(name, '证据编号'));
        if (new Set(rowEvidence).size !== rowEvidence.length) {
          throw new Error('逐编号证据编号重复');
        }
        return {
          member: lineText(row.member, '编号', 12),
          outcome: oneOf(row.outcome, ['supported','contradicted','inconclusive','unasserted'], '编号结论'),
          reason: lineText(row.reason, '编号理由', 600),
          evidence: rowEvidence
        };
      });
      if (new Set(members.map((row) => row.member)).size !== members.length) {
        throw new Error('同一编号只能给出一个复核决定');
      }
    }
    return {
      claimId: identifier(data.claimId, '声明编号'),
      outcome: oneOf(data.outcome, ['supported','contradicted','inconclusive','unasserted'], '复核结论'),
      reason: lineText(data.reason, '复核理由', 600),
      evidence,
      ...(members === undefined ? {} : { members })
    };
  });
  if (new Set(changes.map((change) => change.claimId)).size !== changes.length) {
    throw new Error('同一声明只能给出一个复核决定');
  }
  return {
    caseId: identifier(row.caseId, '核对件编号'), reportDigest: fingerprint,
    reviewer: identifier(row.reviewer, '复核人编号'), changes
  };
}

export function applyReview(report: AuditReport, review: ReviewRequest): Reviewed {
  if (report.caseId !== review.caseId || reportDigest(report) !== review.reportDigest) {
    throw new Error('复核材料对应的报告版本已变化：' + report.caseId);
  }
  const known = new Map(report.comparisons.map((comparison) => [comparison.claimId, comparison]));
  const right = new Map(report.certificate.claims.map((claim) => [claim.id, claim]));
  const proposed = new Map<string, Resolution>();
  for (const change of review.changes) {
    const current = known.get(change.claimId);
    if (!current) {
      throw new Error('复核指向未知声明 ' + change.claimId);
    }
    if ((change.outcome === 'supported' || change.outcome === 'contradicted') && change.evidence.length === 0) {
      throw new Error('肯定或否定结论需要标记证书证据');
    }
    for (const evidence of change.evidence) {
      const cert = right.get(evidence);
      if (!cert || cert.part !== current.part || cert.feature !== current.feature) {
        throw new Error('复核证据需要属于同一部件和属性');
      }
    }
    if (change.members) {
      const scope = current.members?.map((row) => row.member) ?? [];
      if (!scope.length) {
        throw new Error('该声明没有可逐号复核的编号 ' + change.claimId);
      }
      for (const row of change.members) {
        if (!scope.includes(row.member)) {
          throw new Error('复核编号不在该声明的覆盖范围内 ' + row.member);
        }
        for (const evidence of row.evidence) {
          const cert = right.get(evidence);
          if (!cert || cert.part !== current.part || cert.feature !== current.feature) {
            throw new Error('逐编号证据需要属于同一部件和属性');
          }
          if (cert.memberScope?.members !== null && cert.memberScope?.members !== undefined &&
            !cert.memberScope.members.includes(row.member)) {
            throw new Error('编号 ' + row.member + ' 借用了未检测该编号的证据');
          }
        }
      }
    }
    proposed.set(change.claimId, change);
  }
  const decisions = report.comparisons.map((item) => {
    const change = proposed.get(item.claimId);
    if (!change) {
      return { ...item, evidence: [...item.evidence],
        ...(item.members ? { members: item.members.map((row) => ({ ...row, evidence: [...row.evidence] })) } : {}) };
    }
    const members = item.members?.map((row) => {
      const edited = change.members?.find((entry) => entry.member === row.member);
      return edited
        ? { member: row.member, result: edited.outcome, reason: edited.reason, evidence: [...edited.evidence] }
        : { ...row, evidence: [...row.evidence] };
    });
    return {
      ...item, result: change.outcome, evidence: [...change.evidence], reason: change.reason,
      ...(members ? { members } : {})
    };
  });
  let status: Decision = 'review';
  if (decisions.some((item) => item.result === 'contradicted')) {
    status = 'mismatch';
  } else if (decisions.some((item) => item.result === 'supported') &&
    decisions.every((item) => ['supported','unasserted'].includes(item.result)) &&
    report.listing.issues.length === 0 && report.certificate.issues.length === 0) {
    status = 'consistent';
  }
  return {
    caseId: report.caseId, reportDigest: review.reportDigest, reviewer: review.reviewer, decisions, status,
    review: review.changes.map((change) => ({
      ...change, evidence: [...change.evidence],
      ...(change.members ? { members: change.members.map((row) => ({ ...row, evidence: [...row.evidence] })) } : {})
    }))
  };
}
