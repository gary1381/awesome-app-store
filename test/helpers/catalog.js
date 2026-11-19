// Builds a small signed curated catalog for tests and for trying simple mode
// locally (fresh key each time; the store's real key is never used here).
//   node test/helpers/catalog.js <dir>      → writes a catalog with real, small recipes
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function writeCatalog(dir, catalog, { tamper = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const bytes = Buffer.from(JSON.stringify(catalog, null, 2));
  const sig = crypto.sign(null, bytes, privateKey).toString('base64');
  fs.writeFileSync(path.join(dir, 'curated.json'), tamper ? Buffer.concat([bytes, Buffer.from(' ')]) : bytes);
  fs.writeFileSync(path.join(dir, 'curated.json.sig'), sig);
  fs.writeFileSync(path.join(dir, 'catalog-key.pub.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  fs.copyFileSync(path.join(ROOT, 'catalog', 'tasks.json'), path.join(dir, 'tasks.json'));
  return dir;
}

const VERBS = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog', 'agent-verbs.json'), 'utf8')).apps;

const gh = (repo, version, steps, kind) => ({
  source: 'github-release',
  recipe: { schema: 1, repo, strategy: 'pinned-github', version, steps, launch: { kind } },
  verified: { ok: true, at: '2026-11-19T00:00:00Z', check: 'exec' },
});

// Real releases that installed and passed their checks on this computer.
export function sampleCatalog() {
  return {
    schema: 1,
    generatedAt: '2026-11-19T00:00:00Z',
    verification: { linux: '2026-11-19T00:00:00Z', windows: null, mac: null },
    sources: { test: 5 },
    weights: { usage: 0.3, maturity: 0.2, maintenance: 0.2, friendly: 0.15, install: 0.15 },
    apps: [
      {
        id: 'keepassxreboot/keepassxc', name: 'KeePassXC', name_zh: 'KeePassXC',
        summary: 'Cross-platform password manager', summary_zh: '跨平台的密码管理器', summary_zh_source: 'draft',
        note_zh: '把所有密码锁在一个本地加密文件里，不依赖任何云服务。', note_en: 'Keeps every password in one encrypted local file, no cloud needed.', note_source: 'draft',
        tasks: ['passwords'], kind: 'gui', icon: 'https://github.com/keepassxreboot.png?size=128', screenshots: [],
        homepage: 'https://keepassxc.org/', github: 'keepassxreboot/keepassxc', license: 'GPL-3.0', usage: 'very-high', score: 0.9,
        // 2.8.0's AppImage needs glibc 2.38; 2.7.12 still runs on Ubuntu 22.04
        platforms: {
          linux: gh('keepassxreboot/keepassxc', '2.7.12', [
            { type: 'download', url: 'https://github.com/keepassxreboot/keepassxc/releases/download/2.7.12/KeePassXC-2.7.12-x86_64.AppImage', file: 'KeePassXC-2.7.12-x86_64.AppImage', size: 49247424, sha256: '564fe8b751b9ef7aa057e4d3d0b2878db24eaa0f6b1c855c82e699ab0913ae49' },
            { type: 'appimage-unpack', file: 'KeePassXC-2.7.12-x86_64.AppImage' },
            { type: 'find-entry', hint: 'keepassxc', kind: 'gui' },
          ], 'gui'),
        },
        agent: VERBS['keepassxreboot/keepassxc'],
      },
      {
        id: 'gchq/cyberchef', name: 'CyberChef', name_zh: 'CyberChef',
        summary: 'The Cyber Swiss Army Knife for encoding and data analysis', summary_zh: '编码、转换和分析数据的瑞士军刀', summary_zh_source: 'draft',
        tasks: ['system'], kind: 'static', icon: 'https://github.com/gchq.png?size=128', screenshots: [],
        homepage: 'https://gchq.github.io/CyberChef/', github: 'gchq/CyberChef', license: 'Apache-2.0', usage: 'high', score: 0.7,
        platforms: {
          linux: gh('gchq/cyberchef', 'v11.5.0', [
            { type: 'download', url: 'https://github.com/gchq/CyberChef/releases/download/v11.5.0/CyberChef_8cd426dd4f40f1423912d5fad91b578a86a65112.zip', file: 'CyberChef_8cd426dd4f40f1423912d5fad91b578a86a65112.zip', size: 83125922, sha256: 'f6478925d3eaa16ec08626a85f5b85eed10d531a5e18700615fed7ecb024cccf' },
            { type: 'extract', file: 'CyberChef_8cd426dd4f40f1423912d5fad91b578a86a65112.zip' },
            { type: 'find-web-root' },
          ], 'static'),
        },
        agent: VERBS['gchq/cyberchef'],
      },
      {
        id: 'yt-dlp/yt-dlp', name: 'yt-dlp', name_zh: 'yt-dlp', summary: 'Download videos from many sites', summary_zh: '从很多网站下载视频', summary_zh_source: 'draft',
        tasks: ['video-download'], kind: 'cli', card: 'video-download', icon: 'https://github.com/yt-dlp.png?size=128',
        github: 'yt-dlp/yt-dlp', license: 'Unlicense', usage: 'very-high', score: 0.8,
        platforms: {
          linux: gh('yt-dlp/yt-dlp', '2026.10.26', [
            { type: 'download', url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.10.26/yt-dlp_linux', file: 'yt-dlp_linux', size: 41166968, sha256: '767ba9dce7052aa196f8b12652f433d76de128ba168966fa84b6394d5e6c6795' },
            { type: 'place-binary', file: 'yt-dlp_linux', name: 'yt-dlp' },
            { type: 'find-entry', hint: 'yt-dlp', kind: 'cli' },
          ], 'cli'),
        },
        agent: VERBS['yt-dlp/yt-dlp'],
      },
      {
        id: 'app/libreoffice', name: 'LibreOffice', name_zh: 'LibreOffice', summary: 'Office suite: documents, spreadsheets and slides', summary_zh: '免费的办公套件，可编辑文档、表格和演示文稿', summary_zh_source: 'draft',
        tasks: ['office'], kind: 'gui', icon: 'https://github.com/LibreOffice.png?size=128', homepage: 'https://www.libreoffice.org/', license: 'MPL-2.0', usage: 'very-high', score: 0.85,
        platforms: {
          linux: {
            source: 'system',
            recipe: { schema: 1, repo: 'app/libreoffice', strategy: 'pinned-system', version: 'system', steps: [{ type: 'find-system', names: ['soffice', 'libreoffice'], label: 'LibreOffice', kind: 'gui' }], launch: { kind: 'gui' } },
            verified: { ok: true, at: '2026-11-19T00:00:00Z', check: 'soffice --version' },
          },
        },
        agent: VERBS['app/libreoffice'],
      },
      {
        id: 'app/winonly', name: 'WinOnly', summary: 'Only has a Windows build', tasks: ['office'], kind: 'gui', license: 'MIT', usage: 'low', score: 0.2,
        platforms: { windows: { source: 'scoop', recipe: { schema: 1, repo: 'app/winonly', strategy: 'pinned-scoop', version: '1.0', steps: [{ type: 'download', url: 'https://example.org/w.zip', file: 'w.zip', sha256: 'a'.repeat(64) }, { type: 'extract', file: 'w.zip' }, { type: 'find-entry', entry: 'w/w.exe', kind: 'gui' }], launch: { kind: 'gui' } }, verified: null } },
      },
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] || '.e2e/catalog-test');
  writeCatalog(dir, sampleCatalog());
  console.log('test catalog written to', dir);
}
