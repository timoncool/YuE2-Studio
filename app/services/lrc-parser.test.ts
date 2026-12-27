import { describe, expect, it } from 'vitest';
import { lrcToSrt, parseLrc } from './lrc-parser';

it('keeps Mandarin syllable timing without inserting spaces in the player or SRT', () => {
  const input = '[00:01.00]<00:01.00>月<00:01.50>光<00:02.00>落<00:02.20>下。';
  const [line] = parseLrc(input);
  expect(line.text).toBe('月光落下。');
  expect(line.words?.map(w => w.time)).toEqual([1, 1.5, 2, 2.2]);
  expect(line.words?.[1].joined).toBe(true);
  expect(lrcToSrt(input)).toContain(line.text);
});

describe('lrcToSrt', () => {
  it('ends each line when its singing ends, leaving gaps for instrumental stretches, without section tags (#189)', () => {
    const lrc = '[00:01.50][Verse 1]\n[00:02.00]<00:02.00>First <00:02.40>line\n[00:05.25]Second line\n[01:02.10]Last line';
    expect(lrcToSrt(lrc)).toBe(
      // First line ends after its last word (2.40 + 0.40), not at the next line (5.25)
      '1\n00:00:02,000 --> 00:00:02,800\nFirst line\n\n'
      // Second line (plain) stays a few seconds, then a ~53 s instrumental gap before the last line
      + '2\n00:00:05,250 --> 00:00:09,250\nSecond line\n\n'
      + '3\n00:01:02,100 --> 00:01:05,100\nLast line\n',
    );
  });

  it('gives nothing for timings without a sung line', () => {
    expect(lrcToSrt('[00:01.00][Chorus]')).toBe('');
  });
});

describe('parseLrc timestamp formats', () => {
  it('reads millisecond timestamps', () => {
    expect(parseLrc('[00:12.410]Hello')).toEqual([{ time: 12.41, text: 'Hello', isSection: false, words: undefined }]);
  });

  it('reads tenths, fractionless and comma-separated timestamps', () => {
    expect(parseLrc('[00:12.4]Tenths').map(l => [l.time, l.text])).toEqual([[12.4, 'Tenths']]);
    expect(parseLrc('[00:12]Plain').map(l => [l.time, l.text])).toEqual([[12, 'Plain']]);
    expect(parseLrc('[00:12,410]Comma').map(l => [l.time, l.text])).toEqual([[12.41, 'Comma']]);
  });

  it('keeps the fraction scale: .005 is five milliseconds', () => {
    expect(parseLrc('[00:01.005]Fine')[0].time).toBeCloseTo(1.005, 6);
  });

  it('reads one-digit and three-digit minutes', () => {
    expect(parseLrc('[1:05.50]Short').map(l => [l.time, l.text])).toEqual([[65.5, 'Short']]);
    expect(parseLrc('[100:00.00]Long').map(l => [l.time, l.text])).toEqual([[6000, 'Long']]);
  });

  it('emits one entry per leading timestamp on a repeated line, sorted by time', () => {
    const lines = parseLrc('[00:12.41][01:12.41]La la la\n[00:40.00]Middle\n[01:30.00][00:05.00]Again');
    expect(lines.map(l => [l.time, l.text])).toEqual([
      [5, 'Again'],
      [12.41, 'La la la'],
      [40, 'Middle'],
      [72.41, 'La la la'],
      [90, 'Again'],
    ]);
  });

  it('reads enhanced LRC with millisecond word timestamps', () => {
    const [line] = parseLrc('[00:12.410]<00:12.410>Hel<00:12.900>lo');
    expect(line.time).toBeCloseTo(12.41, 6);
    expect(line.text).toBe('Hello');
    expect(line.words?.map(w => w.text)).toEqual(['Hel', 'lo']);
    expect(line.words?.[0].time).toBeCloseTo(12.41, 6);
    expect(line.words?.[1].time).toBeCloseTo(12.9, 6);
  });

  it('keeps centisecond lines, section tags and metadata tags as before', () => {
    const lines = parseLrc('[ti:Song]\n[ar:Singer]\n[00:01.50][Verse 1]\n[00:02.00]<00:02.00>First <00:02.40>line\n[00:05.25]Second line');
    expect(lines.map(l => [l.time, l.text, l.isSection])).toEqual([
      [1.5, '[Verse 1]', true],
      [2, 'First line', false],
      [5.25, 'Second line', false],
    ]);
    expect(lines[1].words?.map(w => w.time)).toEqual([2, 2.4]);
  });
});

describe('lrcToSrt with other timestamp formats', () => {
  it('exports millisecond and repeated-timestamp lines', () => {
    expect(lrcToSrt('[00:12.410]Hello\n[00:20.500][00:30.000]La la la')).toBe(
      '1\n00:00:12,410 --> 00:00:16,410\nHello\n\n'
      + '2\n00:00:20,500 --> 00:00:24,500\nLa la la\n\n'
      + '3\n00:00:30,000 --> 00:00:33,000\nLa la la\n',
    );
  });
});
