import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, link } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { asLines, enforceDistinct, fileRows, writeAtomic } from '../src/io/documents.js';
import { batchItem, dictionary } from '../src/io/schema.js';
import { Auditor } from '../src/casebook/audit.js';
import { reportDigest } from '../src/casebook/review.js';
import { annotation, score } from '../src/casebook/annotations.js';
import { PassageIndex } from '../src/casebook/retrieval.js';
import { regression } from '../src/casebook/regression.js';
import { vocabularyHealth } from '../src/text/vocabulary.js';
import { auditBatch, coverageBatch, searchBatch, evaluateBatch, reviewBatch, queueBatch,
  regressionBatch } from '../src/io/workbench.js';
import { main } from '../src/cli.js';
import { pair, sampleDictionary, lexicon } from './support.js';

test('批次故障按行隔离，重复业务编号的两项均不能成为有效报告', async (t) => {
  const home = await mkdtemp(join(tmpdir(),'stone-batch-'));
  t.after(() => rm(home,{recursive:true,force:true}));
  const path = join(home,'cases.jsonl');
  const first = pair('主石翡翠','主石硬玉','duplicate');
  const second = pair('主石玻璃','主石玻璃','isolated');
  await writeFile(path,asLines([first]) + '{bad record\n' + asLines([second,first]) + '\n');
  const rows = enforceDistinct(await fileRows(path,batchItem), (row) => row.caseId);
  assert.deepEqual(rows.values.map((row) => row.line),[3]);
  assert.deepEqual(rows.errors.map((row) => row.line),[1,2,4]);
  assert.match(rows.errors[0].message,/duplicate/);
  assert.match(rows.errors[2].message,/重复/);
  const output = (await auditBatch(path,'fixtures/dictionary.json')).trim().split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(output[0].summary.accepted,1);
  assert.equal(output[0].summary.rejected,3);
  assert.deepEqual(output.slice(1).map((x) => [x.line,x.type]),
    [[1,'error'],[2,'error'],[3,'report'],[4,'error']]);
  assert.equal(output[3].report.caseId,'isolated');
  assert.equal(output[3].report.decision,'consistent');
  await assert.rejects(() => searchBatch(path,'fixtures/dictionary.json','玻璃',{limit:10}),/第 1 行/);
  await assert.rejects(() => queueBatch(path,'fixtures/dictionary.json',10),/第 1 行/);
  const invalid = join(home,'invalid.jsonl');
  await writeFile(invalid,Buffer.from([0xff,0xff]));
  await assert.rejects(() => fileRows(invalid,batchItem),/encoded data/i);
});

test('原子写出能覆盖旧报告，但不覆盖输入、硬链接或失败前的报告', async (t) => {
  const home = await mkdtemp(join(tmpdir(),'stone-write-'));
  t.after(() => rm(home,{recursive:true,force:true}));
  const output = join(home,'output.jsonl');
  const input = join(home,'case.jsonl');
  const hard = join(home,'linked.jsonl');
  const dict = 'fixtures/dictionary.json';
  await writeFile(input,asLines([pair('主石翡翠','主石硬玉')]));
  await writeAtomic(output,'previous\n',[input]);
  assert.equal(await readFile(output,'utf8'),'previous\n');
  await assert.rejects(() => writeAtomic(input,'changed',[input]),/不能覆盖/);
  await link(input,hard);
  await assert.rejects(() => writeAtomic(hard,'changed',[input]),/独立普通文件/);

  await assert.rejects(() => main(['review','--reviews',join(home,'missing'),'--input',input,
    '--dictionary',dict,'--output',output]),/ENOENT/);
  assert.equal(await readFile(output,'utf8'),'previous\n');
  await main(['audit','--input',input,'--dictionary',dict,'--output',output]);
  const next = await readFile(output,'utf8');
  assert.match(next,/"decision":"consistent"/);
  assert.match(await readFile(hard,'utf8'),/主石硬玉/);
  await assert.rejects(() => main(['audit','--input',input,'--dictionary',dict,'--query','硬玉']),/参数/);
  let help = '';
  await main(['--help'],(value) => { help += value; });
  assert.match(help,/--dictionary/);
  assert.match(help,/regression/);
});

test('标注按片段、范围、模式独立评分，并定位结论误差', () => {
  const sample = pair('主石翡翠，配石玻璃。','主石证实为玻璃。配石证实为玻璃。');
  const item = new Auditor(sampleDictionary()).audit(sample);
  const marked = annotation({
    caseId:sample.caseId,listingVersion:sample.listingVersion,certificateVersion:sample.certificateVersion,
    labels:[
      {feature:'material',mode:'asserted',start:2,end:4,part:'main',outcome:'supported'},
      {feature:'material',mode:'asserted',start:7,end:9,part:'accent',outcome:'supported'}
    ]
  });
  const result = score([item],[marked]);
  assert.deepEqual(result.claims,{expected:2,predicted:2,exact:2});
  assert.deepEqual(result.comparisons,{expected:2,predicted:2,exact:1});
  assert.deepEqual(result.byFeature.material,{expected:2,predicted:2,exact:1});
  assert.equal(result.errors[0].caseId,'stone');
  assert.equal(result.errors[0].outcomes[0].predicted.outcome,'contradicted');
  assert.equal(result.errors[0].outcomes[0].expected.outcome,'supported');
  assert.deepEqual(result.errors[0].missing,[]);
  assert.deepEqual(result.errors[0].extra,[]);
  const moved = { ...marked, labels:[{...marked.labels[0],start:1},marked.labels[1]] };
  const disagreements = score([item],[moved]).errors[0];
  assert.equal(disagreements.missing[0].start,1);
  assert.equal(disagreements.extra[0].start,2);
  assert.throws(() => score([item],[{...marked,listingVersion:'replacement'}]),/版本/);
  assert.throws(() => annotation({ ...marked,labels:[...marked.labels,...marked.labels] }),/重复/);
});

test('检索兼容同义词、精确原文片段及案例范围', () => {
  const items = [
    pair('主石為翡 翠，重量五克。', '配石玻璃。主石翡翠，重量5.6克。','b'),
    pair('主石玻璃。', '主石玻璃。配石硬玉。','a')
  ];
  const index = new PassageIndex(items,lexicon());
  const whole = index.search('硬玉',{limit:10});
  assert.ok(whole.some((row) => row.caseId === 'b' && row.side === 'listing'));
  assert.ok(whole.some((row) => row.caseId === 'a' && row.side === 'certificate'));
  const filtered = index.search('硬玉',{limit:3,caseId:'b',side:'certificate'});
  assert.equal(filtered.length,1);
  assert.equal(filtered[0].span.text,'主石翡翠，重量5.6克');
  assert.equal(items[0].certificate.slice(filtered[0].span.start,filtered[0].span.end),filtered[0].span.text);
  assert.deepEqual(filtered[0].matched,['@jada']);
  assert.equal(filtered[0].version,'lab-2');
  assert.equal(index.search('从来不存在的纹样',{limit:10}).length,0);
  assert.throws(() => index.search('翡翠',{limit:110}),/范围/);
});

test('词表更新后的核对回归同时定位释义、证书引用和原文边界', () => {
  const old = sampleDictionary();
  const next = structuredClone(old);
  next.revision = 'updated';
  next.entries.find((entry) => entry.code === 'jada')!.aliases.push('青纹玉料');
  next.entries.find((entry) => entry.code === 'glass')!.aliases =
    next.entries.find((entry) => entry.code === 'glass')!.aliases.filter((value) => value !== '晶石');
  const inputs = [
    pair('主石材质为青纹玉料。','主石翡翠。','new-word'),
    pair('配石成分为晶石。','配石玻璃。','certain')
  ];
  const before = inputs.map((value) => new Auditor(old).audit(value));
  const after = inputs.map((value) => new Auditor(next).audit(value));
  const delta = regression(before,after);
  assert.equal(delta.cases,2);
  assert.equal(delta.rollup.added,1);
  assert.equal(delta.rollup.meaning,1);
  assert.equal(delta.rollup.decision,1);
  assert.equal(delta.rollup.evidence,0);
  assert.equal(delta.transitions.review?.consistent,1);
  assert.equal(delta.transitions.review?.mismatch,1);
  assert.equal(delta.evidence[1].changes[0].current[0].claim.values[0],'quartz');
  const unrelated = [after[0], new Auditor(next).audit({ ...inputs[1],certificate:'主石石英' })];
  assert.throws(() => regression(before,unrelated),/不能混入/);
  const empty = regression(after,after);
  assert.equal(empty.evidence.length,0);
  const ambiguity = vocabularyHealth(inputs,old);
  assert.equal(ambiguity.ambiguous.find((x) => x.alias === '晶石')?.usageCount,1);
  assert.ok(ambiguity.labels.some((x) => x.label === '材质' && x.unresolved === 1));
  assert.equal(ambiguity.ambiguous[0].examples[0].span.text,'晶石');
  assert.equal(ambiguity.ambiguous[0].examples[0].side,'listing');
});

test('工作台绑定同一份合成材料，业务报告与标注和人工决定互相独立', async (t) => {
  const home = await mkdtemp(join(tmpdir(),'stone-workbench-'));
  t.after(() => rm(home,{recursive:true,force:true}));
  const input = join(home,'inputs.jsonl');
  const gold = join(home,'gold.jsonl');
  const reviews = join(home,'reviews.jsonl');
  const dictionaryPath = 'fixtures/dictionary.json';
  const row = pair('主石材质为翡翠。','主石材质为玉石。');
  await writeFile(input,asLines([row]));
  await writeFile(gold,asLines([{
    caseId:row.caseId,listingVersion:row.listingVersion,certificateVersion:row.certificateVersion,
    labels:[{feature:'material',mode:'asserted',start:5,end:7,part:'main',outcome:'inconclusive'}]
  }]));
  const annotated = JSON.parse(await evaluateBatch(input,dictionaryPath,gold));
  assert.equal(annotated.claims.exact,1);
  assert.equal(annotated.comparisons.exact,1);
  const output = (await auditBatch(input,dictionaryPath)).split('\n');
  const report = JSON.parse(output[1]).report;
  const fingerprint = reportDigest(report);
  await writeFile(reviews,asLines([{
    caseId:row.caseId,reportDigest:fingerprint,reviewer:'audit-8',
    changes:[{claimId:'c1',outcome:'inconclusive',reason:'术语需要进一步细化',evidence:['c1']}]
  }]));
  const reviewed = JSON.parse(await reviewBatch(input,dictionaryPath,reviews));
  assert.equal(reviewed.status,'review');
  assert.equal(reviewed.decisions[0].reason,'术语需要进一步细化');
  assert.equal((await auditBatch(input,dictionaryPath)).split('\n')[1],output[1]);
  const coverage = JSON.parse(await coverageBatch(input,dictionaryPath));
  assert.equal(coverage.labels[0].recognized,2);
  const regression = JSON.parse(await regressionBatch(input,dictionaryPath,dictionaryPath));
  assert.equal(regression.evidence.length,0);
  await writeFile(input,asLines([{...row,certificateVersion:'lab-7'}]));
  await assert.rejects(() => reviewBatch(input,dictionaryPath,reviews),/版本/);
  await assert.rejects(() => evaluateBatch(input,dictionaryPath,gold),/版本/);
});

test('输入合同拒绝字段漂移和错误字节，并保存有效的非 BMP 字符', () => {
  const item = pair('💎主石翡翠','主石翡翠');
  assert.deepEqual(batchItem(item),item);
  assert.throws(() => batchItem({...item,secondCertificate:'test'}),/字段/);
  assert.throws(() => batchItem({...item,listing:'\uD800'}),/不支持/);
  assert.throws(() => batchItem({...item,certificate:'甲\u0000乙'}),/不支持/);
  assert.throws(() => batchItem({...item,caseId:'../escape'}),/编号/);
  assert.throws(() => dictionary({revision:'a',entries:[{kind:'material',code:'jade',aliases:['玉']}] }),
    /整件/);
  assert.throws(() => dictionary({revision:'a',entries:[{kind:'miss',code:'item',aliases:['玉']}] }),
    /术语类别/);
});
