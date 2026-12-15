// Invoked only for a locally staged package, never for a downloaded runtime.
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

const [archive, receipt, marker, commit, key] = process.argv.slice(2);
assert(key && commit && marker, 'Missing recipe identity');
assert(lstatSync(archive).isFile() && lstatSync(receipt).isFile(), 'Expected a regular archive and receipt');
const info = JSON.parse(readFileSync(receipt, 'utf8'));
assert.equal(info.archive, archive);
assert.equal(info.commit, commit);
assert.equal(info.marker, marker);
assert.equal(info.recipe_key, key);
assert.equal(info.bytes, lstatSync(archive).size);
assert(info.bytes > 0 && /^[a-f0-9]{64}$/.test(info.contents?.[marker]), 'Missing executable digest');
const hash = createHash('sha256');
for await (const chunk of createReadStream(archive)) hash.update(chunk);
assert.equal(info.sha256, hash.digest('hex'), 'Previously staged archive has changed');
