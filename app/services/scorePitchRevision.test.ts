import { describe, expect, it } from 'vitest';
import { isPitchOnlyRevision } from './scorePitchRevision';

const original = [
    'X:1', 'T:After the rain', 'M:4/4', 'L:1/16', 'V: Vocal', 'V: Ins', 'K:C',
    '% verse',
    'V: Vocal',
    '"Am7/C#"^C,4 d\'4 z8 | !accent!E16 % Keep this',
    'w: Sing in the rain',
    '[V: Ins] [CEG]4 +tenuto+_D4 =E8 | Z2',
].join('\n');
const revised = original
    .replace("^C,4 d'4", "__B,4 e'4")
    .replace('E16', '^^F16')
    .replace('[CEG]4 +tenuto+_D4 =E8', '[DFA]4 +tenuto+F4 _G8');

describe('isPitchOnlyRevision', () => {
    it('accepts letter and accidental changes across voices while protecting chord labels and layouts', () => {
        expect(isPitchOnlyRevision(original, revised)).toBe(true);
        expect(isPitchOnlyRevision(original, original)).toBe(true);
    });

    it('normalizes CRLF and one terminal newline, but not extra blank lines', () => {
        expect(isPitchOnlyRevision(original, revised.replaceAll('\n', '\r\n') + '\r\n')).toBe(true);
        expect(isPitchOnlyRevision(original, revised + '\n\n')).toBe(false);
    });

    it('supports compact notes and coherent ties in a default voice', () => {
        expect(isPitchOnlyRevision('K:C\n^F8-F2Aa/2|', 'K:C\n_D8-D2Cc/2|')).toBe(true);
        expect(isPitchOnlyRevision('K:C\n^F8-F2|', 'K:C\n_D8-=D2|')).toBe(false);
    });

    it.each([
        ['deleted note', "d'4 ", ''],
        ['added note', ' z8', ' dz8'],
        ['changed note case', "d'4", "D'4"],
        ['changed octave marker', "^C,4", '^C4'],
        ['changed duration', 'E16', 'E12'],
        ['changed rest', 'z8', 'x8'],
        ['changed whole-bar rest', 'Z2', 'Z1'],
        ['changed words', 'Sing in the rain', 'Dance in the rain'],
        ['changed comment', '% Keep this', '% Keep that'],
        ['changed header', 'M:4/4', 'M:3/4'],
        ['changed chord symbol', '"Am7/C#"', '"Dm7/C#"'],
        ['added a newline', 'z8 |', 'z8\n |'],
        ['switched inline voice', '[V: Ins]', '[V: Vocal]'],
        ['switched voice field', '\nV: Vocal\n"Am7', '\nV: Ins\n"Am7'],
        ['added bar delimiter', 'z8 |', 'z8 ||'],
        ['changed whitespace', 'z8 |', 'z8  |'],
        ['changed inline field', '[V: Ins]', '[K: G]'],
        ['changed decoration', '!accent!', '!tenuto!'],
        ['changed alternate decoration', '+tenuto+', '+accent+'],
    ])('rejects %s', (_label, from, to) => {
        const candidate = original.replace(from, to);
        expect(candidate).not.toBe(original);
        expect(isPitchOnlyRevision(original, candidate)).toBe(false);
    });

    it.each([
        'K:C\nC "Am',
        'K:C\nD !accent',
        'K:C\nD +accent',
        'K:C\n[V: Ins',
        'K:C\n[V:] C',
        'K:C\n[CEG',
        'K:C\nC[]',
        'K:C\nC]',
        'K:C\nC ^',
        'K:C\nC,,\'',
        'K:C\nC-',
        'K:C\nC-\n[V: Ins] E',
        'K:C\nC z D unexpected',
    ])('rejects malformed or unsupported syntax even on both sides: %j', abc => {
        expect(isPitchOnlyRevision(abc, abc)).toBe(false);
    });

    it('requires notes and a non-empty candidate', () => {
        expect(isPitchOnlyRevision('K:C\n"Am7"z16 | Z2 % F', 'K:C\n"Am7"z16 | Z2 % F')).toBe(false);
        expect(isPitchOnlyRevision(original, '')).toBe(false);
    });
});
