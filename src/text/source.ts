export interface Span {
  start: number;
  end: number;
  text: string;
}

interface Origin {
  start: number;
  end: number;
}

const equivalent: Readonly<Record<string, string>> = {
  '，': ',', '。': '.', '；': ';', '：': ':', '、': '、',
  '～': '~', '〜': '~', '－': '-', '−': '-', '﹣': '-',
  '臺': '台', '處': '处', '鑑': '鉴', '鑒': '鉴', '證': '证',
  '顏': '颜', '綠': '绿', '蠟': '蜡', '膠': '胶', '鍍': '镀',
  '鏈': '链', '條': '条', '墜': '坠', '掛': '挂', '繩': '绳', '環': '环',
  '質': '质', '體': '体', '稱': '称', '飾': '饰', '樣': '样',
  '為': '为', '無': '无', '與': '与', '經': '经', '過': '过',
  '檢': '检', '進': '进', '級': '级', '說': '说', '並': '并',
  '僅': '仅', '未': '未', '標': '标', '澤': '泽', '壓': '压'
};

const inlineSpace = /\p{Zs}|\t/u;
const digit = /[0-9]/;
const latin = /[a-z]/;

function folded(grapheme: string): string {
  if (grapheme === '\r' || grapheme === '\r\n') {
    return '\n';
  }
  return [...grapheme.normalize('NFKC').toLowerCase()]
    .map((char) => equivalent[char] ?? char).join('');
}

export class Source {
  readonly value: string;
  private readonly origins: Origin[];

  constructor(readonly original: string) {
    const value: string[] = [];
    const origins: Origin[] = [];
    const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
    let pendingSpace: Origin | undefined;
    for (const { index, segment } of segmenter.segment(original)) {
      const end = index + segment.length;
      const normalized = folded(segment);
      if (inlineSpace.test(normalized)) {
        pendingSpace = { start: pendingSpace?.start ?? index, end };
        continue;
      }
      const previous = value.at(-1);
      if (pendingSpace && previous !== undefined &&
        ((digit.test(previous) && digit.test(normalized[0])) ||
          (latin.test(previous) && latin.test(normalized[0])))) {
        value.push(' ');
        origins.push(pendingSpace);
      }
      pendingSpace = undefined;
      for (let cursor = 0; cursor < normalized.length; cursor += 1) {
        value.push(normalized[cursor]);
        origins.push({ start: index, end });
      }
    }
    this.value = value.join('');
    this.origins = origins;
  }

  span(start: number, end: number): Span {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > this.value.length) {
      throw new RangeError('引用位置超出了标准文本范围');
    }
    const left = this.origins[start].start;
    const right = this.origins[end - 1].end;
    return { start: left, end: right, text: this.original.slice(left, right) };
  }
}

export function canonical(value: string): string {
  return new Source(value).value;
}
