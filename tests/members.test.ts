import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Auditor, verifyEvidence } from '../src/casebook/audit.js';
import type { AuditReport } from '../src/casebook/audit.js';
import { applyReview, readReview, reportDigest } from '../src/casebook/review.js';
import { reviewQueue } from '../src/casebook/summary.js';
import { collectPacket, inspectPacket, readPacket } from '../src/casebook/dossier.js';
import { batchItem } from '../src/io/schema.js';
import type { BatchItem } from '../src/io/schema.js';
import { normalizeMember } from '../src/parts/members.js';
import { pair, sampleDictionary } from './support.js';

const auditor = new Auditor(sampleDictionary());

const parts = [
  { code: 'item', aliases: ['整件', '整体'], members: [], excluded: [] },
  { code: 'main', aliases: ['主石', '裸石'], members: ['1'], excluded: [] },
  { code: 'accent', aliases: ['配石', '辅石', '侧石'], members: ['2', '3', '4'], excluded: [] }
];
const aliases = [
  { text: '辅石 02', part: 'accent', member: '2' },
  { text: '侧石 3', part: 'accent', member: '3' },
  { text: '4 号', part: 'accent', member: '4' }
];

function item(listing: string, certificate: string, overrides: Partial<BatchItem> = {}): BatchItem {
  return { ...pair(listing, certificate, 'accent'), parts, aliases, ...overrides };
}

function byId(report: AuditReport, id: string) {
  const found = report.comparisons.find((row) => row.claimId === id);
  assert.ok(found);
  return found;
}

test('编号表达归并写法，中文、阿拉伯和补零编号指向同一件', () => {
  assert.equal(normalizeMember('02'), '2');
  assert.equal(normalizeMember('二'), '2');
  assert.equal(normalizeMember('第十二号'), '12');
  assert.equal(normalizeMember('２０'), '20');
  assert.equal(normalizeMember('四号'), '4');
});

test('组内范围与例外只覆盖它更改的属性，其余整组声明继续适用', () => {
  const report = auditor.audit(item(
    '配石二至四号均为石英，三号仅为玻璃。配石整组未染色。',
    '辅石 02 为石英。侧石 3 为玻璃。4 号未检出染色。'));
  verifyEvidence(report, item(
    '配石二至四号均为石英，三号仅为玻璃。配石整组未染色。',
    '辅石 02 为石英。侧石 3 为玻璃。4 号未检出染色。'));
  assert.deepEqual(report.listing.claims.map((claim) =>
    [claim.feature, claim.values, claim.memberScope?.kind, claim.memberScope?.members]), [
    ['material', ['quartz'], 'group', ['2', '3', '4']],
    ['material', ['glass'], 'unit', ['3']],
    ['treatment', ['dye'], 'group', ['2', '3', '4']]
  ]);
  const group = byId(report, 'c1');
  assert.deepEqual(group.members?.map((row) => [row.member, row.result]),
    [['2', 'supported'], ['4', 'inconclusive']]);
  assert.equal(group.members?.find((row) => row.member === '3'), undefined);
  const exception = byId(report, 'c2');
  assert.equal(exception.scope?.kind, 'exception');
  assert.deepEqual(exception.members?.map((row) => [row.member, row.result]), [['3', 'supported']]);
  const treatment = byId(report, 'c3');
  assert.equal(treatment.scope?.kind, 'group');
  assert.deepEqual(treatment.scope?.members, ['2', '3', '4']);
  assert.deepEqual(treatment.members?.map((row) => [row.member, row.result]),
    [['2', 'inconclusive'], ['3', 'inconclusive'], ['4', 'supported']]);
});

test('例外不影响未被它更改的属性，跨属性的处理声明保持原范围', () => {
  const report = auditor.audit(item(
    '配石二至四号均为石英，三号为玻璃。配石整组未注胶。',
    '辅石 02 为石英。侧石 3 为玻璃。'));
  const treatment = report.comparisons.find((row) => row.feature === 'treatment');
  assert.ok(treatment);
  assert.deepEqual(treatment.scope?.members, ['2', '3', '4']);
  assert.equal(treatment.members?.find((row) => row.member === '3')?.result, 'inconclusive');
});

test('证书只抽检组内部分编号时，未检测编号不得借用同组邻件结果', () => {
  const input = item('配石二至四号均为石英。', '配石抽检二号、三号为石英。');
  const report = auditor.audit(input);
  verifyEvidence(report, input);
  assert.equal(report.certificate.claims[0].memberScope?.kind, 'sampled');
  const [comparison] = report.comparisons;
  assert.equal(comparison.result, 'inconclusive');
  assert.deepEqual(comparison.members?.map((row) => [row.member, row.result, row.evidence]), [
    ['2', 'supported', ['c1']],
    ['3', 'supported', ['c1']],
    ['4', 'inconclusive', []]
  ]);
  assert.match(comparison.members![2].reason, /未检测|不能借用/);
  assert.equal(report.decision, 'review');
});

test('报告后续补齐未检测编号时，原有确认只留在原编号上', () => {
  const earlier = auditor.audit(item('配石二至四号均为石英。', '配石二号为石英。'));
  assert.deepEqual(earlier.comparisons[0].members?.map((row) => [row.member, row.result, row.evidence]), [
    ['2', 'supported', ['c1']],
    ['3', 'inconclusive', []],
    ['4', 'inconclusive', []]
  ]);
  const later = auditor.audit(item('配石二至四号均为石英。',
    '配石二号为石英。配石三号为石英。配石四号为石英。'));
  assert.deepEqual(later.comparisons[0].members?.map((row) => [row.member, row.result, row.evidence]), [
    ['2', 'supported', ['c1']],
    ['3', 'supported', ['c2']],
    ['4', 'supported', ['c3']]
  ]);
  assert.equal(later.decision, 'consistent');
});

test('编号缺失、重复指向或被排除的部件保留可核实状态', () => {
  const missing = auditor.audit(item('配石二号至七号均为石英。', '配石二号为石英。',
    { parts: [...parts.slice(0, 2), { ...parts[2], excluded: ['5'] }] }));
  const unresolved = missing.listing.memberStatuses.filter((row) => row.kind === 'unresolved');
  const excluded = missing.listing.memberStatuses.filter((row) => row.kind === 'excluded');
  assert.deepEqual(unresolved.map((row) => row.members[0]), ['6', '7']);
  assert.deepEqual(excluded.map((row) => row.members[0]), ['5']);
  assert.ok(missing.listing.issues.some((issue) => issue.rule === 'unresolved-member'));
  const comparison = missing.comparisons[0];
  assert.equal(comparison.result, 'inconclusive');
  assert.deepEqual(comparison.members?.map((row) => [row.member, row.result]),
    [['5', 'inconclusive']]);
  assert.match(comparison.reason, /排除/);

  const duplicate = auditor.audit(item('主石一号与配石二号均为翡翠。', '主石一号为翡翠。'));
  assert.deepEqual(duplicate.listing.claims.map((claim) => claim.part), ['main', 'accent']);
  assert.equal(duplicate.listing.claims[1].memberScope?.members?.[0], '2');
  assert.equal(byId(duplicate, 'c1').result, 'supported');
  assert.equal(byId(duplicate, 'c2').result, 'inconclusive');
});

test('同一编号被两个部件共用时标为重复，不猜测归属', () => {
  const shared = [
    parts[0],
    { code: 'main', aliases: ['主石'], members: ['1'], excluded: [] },
    { code: 'accent', aliases: ['配石'], members: ['1', '2'], excluded: [] }
  ];
  const report = auditor.audit(item('主石一号与配石一号均为翡翠。', '主石一号为翡翠。', { parts: shared }));
  const duplicate = report.listing.memberStatuses.find((row) => row.kind === 'duplicate');
  assert.ok(duplicate);
  assert.deepEqual(duplicate.members, ['1']);
  assert.ok(report.listing.issues.some((issue) => issue.rule === 'duplicate-member'));
});

test('简称按来件登记，同一简称在另一件可有不同含义', () => {
  const first = auditor.audit(item('配石二至四号均为石英。', '辅石 02 为石英。'));
  assert.equal(first.certificate.claims[0].part, 'accent');
  assert.deepEqual(first.certificate.claims[0].memberScope?.members, ['2']);

  const secondParts = [
    { code: 'item', aliases: ['整件'], members: [], excluded: [] },
    { code: 'main', aliases: ['主石'], members: [], excluded: [] },
    { code: 'accent', aliases: ['配石'], members: ['2', '3', '4'], excluded: [] }
  ];
  const second = auditor.audit({
    ...pair('配石二至四号均为石英。', '辅石 02 为石英。', 'other'),
    parts: secondParts,
    aliases: [{ text: '辅石 02', part: 'main', member: '1' }]
  });
  assert.equal(second.certificate.claims[0].part, 'main');
  assert.deepEqual(second.certificate.claims[0].memberScope?.members, ['1']);
});

test('来件清单拒绝重复编号、排除与可核对并存及同名简称为两义', () => {
  const base = { caseId: 'x', listing: '配石石英', certificate: '配石石英',
    listingVersion: 'l1', certificateVersion: 'c1', parts, aliases };
  assert.deepEqual(batchItem(base), base);
  assert.throws(() => batchItem({ ...base, parts: [{ ...parts[2], aliases: ['配石'], members: ['2', '2', '3'], excluded: [] }] }), /重复/);
  assert.throws(() => batchItem({ ...base, parts: [{ ...parts[2], aliases: ['配石'], members: ['2'], excluded: ['2'] }] }), /排除号码|排除编号/);
  assert.throws(() => batchItem({ ...base, aliases: [
    { text: '辅石 02', part: 'accent', member: '2' },
    { text: '辅石 02', part: 'main', member: '1' }
  ] }), /同名|含义/);
  assert.throws(() => batchItem({ ...base, listing: '甲', certificate: '甲', extra: 1 }), /字段/);
});

test('证据包与人工复核保留逐编号结论，越界编号不得复核', () => {
  const input = item('配石二至四号均为石英，三号仅为玻璃。', '辅石 02 为石英。');
  const report = auditor.audit(input);
  assert.deepEqual(verifyEvidence(report, input), undefined);
  const packet = collectPacket(report, input);
  assert.deepEqual(inspectPacket(packet), { caseId: 'accent', declarations: 2, definite: 0, verified: true });
  const reference = packet.references.find((row) => row.claimId === 'c1' && row.side === 'listing');
  assert.deepEqual(reference?.members, ['2', '3', '4']);
  assert.equal(reference?.memberKind, 'group');
  assert.deepEqual(readPacket(packet, 'c1', 5).verdict.relation, 'inconclusive');

  const fingerprint = reportDigest(report);
  const review = readReview({
    caseId: 'accent', reportDigest: fingerprint, reviewer: 'reader-9',
    changes: [{
      claimId: 'c1', outcome: 'inconclusive', reason: '按原件分组核实编号',
      evidence: ['c1'],
      members: [{ member: '4', outcome: 'inconclusive', reason: '未检测四号', evidence: [] }]
    }]
  });
  const reviewed = applyReview(report, review);
  const decision = reviewed.decisions.find((row) => row.claimId === 'c1');
  assert.deepEqual(decision?.members?.map((row) => [row.member, row.result]), [
    ['2', 'supported'], ['4', 'inconclusive']
  ]);
  const outOfScope = readReview({
    caseId: 'accent', reportDigest: fingerprint, reviewer: 'reader-9',
    changes: [{ claimId: 'c1', outcome: 'inconclusive', reason: '越界',
      evidence: [], members: [{ member: '9', outcome: 'inconclusive', reason: '越界', evidence: [] }] }]
  });
  assert.throws(() => applyReview(report, outOfScope), /覆盖范围/);
});

test('待办按编号缺口单独列出，并保留可核对的编号名单', () => {
  const report = auditor.audit(item('配石二至四号均为石英。', '配石抽检二号、三号为石英。'));
  const queue = reviewQueue([report], 5);
  const task = queue.items.find((row) => row.subject === 'c1');
  assert.ok(task);
  assert.equal(task.reason, 'member-gap');
  assert.deepEqual(task.members, ['2', '3', '4']);
  assert.match(task.message, /4/);
});

test('抽取在无清单时不把计量区间误读成编号', () => {
  const report = auditor.audit(pair('主石实际重量5~6克。', '主石重量5.5克。'));
  assert.equal(report.listing.issues.some((issue) => issue.rule === 'unresolved-member'), false);
  assert.equal(report.listing.memberStatuses.length, 0);
  assert.equal(report.decision, 'consistent');
});
