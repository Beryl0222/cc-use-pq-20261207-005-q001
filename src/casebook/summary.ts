import type { Claim, Issue } from '../claims/model.js';
import type { AuditReport } from './audit.js';
import type { Comparison } from '../compare/evidence.js';
import type { Span } from '../text/source.js';

export type DeskReason = 'text-gap' | 'material-conflict' | 'measurement-conflict' |
  'unclear-certificate' | 'attribute-conflict' | 'possible-claim' | 'unbound-part' | 'member-gap';

interface Item {
  caseId: string;
  priority: number;
  reason: DeskReason;
  side: 'listing' | 'certificate';
  subject?: string;
  span?: Span;
  members?: string[];
  message: string;
}

function issueReason(issue: Issue): DeskReason {
  if (issue.rule === 'unbound-part') {
    return 'unbound-part';
  }
  if (issue.rule === 'unresolved-member' || issue.rule === 'duplicate-member' ||
    issue.rule === 'missing-member') {
    return 'member-gap';
  }
  return 'text-gap';
}

function itemFromIssue(caseId: string, side: Item['side'], issue: Issue): Item {
  const reason = issueReason(issue);
  return {
    caseId, side, reason, priority: reason === 'text-gap' ? 3 : 2,
    span: issue.span, message: issue.detail
  };
}

function deskReason(claim: Claim, comparison: Comparison): DeskReason | undefined {
  switch (comparison.result) {
    case 'supported':
      return undefined;
    case 'unasserted':
      return claim.mode === 'uncertain' ? 'possible-claim' : undefined;
    case 'inconclusive':
      if (claim.part === null) {
        return 'unbound-part';
      }
      return comparison.members?.some((row) => row.result === 'inconclusive') ? 'member-gap' : 'unclear-certificate';
    case 'contradicted':
      if (claim.feature === 'material') {
        return 'material-conflict';
      }
      if (claim.range) {
        return 'measurement-conflict';
      }
      return 'attribute-conflict';
  }
}

function priority(reason: DeskReason): number {
  switch (reason) {
    case 'material-conflict':
      return 0;
    case 'measurement-conflict':
    case 'attribute-conflict':
      return 1;
    case 'unclear-certificate':
    case 'unbound-part':
    case 'member-gap':
      return 2;
    case 'text-gap':
      return 3;
    case 'possible-claim':
      return 4;
  }
}

export function reviewQueue(reports: AuditReport[], limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error('复核件数须介于一和一千条');
  }
  const tasks: Item[] = [];
  for (const report of reports) {
    for (const comparison of report.comparisons) {
      const claim = report.listing.claims.find((row) => row.id === comparison.claimId);
      if (!claim) {
        throw new Error('报告缺少用于排队的声明位置');
      }
      const reason = deskReason(claim,comparison);
      if (!reason) {
        continue;
      }
      tasks.push({
        caseId:report.caseId, side:'listing', reason, priority:priority(reason),
        subject:claim.id, span:claim.span, message:comparison.reason,
        ...(claim.memberScope?.members ? { members: [...claim.memberScope.members] } : {})
      });
    }
    for (const side of ['listing','certificate'] as const) {
      for (const issue of report[side].issues) {
        tasks.push(itemFromIssue(report.caseId,side,issue));
      }
    }
  }
  const categories: Partial<Record<DeskReason,number>> = {};
  for (const task of tasks) {
    categories[task.reason] = (categories[task.reason] ?? 0) + 1;
  }
  const ordered = tasks.sort((a, b) => a.priority - b.priority || a.caseId.localeCompare(b.caseId) ||
    a.side.localeCompare(b.side) || (a.span?.start ?? -1) - (b.span?.start ?? -1));
  return {
    inspected:reports.length,
    pending:tasks.length,
    categories,
    shown:Math.min(tasks.length,limit),
    items:ordered.slice(0,limit)
  };
}
