import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Auditor, verifyEvidence, fingerprintDictionary } from '../src/casebook/audit.js';
import { contained, disjoint, joinRanges } from '../src/compare/ranges.js';
import { applyReview, readReview, reportDigest } from '../src/casebook/review.js';
import { reviewQueue } from '../src/casebook/summary.js';
import { pair, sampleDictionary } from './support.js';

const auditor = new Auditor(sampleDictionary());

test('上下位关系有方向，设计上跨部件的支持不成立', () => {
  const input = pair('主石材质为玉石。配石材质为和田玉。整件材质翡翠。',
    '主石材质为和田玉。配石材质为玉石。');
  const report = auditor.audit(input);
  verifyEvidence(report,input);
  assert.deepEqual(report.comparisons.map((claim) => [claim.part,claim.result,claim.evidence]),[
    ['main','supported',['c1']],['accent','inconclusive',['c2']],['item','inconclusive',[]]
  ]);
  assert.equal(report.decision,'review');
  assert.equal(report.totals.supported,1);
  assert.equal(report.totals.inconclusive,2);
  assert.equal(input.listing.slice(report.listing.claims[1].span.start,report.listing.claims[1].span.end),'和田玉');
});

test('必要的否定证据和弱测量证据不能互相补足', () => {
  const input = pair('主石未染色，未经注胶，重量大于3克。配石为玻璃。',
    '主石已染色，暂无法确认注胶，重量3克。配石为石英。');
  const report = auditor.audit(input);
  assert.equal(report.decision,'mismatch');
  assert.deepEqual(report.totals,{supported:0,contradicted:3,inconclusive:1,unasserted:0});
  assert.deepEqual(report.comparisons.map((x) => x.result),[
    'contradicted','inconclusive','contradicted','contradicted'
  ]);
  assert.match(report.comparisons[0].reason,/检出/);
  assert.equal(report.certificate.claims[1].mode,'uncertain');
  assert.equal(report.comparisons[3].evidence[0],'c4');
  assert.equal(report.certificate.claims[3].part,'accent');
});

test('测量的断点和交集用于裁定，冲突证书不能挑一边作结论', () => {
  const inner = { min:3000,max:4000,minClosed:true,maxClosed:true };
  const upper = { min:null,max:4000,minClosed:false,maxClosed:false };
  const lower = { min:4000,max:null,minClosed:true,maxClosed:false };
  assert.equal(contained(inner,upper),false);
  assert.equal(disjoint(inner,upper),false);
  assert.equal(disjoint(upper,lower),true);
  assert.deepEqual(joinRanges(inner,upper),{ min:3000,max:4000,minClosed:true,maxClosed:false });

  const intersection = auditor.audit(pair('主石重量4至5克。','主石重量至少4克，至多5克。'));
  assert.equal(intersection.comparisons[0].result,'supported');
  assert.deepEqual(intersection.comparisons[0].evidence,['c1','c2']);
  const conflict = auditor.audit(pair('主石重量4至5克。','主石重量至少6克，至多5克。'));
  assert.equal(conflict.comparisons[0].result,'inconclusive');
  assert.match(conflict.comparisons[0].reason,/冲突/);
  assert.equal(conflict.decision,'review');
});

test('鉴定材料自身矛盾、候选释义和出现过的文本分别处理', () => {
  const report = auditor.audit(pair('主石玉石。配石玻璃或石英。链条标注银。',
    '主石翡翠，材质和田玉。配石晶石。链条“银”。'));
  assert.deepEqual(report.comparisons.map((line) => line.result),
    ['inconclusive','supported','inconclusive']);
  assert.match(report.comparisons[0].reason,/内部/);
  assert.deepEqual(report.comparisons[0].evidence,['c1','c2']);
  assert.equal(report.certificate.claims[2].mode,'alternatives');
  assert.equal(report.certificate.claims[3].mode,'quoted');
  assert.equal(report.decision,'review');
  assert.equal(report.certificate.issues[0].rule,'ambiguous-term');
});

test('复核结合报告指纹，保持原判定并限制可用证据', () => {
  const input = pair('主石材质为翡翠，配石材质为玻璃。','主石材质玉石。配石材质玻璃。');
  const report = auditor.audit(input);
  const fingerprint = reportDigest(report);
  const base = {
    caseId:'stone',reportDigest:fingerprint,reviewer:'reader-7',
    changes:[{claimId:'c1',outcome:'inconclusive',reason:'需要明确到具体矿物种类',evidence:['c1']}]
  };
  const decisions = applyReview(report,readReview(base));
  assert.equal(decisions.status,'review');
  assert.equal(decisions.decisions[0].reason,'需要明确到具体矿物种类');
  assert.equal(decisions.decisions[1].result,'supported');
  assert.equal(reportDigest(report),fingerprint);
  assert.notEqual(report.comparisons[0].reason,decisions.decisions[0].reason);
  const wrong = readReview({ ...base,changes:[{ ...base.changes[0],evidence:['c2'] }] });
  assert.throws(() => applyReview(report,wrong),/同一部件/);
  const mismatch = auditor.audit({ ...input,certificateVersion:'lab-3' });
  assert.throws(() => applyReview(mismatch,readReview(base)),/版本/);
  assert.throws(() => readReview({ ...base,changes:[...base.changes,...base.changes] }),/一个/);
  assert.throws(() => applyReview(report,readReview({ ...base,
    changes:[{ ...base.changes[0],outcome:'supported',evidence:[] }] })),/证书证据/);
});

test('证据校验发现偷换原文、部件和跨件结果', () => {
  const input = pair('主石翡翠。配石玻璃。','主石硬玉。配石玻璃。');
  const report = auditor.audit(input);
  verifyEvidence(report,input);
  assert.throws(() => verifyEvidence(report,{ ...input,listing:'主石玉石。配石玻璃。' }),/版本/);
  const manipulated = structuredClone(report);
  manipulated.comparisons[0].evidence = ['c2'];
  assert.throws(() => verifyEvidence(manipulated,input),/跨部件/);
  const invalid = structuredClone(report);
  invalid.listing.claims[0].span.end += 1;
  assert.throws(() => verifyEvidence(invalid,input),/原文位置/);
  const missing = structuredClone(report);
  missing.comparisons.pop();
  assert.throws(() => verifyEvidence(missing,input),/每条/);
});

test('词表指纹与原文变化各自独立，待办优先真实冲突', () => {
  const first = sampleDictionary();
  const reversed = { ...first,entries:[...first.entries].reverse() };
  assert.equal(fingerprintDictionary(first),fingerprintDictionary(reversed));
  assert.notEqual(fingerprintDictionary(first),fingerprintDictionary({ ...first,revision:'next' }));
  const a = auditor.audit(pair('配石可能为玻璃。','配石石英。','possible'));
  const b = auditor.audit(pair('主石翡翠。配石重量约2克。','主石玻璃。','mismatch'));
  const c = auditor.audit(pair('主石为玉石。','导语','unseen'));
  const queue = reviewQueue([a,c,b],2);
  assert.equal(queue.inspected,3);
  assert.equal(queue.pending,5);
  assert.equal(queue.categories['material-conflict'],1);
  assert.equal(queue.items[0].caseId,'mismatch');
  assert.equal(queue.items[0].span?.text,'翡翠');
  assert.equal(queue.items[1].caseId,'unseen');
  assert.equal(queue.items[1].reason,'unclear-certificate');
  assert.equal(queue.shown,2);
  assert.throws(() => reviewQueue([a],0),/一千/);
});
