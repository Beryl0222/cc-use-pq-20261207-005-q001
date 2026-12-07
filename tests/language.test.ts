import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Source } from '../src/text/source.js';
import { split } from '../src/text/segments.js';
import { Lexicon } from '../src/text/lexicon.js';
import { extract } from '../src/claims/extract.js';
import { readMeasures } from '../src/claims/measures.js';
import type { Issue } from '../src/claims/model.js';
import { lexicon } from './support.js';

test('折叠标点、扩展字符及繁体，原坐标保留空格和代理对', () => {
  const original = '💎　主石：翡 翠，重量５．５㎜。\r\n配 石';
  const source = new Source(original);
  assert.equal(source.value, '💎主石:翡翠,重量5.5mm.\n配石');
  const material = source.value.indexOf('翡翠');
  assert.deepEqual(source.span(material,material + 2), {
    start:original.indexOf('翡'), end:original.indexOf('翠') + 1,text:'翡 翠'
  });
  const unit = source.value.indexOf('mm');
  assert.deepEqual(source.span(unit + 1,unit + 2), {
    start:original.indexOf('㎜'),end:original.indexOf('㎜') + 1,text:'㎜'
  });
  const diamond = source.span(0,1);
  assert.equal(diamond.text,'💎');
  assert.equal(diamond.end,2);
  assert.throws(() => source.span(1,1),RangeError);
  assert.throws(() => source.span(0,source.value.length + 1),RangeError);
});

test('数字与英文中的空格不能合并成另一条词和数值', () => {
  const value = new Source('主石５　２克，Ａ　Ｇ；　鏈 條　Ｓ９２５。').value;
  assert.equal(value,'主石5 2克,a g;链条s925.');
  const extraction = extract('listing','主石重量5 2克。链条材质a s925x。',lexicon());
  assert.equal(extraction.claims.filter((claim) => claim.feature === 'material').length,0);
  assert.equal(extraction.claims.filter((claim) => claim.feature === 'mass').length,0);
  assert.ok(extraction.issues.some((issue) => issue.rule === 'invalid-quantity'));
});

test('分句识别小数和引用，未闭合引用止于段落', () => {
  const input = new Source('主石5.5克，“翡翠，或玉石”；第二段“和田玉\n第三段，玻璃。');
  const { segments, unclosed } = split(input.value);
  assert.equal(unclosed.length,1);
  assert.deepEqual(segments.map((item) => [input.span(item.start,item.end).text,item.boundary]),[
    ['主石5.5克','clause'],['“翡翠，或玉石”','sentence'],
    ['第二段“和田玉','paragraph'],['第三段','clause'],['玻璃','sentence']
  ]);
  assert.equal(input.span(unclosed[0],unclosed[0] + 1).text,'“');
  const result = extract('listing',input.original,lexicon());
  assert.deepEqual(result.claims.map((claim) => claim.mode),['asserted','quoted','quoted','quoted','asserted']);
  const malformed = result.issues.find((issue) => issue.rule === 'unclosed-quote');
  assert.ok(malformed?.span?.text === '“');
});

test('词表同义合并、最长词优先、同形歧义与层级为不同语义', () => {
  const dict = lexicon();
  assert.deepEqual(dict.ancestors('jada'),['jade']);
  assert.equal(dict.entails('jada','jade'),true);
  assert.equal(dict.entails('jade','jada'),false);
  assert.equal(dict.entails('nephrite','jada'),false);
  const words = dict.scan('蛇纹石玉晶石s925甲s925x');
  assert.deepEqual(words.map((word) => [word.code,word.start,word.end]),[
    ['serpentine',0,4],['glass',4,6],['silver925',6,10]
  ]);
  assert.deepEqual(words[1].candidates,['glass','quartz']);
  assert.deepEqual(dict.scan('abc925银').map((word) => word.code),['silver']);
  const lowered = dict.scan(new Source('鏈條為Ｓ９２５').value);
  assert.deepEqual(lowered.map((word) => word.code),['chain','silver925']);
});

test('词表拒绝类别重用、悬空父类和循环关系', () => {
  const e = { kind:'material' as const, code:'one', aliases:['甲石'] };
  assert.throws(() => new Lexicon('test',[e,{ ...e, code:'two',kind:'part' }]),/跨属性/);
  assert.throws(() => new Lexicon('test',[{ ...e,parent:'two' }]),/上下位/);
  assert.throws(() => new Lexicon('test',[{ ...e,parent:'two' },
    { ...e,code:'two',aliases:['乙石'],parent:'one' }]),/循环/);
  assert.throws(() => new Lexicon('test',[e,e]),/重复/);
  assert.throws(() => new Lexicon('test',[{ ...e,aliases:['甲，乙'] }]),/别名/);
});

test('否认、不确定、引述和选择项有各自模式及可引用证据', () => {
  const text = '主石未经注胶，无法确认未染色，行话称“玉石”；配石玻璃或石英。';
  const result = extract('listing',text,lexicon());
  assert.deepEqual(result.claims.map((x) => [x.part,x.mode,x.values]),[
    ['main','denied',['resin']],['main','uncertain',['dye']],
    ['main','quoted',['jade']],['accent','alternatives',['glass','quartz']]
  ]);
  assert.equal(result.claims[0].cue?.text,'未经');
  assert.equal(result.claims[1].cue?.text,'无法确认未');
  assert.equal(result.claims[2].cue?.text,'“');
  assert.equal(result.claims[3].span.text,'玻璃或石英');
  assert.equal(result.claims[1].scope?.text,'主石');
  assert.equal(result.claims[3].clause.text,'配石玻璃或石英');
});

test('并不把分号之后的标签归给上一部件，包装背景保守转复核', () => {
  const input = '主石：翡翠，重量5克；重量9克。链条的包装重量7克，材质：未知货品。';
  const result = extract('certificate',input,lexicon());
  assert.deepEqual(result.claims.slice(0,3).map((claim) => claim.part),['main','main','item']);
  assert.equal(result.claims[2].scope,undefined);
  assert.equal(result.claims[3].part,null);
  assert.deepEqual(result.issues.map((issue) => issue.rule),['unbound-part','unsupported-reading']);
  assert.equal(result.issues[1].span?.text,'材质：未知货品');
});

test('计量值转标准整数且区间保留开闭边界', () => {
  const source = new Source('重量超过２克拉，尺寸不超过1.2厘米，重量2克~5克拉，尺寸5±0.25毫米');
  const issues: Issue[] = [];
  const measures = split(source.value).segments.flatMap((piece) => readMeasures(source,piece,issues));
  assert.deepEqual(measures[0].range,{min:400,max:null,minClosed:false,maxClosed:false});
  assert.deepEqual(measures[1].range,{min:null,max:12000,minClosed:false,maxClosed:true});
  assert.deepEqual(measures[2].range,{min:4750,max:5250,minClosed:true,maxClosed:true});
  assert.deepEqual(measures.map((value) => value.unit),['mg','um','um']);
  assert.deepEqual(issues.map((issue) => [issue.rule, issue.span?.text]),
    [['invalid-quantity','2克~5克拉']]);
  assert.equal(source.span(measures[1].start,measures[1].end).text,'不超过1.2厘米');
});

test('模糊约数、负数、混合量纲和超精度不进入确定证据', () => {
  const source = new Source('约3克，-5克，2克~4毫米，0.00002克，尺寸5至6毫米');
  const errors: Issue[] = [];
  const values = split(source.value).segments.flatMap((piece) => readMeasures(source,piece,errors));
  assert.equal(values.length,1);
  assert.deepEqual(values[0].range,{min:5000,max:6000,minClosed:true,maxClosed:true});
  assert.equal(errors.length,4);
  assert.match(errors[0].detail,/公差/);
  assert.match(errors[1].detail,/前缀/);
  assert.match(errors[2].detail,/量纲/);
  assert.match(errors[3].detail,/精度/);
});
