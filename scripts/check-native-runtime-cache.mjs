import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const cache = process.env.STUDIO_NATIVE_RUNTIME_CACHE;
if (cache) {
  const os = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform];
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch];
  const platform = `${os}-${arch}`;
  // Match components::BUILT_IN and native_music_runtime::selected. Source
  // fragments can be ahead of the signed catalogue bundled into the app.
  const { engines: pins } = JSON.parse(await readFile(new URL(
    '../docs/components/1/components.json', import.meta.url,
  ), 'utf8'));
  const verified = new Set();
  for (const pin of pins.filter(entry => entry.platform === platform)) {
    if (verified.has(pin.engine)) continue;
    verified.add(pin.engine);
    const path = join(cache, pin.archive);
    const info = await stat(path);
    if (!info.isFile() || info.size !== pin.bytes) throw new Error(`Invalid cache size for ${pin.archive}`);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    if (hash.digest('hex') !== pin.sha256) throw new Error(`Invalid cache SHA-256 for ${pin.archive}`);
    console.log(`Verified runtime cache for ${pin.engine} ${pin.revision} (${platform})`);
  }
  if (!verified.size) throw new Error(`No native runtime pins for ${platform}`);
}
