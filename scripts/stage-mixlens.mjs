// Release helper only. Studio runs the native CLI, not Node or a Cargo checkout.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const revision = '44c2e21bf9477fe94f252875ccc843bfce3354f3';
const benchHash = '1a7b17d865c4bb628d6836c84dfadbc0cb686cf9ee7fd7554eb94854c7ecb893';
const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'desktop/src-tauri/resources/analysis-tools-' + process.platform);
const win = process.platform === 'win32';
const binary = win ? 'mixlens.exe' : 'mixlens';
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const staged = join(out, binary);
mkdirSync(out, { recursive: true });
if (win && process.env.STUDIO_MIXLENS_EXE) {
  const source = process.env.STUDIO_MIXLENS_EXE;
  if (hash(source) !== benchHash) throw new Error('Unexpected MixLens reference build');
  copyFileSync(source, staged);
} else if (!win || !existsSync(staged) || hash(staged) !== benchHash) {
  const { target_directory } = JSON.parse(execFileSync('cargo',
    ['metadata', '--no-deps', '--format-version', '1'], { cwd: root, encoding: 'utf8' }));
  const cache = join(target_directory, 'mixlens-cli', process.platform + '-' + process.arch);
  execFileSync('cargo', [
    'install', '--locked', '--git', 'https://github.com/rplasc/mixlens.git',
    '--rev', revision, '--bin', 'mixlens', '--root', cache,
    '--target-dir', join(cache, 'target'), 'mixlens-cli',
  ], { cwd: root, stdio: 'inherit' });
  copyFileSync(join(cache, 'bin', binary), staged);
}
if (!win) chmodSync(staged, 0o755);
if (process.platform === 'darwin') {
  execFileSync('codesign', ['--force', '--sign', '-', staged]);
  execFileSync('codesign', ['--verify', '--strict', staged]);
}
copyFileSync(join(root, 'licenses/MixLens-MIT.txt'), join(out, 'MixLens-MIT.txt'));
console.log('MixLens', revision, binary, hash(staged));
