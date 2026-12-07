export interface Segment {
  start: number;
  end: number;
  boundary: 'paragraph' | 'sentence' | 'clause' | 'end';
}

const quoteEnd = new Map([
  ['"', '"'], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'],
  ['(', ')'], ['[', ']'], ['【', '】']
]);

function mark(text: string, offset: number): Segment['boundary'] | undefined {
  const char = text[offset];
  if (char === '\n') {
    return 'paragraph';
  }
  if (';!?'.includes(char)) {
    return 'sentence';
  }
  if (char === '.' && !(/[0-9]/.test(text[offset - 1] ?? '') && /[0-9]/.test(text[offset + 1] ?? ''))) {
    return 'sentence';
  }
  if (char === ',') {
    return 'clause';
  }
  return undefined;
}

export interface SplitText {
  segments: Segment[];
  unclosed: number[];
}

export function split(text: string): SplitText {
  const segments: Segment[] = [];
  const quotes: Array<{ end: string; start: number }> = [];
  const unclosed: number[] = [];
  let start = 0;
  const flush = (end: number, boundary: Segment['boundary']) => {
    if (start < end) {
      segments.push({ start, end, boundary });
    } else if (segments.length > 0 && boundary !== 'clause') {
      const previous = segments.at(-1)!;
      if (previous.boundary !== 'paragraph') {
        previous.boundary = boundary;
      }
    }
    start = end + 1;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quotes.at(-1)?.end === char) {
      quotes.pop();
      continue;
    }
    const closing = quoteEnd.get(char);
    if (closing) {
      quotes.push({ end: closing, start: i });
      continue;
    }
    if (char === '\n' && quotes.length) {
      unclosed.push(...quotes.splice(0).map((quote) => quote.start));
    }
    if (quotes.length) {
      continue;
    }
    const boundary = mark(text, i);
    if (boundary) {
      flush(i, boundary);
    }
  }
  unclosed.push(...quotes.map((quote) => quote.start));
  if (start < text.length) {
    flush(text.length, 'end');
  }
  return { segments, unclosed };
}
