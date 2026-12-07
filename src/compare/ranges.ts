import type { Range } from '../claims/model.js';

function low(range: Range): number {
  return range.min ?? -Infinity;
}

function high(range: Range): number {
  return range.max ?? Infinity;
}

export function disjoint(left: Range, right: Range): boolean {
  if (high(left) < low(right) || high(right) < low(left)) {
    return true;
  }
  if (high(left) === low(right)) {
    return !left.maxClosed || !right.minClosed;
  }
  if (high(right) === low(left)) {
    return !right.maxClosed || !left.minClosed;
  }
  return false;
}

export function contained(inner: Range, outer: Range): boolean {
  const left = low(inner) > low(outer) || (low(inner) === low(outer) &&
    (inner.min === null || !inner.minClosed || outer.minClosed));
  const right = high(inner) < high(outer) || (high(inner) === high(outer) &&
    (inner.max === null || !inner.maxClosed || outer.maxClosed));
  return left && right;
}

export function joinRanges(left: Range, right: Range): Range | undefined {
  if (disjoint(left, right)) {
    return undefined;
  }
  const min = Math.max(low(left), low(right));
  const max = Math.min(high(left), high(right));
  return {
    min: Number.isFinite(min) ? min : null,
    max: Number.isFinite(max) ? max : null,
    minClosed: Number.isFinite(min) && (min !== low(left) || left.minClosed) &&
      (min !== low(right) || right.minClosed),
    maxClosed: Number.isFinite(max) && (max !== high(left) || left.maxClosed) &&
      (max !== high(right) || right.maxClosed)
  };
}
