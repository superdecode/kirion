import { describe, it, expect } from 'vitest';
import { capLetters, MAX_LETTERS, MAX_LETTER_BYTES, DEAD_LETTER_KEY, estimateBytes } from './deadLetters.js';
import { clearSnapshots } from './clearSnapshots.js';

const letter = (id, extra = {}) => ({ id, type: 't', payload: {}, reason: 'r', at: id, ...extra });

describe('capLetters', () => {
  it('keeps everything under both caps', () => {
    const out = capLetters([letter(1), letter(2)]);
    expect(out.letters).toHaveLength(2);
    expect(out.dropped).toBe(0);
  });

  it('drops the oldest beyond the count cap and counts them', () => {
    const list = Array.from({ length: MAX_LETTERS + 5 }, (_, i) => letter(i));
    const out = capLetters(list);
    expect(out.letters).toHaveLength(MAX_LETTERS);
    expect(out.letters[0].id).toBe(5);
    expect(out.dropped).toBe(5);
  });

  it('drops the oldest beyond the size cap', () => {
    const big = 'x'.repeat(1024 * 1024);
    const list = [1, 2, 3, 4, 5, 6, 7].map((i) => letter(i, { payload: { big } }));
    const out = capLetters(list);
    expect(estimateBytes(out.letters)).toBeLessThanOrEqual(MAX_LETTER_BYTES);
    expect(out.letters.at(-1).id).toBe(7);
    expect(out.dropped).toBe(list.length - out.letters.length);
    expect(out.dropped).toBeGreaterThan(0);
  });

  it('never mutates the input', () => {
    const list = Object.freeze([letter(1)]);
    expect(() => capLetters(list)).not.toThrow();
  });
});

describe('key', () => {
  it('lives outside the snap: prefix so clearSnapshots keeps it', () => {
    expect(DEAD_LETTER_KEY).toBe('deadletters');
    expect(DEAD_LETTER_KEY.startsWith('snap:')).toBe(false);
    expect(typeof clearSnapshots).toBe('function');
  });
});
