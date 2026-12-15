interface VoiceState {
    previousNote?: { pitch: string; accidental: string };
    pendingTie?: VoiceState['previousNote'];
}

const NOTE = /([=]|\^{1,2}|_{1,2})?([A-Ga-g])([,']*)([1-9]\d*)?(\/[1-9]\d*|\/+)?/y;
const REST = /(?:[zx](?:[1-9]\d*)?(?:\/[1-9]\d*|\/+)?|[ZX](?:[1-9]\d*)?)/y;
const LENGTH = /(?:[1-9]\d*)(?:\/[1-9]\d*|\/+)?|\/[1-9]\d*|\/+/y;
const BAR = /\[\||\|\]|\|\||\|:|:\||::|\|/y;
const FIELD = /^[ \t]*([A-Za-z]):(.*)$/;

function endOfDelimitedToken(line: string, start: number, delimiter: string): number {
    for (let index = start + 1; index < line.length; index++) {
        if (line[index] === delimiter) return index + 1;
        if (line[index] === '\\') index++;
    }
    return -1;
}

interface ScoreShape {
    tokens: string[];
    noteCount: number;
}

/** Tokenize without guessing whether unknown syntax is music. Literal tokens
 *  keep their spelling; only note tokens omit the letter and accidental. */
function tokenize(abc: string): ScoreShape | null {
    const tokens: string[] = [];
    let voice: VoiceState = {};
    const voices = new Map<string, VoiceState>([['', voice]]);
    let inBody = false;
    let noteCount = 0;

    const selectVoice = (value: string) => {
        const name = /^[ \t]*([^ \t%]+)/.exec(value)?.[1];
        if (!name) return false;
        voice = voices.get(name) ?? {};
        voices.set(name, voice);
        inBody = true;
        return true;
    };
    for (const line of abc.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')) {
        if (line.includes('\r')) return null;
        const field = FIELD.exec(line);
        if (field) {
            if (field[1] === 'V' && !selectVoice(field[2])) return null;
            if (field[1] === 'K') inBody = true;
            if (field[1] === 'X') {
                if (voice.pendingTie || [...voices.values()].some(state => state.pendingTie)) return null;
                voices.clear();
                voice = {};
                voices.set('', voice);
                inBody = false;
            }
            tokens.push(`literal:${line}`, 'newline');
            continue;
        }

        let chordNotes: number | undefined;
        for (let index = 0; index < line.length;) {
            const start = index;
            const char = line[index];
            if (char === ' ' || char === '\t') {
                index++;
            } else if (char === '%' && chordNotes === undefined) {
                index = line.length;
            } else if (char === '[' && FIELD.test(line.slice(index + 1, index + 3))) {
                if (chordNotes !== undefined) return null;
                index = endOfDelimitedToken(line, index, ']');
                if (index < 0) return null;
                if (line[start + 1] === 'V' && !selectVoice(line.slice(start + 3, index - 1))) return null;
                if (line[start + 1] === 'K') inBody = true;
            } else if (!inBody) {
                // Permit preamble text, but don't classify letters in it as notes.
                index = line.length;
            } else if (char === '"' || char === '!' || char === '+') {
                if (chordNotes !== undefined) return null;
                index = endOfDelimitedToken(line, index, char);
                if (index < 0 || index === start + 2) return null;
            } else {
                NOTE.lastIndex = index;
                const note = NOTE.exec(line);
                if (note) {
                    const [, accidental = '', letter, octave, length = '', fraction = ''] = note;
                    if (octave.includes(',') && octave.includes("'")) return null;
                    const writtenPitch = letter + octave;
                    if (voice.pendingTie && (voice.pendingTie.pitch !== writtenPitch
                        || (accidental && voice.pendingTie.accidental !== accidental))) return null;
                    voice.pendingTie = undefined;
                    voice.previousNote = chordNotes === undefined ? { pitch: writtenPitch, accidental } : undefined;
                    if (chordNotes !== undefined) chordNotes++;
                    tokens.push(`note:${letter === letter.toUpperCase() ? 'upper' : 'lower'}:${octave}:${length}${fraction}`);
                    noteCount++;
                    index = NOTE.lastIndex;
                    continue;
                }
                if (char === ']' && chordNotes !== undefined) {
                    if (chordNotes === 0) return null;
                    chordNotes = undefined;
                    LENGTH.lastIndex = index + 1;
                    index = LENGTH.test(line) ? LENGTH.lastIndex : index + 1;
                } else {
                    if (chordNotes !== undefined) return null;
                    REST.lastIndex = BAR.lastIndex = index;
                    if (REST.test(line)) {
                        if (voice.pendingTie) return null;
                        voice.previousNote = undefined;
                        index = REST.lastIndex;
                    } else if (BAR.test(line)) {
                        voice.previousNote = undefined;
                        index = BAR.lastIndex;
                    } else if (char === '[' && !voice.pendingTie) {
                        voice.previousNote = undefined;
                        chordNotes = 0;
                        index++;
                    } else if (char === '-' && voice.previousNote) {
                        voice.pendingTie = voice.previousNote;
                        voice.previousNote = undefined;
                        index++;
                    } else {
                        return null;
                    }
                }
            }
            tokens.push(`literal:${line.slice(start, index)}`);
        }
        if (chordNotes !== undefined) return null;
        tokens.push('newline');
    }
    if (voice.pendingTie || [...voices.values()].some(state => state.pendingTie)) return null;
    return { tokens, noteCount };
}

/** True only when an ABC revision preserves every protected token and has notes. */
export function isPitchOnlyRevision(original: string, candidate: string): boolean {
    const before = tokenize(original);
    if (!before?.noteCount) return false;
    const after = tokenize(candidate);
    return after !== null && before.tokens.length === after.tokens.length
        && before.tokens.every((token, index) => token === after.tokens[index]);
}
