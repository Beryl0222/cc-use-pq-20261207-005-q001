import assert from 'node:assert/strict';
import { auditBatch, searchBatch } from './io/workbench.js';

const dictionary = 'fixtures/dictionary.json';
const input = 'fixtures/cases.jsonl';
const result = await auditBatch(input,dictionary);
const [header,...rows] = result.trim().split('\n').map((line) => JSON.parse(line));
assert.equal(header.summary.accepted,6);
assert.equal(header.summary.rejected,0);
const green = rows.find((row) => row.report.caseId === 'green-main').report;
assert.equal(green.decision,'consistent');
assert.equal(green.totals.supported,4);
const carat = rows.find((row) => row.report.caseId === 'exact-carat').report;
assert.equal(carat.decision,'mismatch');
assert.equal(carat.totals.contradicted,2);
const uncertain = rows.find((row) => row.report.caseId === 'uncertain-look').report;
assert.equal(uncertain.decision,'review');
assert.equal(uncertain.listing.claims[0].mode,'quoted');
const index = JSON.parse(await searchBatch(input,dictionary,'硬玉',
  { caseId:'green-main', side:'certificate', limit:5 }));
assert.equal(index.hits[0].caseId,'green-main');
assert.ok(index.hits[0].matched.includes('@jada'));
assert.match(index.hits[0].span.text,/翡翠/);
const group = rows.find((row: { report: { caseId: string } }) =>
  row.report.caseId === 'accent-group').report;
const split = group.comparisons.find((row: { claimId: string }) => row.claimId === 'c1');
assert.deepEqual(split.members.map((row: { member: string; result: string }) => [row.member,row.result]),
  [['2','supported'],['4','inconclusive']]);
const exception = group.comparisons.find((row: { claimId: string }) => row.claimId === 'c2');
assert.deepEqual(exception.members.map((row: { member: string; result: string }) => [row.member,row.result]),
  [['3','supported']]);
assert.equal(exception.scope.kind,'exception');
const sample = rows.find((row: { report: { caseId: string } }) =>
  row.report.caseId === 'accent-sampled').report;
assert.equal(sample.comparisons[0].members
  .find((row: { member: string }) => row.member === '4').evidence.length,0);
assert.equal(group.decision,'review');
process.stdout.write(JSON.stringify(header.summary,null,2) + '\n');
