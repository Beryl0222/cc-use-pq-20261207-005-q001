import { open, lstat, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';

async function readBounded(path: string, max: number): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > max) {
      throw new Error('输入文件过大或并非普通文件：' + path);
    }
    const buffer = Buffer.alloc(Math.min(info.size + 1, max + 1));
    let offset = 0;
    while (offset < buffer.length) {
      const next = await handle.read(buffer, offset, buffer.length - offset);
      if (!next.bytesRead) {
        break;
      }
      offset += next.bytesRead;
    }
    if (offset !== info.size) {
      throw new Error('输入读取期间发生变化：' + path);
    }
    const latest = await handle.stat();
    if (latest.mtimeMs !== info.mtimeMs || latest.size !== info.size) {
      throw new Error('输入读取期间发生变化：' + path);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
  } finally {
    await handle.close();
  }
}

export async function fileJson(path: string): Promise<unknown> {
  const input = await readBounded(path, 6 * 1024 * 1024);
  try {
    return JSON.parse(input) as unknown;
  } catch {
    throw new Error('无法解析 JSON 文件：' + path);
  }
}

export interface Numbered<T> {
  line: number;
  value: T;
}

export interface FileRows<T> {
  values: Numbered<T>[];
  errors: Array<{ line: number; message: string }>;
}

export async function fileRows<T>(path: string, decode: (value: unknown) => T): Promise<FileRows<T>> {
  const text = await readBounded(path, 20 * 1024 * 1024);
  const errors: FileRows<T>['errors'] = [];
  const values: Numbered<T>[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) {
      continue;
    }
    if (errors.length + values.length >= 1000) {
      throw new Error('每份核对文件最多接受一千个非空行');
    }
    try {
      values.push({ line: index + 1, value: decode(JSON.parse(line)) });
    } catch (error) {
      errors.push({ line: index + 1, message: error instanceof Error ? error.message : '输入无法读取' });
    }
  }
  if (values.length === 0 && errors.length === 0) {
    throw new Error('输入没有任何业务记录');
  }
  return { values, errors };
}

export function enforceDistinct<T>(input: FileRows<T>, key: (value: T) => string): FileRows<T> {
  const counts = new Map<string, number>();
  for (const row of input.values) {
    const id = key(row.value);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const values: FileRows<T>['values'] = [];
  const errors = [...input.errors];
  for (const row of input.values) {
    const id = key(row.value);
    if (counts.get(id) === 1) {
      values.push(row);
    } else {
      errors.push({ line: row.line, message: '核对件编号重复：' + id });
    }
  }
  return { values, errors: errors.sort((a, b) => a.line - b.line) };
}

export function asLines(rows: unknown[]): string {
  return rows.map((row) => JSON.stringify(row) + '\n').join('');
}

export async function writeAtomic(path: string, content: string, inputs: string[]): Promise<void> {
  const destination = resolve(path);
  if (inputs.some((input) => resolve(input) === destination)) {
    throw new Error('输出不能覆盖提供的原始输入');
  }
  const existing = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }
    return undefined;
  });
  if (existing && (!existing.isFile() || existing.nlink > 1)) {
    throw new Error('输出路径不是独立普通文件');
  }
  const temporary = join(dirname(destination), '.' + basename(destination) + '.' + randomUUID() + '.tmp');
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(content, { encoding: 'utf8' });
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, destination);
  } catch (error) {
    await unlink(temporary).catch((failure: NodeJS.ErrnoException) => {
      if (failure.code !== 'ENOENT') {
        throw failure;
      }
    });
    throw error;
  }
}
