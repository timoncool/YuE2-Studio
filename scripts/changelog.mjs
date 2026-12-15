// Builds the changelog the news page shows, from the history itself.
//
// The page used to fetch /api/changelog from the Node backend this fork does
// not have, and nothing hand-written stays in step with the code. This reads
// git and writes app/data/changelog.json before the frontend is built.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';

const FIELD = '';
const RECORD = '';

// The import of the MiniMax Music3 Studio base. The changelog starts after it:
// a reader wants what happened to this studio, not the history it grew from.
const BASE_COMMIT = '4c1529e';
const pinned = process.argv[2] === '--revision';
const revision = pinned ? process.argv[3] : 'HEAD';
if (pinned && !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Expected a full Git commit ID');

let raw;
try {
  raw = execFileSync(
    'git',
    ['log', '--date=short', `--pretty=format:%h${FIELD}%ad${FIELD}%s${FIELD}%b${RECORD}`, `${BASE_COMMIT}..${revision}`],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
} catch (error) {
  if (pinned) throw error;
  // A source archive carries no history, so the changelog cannot be built from it.
  // Keep the one already in app/data, or write an empty one so the frontend still builds.
  const target = new URL('../app/data/changelog.json', import.meta.url);
  if (existsSync(target)) {
    console.log('changelog: no git history here - keeping the changelog already in app/data');
  } else {
    writeFileSync(target, '[]\n');
    console.log('changelog: no git history here - wrote an empty changelog so the frontend can build');
  }
  process.exit(0);
}

const entries = raw
  .split(RECORD)
  .map((chunk) => chunk.replace(/^\n/, '').split(FIELD))
  .filter((parts) => parts.length >= 3 && parts[0].trim())
  .map(([hash, date, subject, body = '']) => ({
    hash: hash.trim(),
    date: date.trim(),
    subject: subject.trim(),
    // The first paragraph of the message is the part written for a reader.
    body: body.trim().split('\n\n')[0]?.trim() ?? '',
  }))
  // Merge commits describe the repository, not the product.
  .filter((entry) => entry.subject && !entry.subject.startsWith('Merge '));

const byDate = new Map();
if (pinned && !entries.length) throw new Error('No changelog entries for the release archive');
for (const entry of entries) {
  if (!byDate.has(entry.date)) byDate.set(entry.date, []);
  byDate.get(entry.date).push(entry);
}

const changelog = [...byDate.entries()].map(([date, items]) => ({ date, items }));
writeFileSync(new URL('../app/data/changelog.json', import.meta.url), `${JSON.stringify(changelog, null, 2)}\n`);
console.log(`changelog: ${entries.length} commits across ${changelog.length} days`);
