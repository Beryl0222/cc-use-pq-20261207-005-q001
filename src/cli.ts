import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { auditBatch, coverageBatch, evaluateBatch, explainBatch, queueBatch, regressionBatch, reviewBatch, searchBatch } from './io/workbench.js';
import { writeAtomic } from './io/documents.js';

interface Arguments {
  command: string;
  dictionary: string;
  input: string;
  output?: string;
  labels?: string;
  reviews?: string;
  previous?: string;
  query?: string;
  claim?: string;
  side?: 'listing' | 'certificate';
  caseId?: string;
  limit: number;
}

function parse(argv: string[]): Arguments | undefined {
  if (argv.length === 0 || argv.length === 1 && argv[0] === '--help') {
    return undefined;
  }
  const args = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dictionary: { type: 'string' }, input: { type: 'string' }, output: { type: 'string' },
      labels: { type: 'string' }, previous: { type: 'string' }, reviews: { type: 'string' }, query: { type: 'string' },
      case: { type: 'string' }, claim: { type: 'string' }, side: { type: 'string' }, limit: { type: 'string' }
    }
  });
  if (args.positionals.length !== 1) {
    throw new Error('请提供且只提供一个办理命令');
  }
  const command = args.positionals[0];
  const options = args.values;
  if (!options.dictionary || !options.input) {
    throw new Error('需要同时提供词表文件和待核对件文件');
  }
  const extra = new Set(Object.keys(options).filter((k) => !['dictionary','input','output'].includes(k)));
  const allowed: Record<string,{ accept: string[]; require: string[] }> = {
    audit: { accept: [], require: [] },
    explain: { accept: ['case','claim'], require: ['case'] },
    coverage: { accept: [], require: [] },
    queue: { accept: ['limit'], require: [] },
    regression: { accept: ['previous'], require: ['previous'] },
    evaluate: { accept: ['labels'], require: ['labels'] },
    review: { accept: ['reviews'], require: ['reviews'] },
    search: { accept: ['query','case','side','limit'], require: ['query'] }
  };
  const policy = Object.hasOwn(allowed, command) ? allowed[command] : undefined;
  if (!policy || [...extra].some((key) => !policy.accept.includes(key)) ||
    policy.require.some((key) => !extra.has(key))) {
    throw new Error('命令或参数组合无效');
  }
  const side = options.side;
  if (side !== undefined && side !== 'listing' && side !== 'certificate') {
    throw new Error('检索可限制为 listing 或 certificate');
  }
  if (options.limit !== undefined && !/^\d{1,3}$/.test(options.limit)) {
    throw new Error('检索条数必须为整数');
  }
  return {
    command, dictionary: options.dictionary, input: options.input, output: options.output,
    labels: options.labels, reviews: options.reviews, previous: options.previous, side, query: options.query,
    caseId: options.case, claim: options.claim, limit: Number(options.limit ?? '10')
  };
}

function help(): string {
  return [
    '用法：node dist/src/cli.js <操作> --dictionary <词表> --input <待核对件>',
    'audit       读取文字声明、比对证书并输出逐行结论',
    'explain     用 --case 导出复核证据包，可用 --claim 定位单条声明',
    'coverage    查词表重义、选词覆盖和标注缺口',
    'queue       按业务冲突类型输出人工待复核的原文',
    'regression  使用 --previous 比较同一材料的词表版本',
    'search      使用 --query 查询原文片段，可限定 --case 和 --side',
    'evaluate    使用 --labels 对照绑定文档版本的人工标注',
    'review      使用 --reviews 按机器报告版本复核声明',
    '提供 --output 时原子写出，否则输出到标准输出'
  ].join('\n') + '\n';
}

async function execute(args: Arguments): Promise<string> {
  switch (args.command) {
    case 'audit':
      return auditBatch(args.input,args.dictionary);
    case 'explain':
      return explainBatch(args.input,args.dictionary,args.caseId!,args.claim);
    case 'coverage':
      return coverageBatch(args.input,args.dictionary);
    case 'queue':
      return queueBatch(args.input,args.dictionary,args.limit);
    case 'regression':
      return regressionBatch(args.input,args.dictionary,args.previous!);
    case 'search':
      return searchBatch(args.input,args.dictionary,args.query!,
        { caseId: args.caseId, side: args.side, limit: args.limit });
    case 'review':
      return reviewBatch(args.input,args.dictionary,args.reviews!);
    case 'evaluate':
      return evaluateBatch(args.input,args.dictionary,args.labels!);
    default:
      throw new Error('未知操作');
  }
}

export async function main(argv: string[], print: (value: string) => void = (value: string) => process.stdout.write(value)): Promise<void> {
  const args = parse(argv);
  if (!args) {
    print(help());
    return;
  }
  const result = await execute(args);
  if (args.output) {
    await writeAtomic(args.output,result,[args.input,args.dictionary,
      ...[args.labels,args.reviews,args.previous].filter((value): value is string => value !== undefined)]);
  } else {
    print(result);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write((error instanceof Error ? error.message : '核对失败') + '\n');
    process.exitCode = 1;
  });
}
