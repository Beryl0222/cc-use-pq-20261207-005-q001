import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Auditor } from '../src/casebook/audit.js';
import { collectPacket, inspectPacket, readPacket } from '../src/casebook/dossier.js';
import { pair, sampleDictionary } from './support.js';

const auditor = new Auditor(sampleDictionary());

test('证据包为同一原文坐标提供可重复的交叉引用', () => {
  const item = pair('主石重量至少4克，配石玻璃。','主石重量4克，至多5克。配石石英。');
  const report = auditor.audit(item);
  const packet = collectPacket(report,item);
  assert.deepEqual(inspectPacket(packet),{caseId:'stone',declarations:2,definite:2,verified:true});
  const selected = readPacket(packet,'c1',10);
  assert.equal(selected.verdict.relation,'supported');
  assert.equal(selected.listing.refs[0].matched.text,'至少4克');
  assert.deepEqual(selected.certificate.refs.map((ref) => ref.claimId),['c1','c2']);
  assert.equal(selected.certificate.excerpts[0].text,'主石重量4克');
  assert.equal(selected.certificate.excerpts[1].text,'至多5克');
  assert.deepEqual(readPacket(packet,'c1',1).certificate.excerpts,[selected.certificate.excerpts[0]]);
  assert.equal(readPacket(packet,'c2',10).certificate.refs[0].part,'accent');
  assert.equal(packet.documents.listing.version,item.listingVersion);
  assert.throws(() => readPacket(packet,'r10',5),/没有/);
  assert.throws(() => readPacket(packet,'c1',0),/超出/);
  assert.deepEqual(collectPacket(report,item),packet);
});

test('证据包检查重复编号、调包和缺少依据的确定结论', () => {
  const item = pair('主石玉石。配石玻璃。','主石翡翠。配石玻璃。');
  const report = auditor.audit(item);
  const packet = collectPacket(report,item);
  const altered = structuredClone(packet);
  altered.documents.listing.text = '配石玉石';
  assert.throws(() => inspectPacket(altered),/原文发生变化/);
  const duplicate = structuredClone(packet);
  duplicate.references.push(duplicate.references[0]);
  assert.throws(() => inspectPacket(duplicate),/重复/);
  const cross = structuredClone(packet);
  cross.verdicts[0].evidence = ['c2'];
  assert.throws(() => inspectPacket(cross),/跨部件/);
  const empty = structuredClone(packet);
  empty.verdicts[0].evidence = [];
  assert.throws(() => inspectPacket(empty),/缺少/);
  assert.throws(() => collectPacket(report,{...item,caseId:'other'}),/对应/);
});

test('无确定声明的证据包保留原片段但不生成肯定判定', () => {
  const item = pair('主石：“玉石”。配石可能为玻璃。','主石翡翠。配石石英。');
  const report = auditor.audit(item);
  const packet = collectPacket(report,item);
  assert.equal(packet.status,'review');
  assert.equal(inspectPacket(packet).definite,0);
  const decision = readPacket(packet,'c1',5);
  assert.equal(decision.verdict.relation,'unasserted');
  assert.deepEqual(decision.certificate.refs,[]);
  assert.equal(decision.listing.refs[0].cue?.text,'“');
  assert.equal(readPacket(packet,'c2',5).listing.refs[0].cue?.text,'可能为');
  assert.equal(packet.documents.certificate.text,item.certificate);
});
