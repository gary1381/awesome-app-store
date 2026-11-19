// OS/arch detection and release-asset scoring.
//
// GitHub release assets follow no standard, so we read the file name: which OS,
// which CPU, which format. scoreAsset() returns null for assets that cannot run
// here and a number (higher is better) for those that can.

export function currentPlatform() {
  const os = { linux: 'linux', darwin: 'mac', win32: 'windows' }[process.platform] || process.platform;
  const arch = { x64: 'x64', arm64: 'arm64', ia32: 'x86', arm: 'arm' }[process.arch] || process.arch;
  let libc = null;
  if (os === 'linux') {
    const report = process.report?.getReport?.();
    libc = report?.header?.glibcVersionRuntime ? 'gnu' : 'musl';
  }
  return { os, arch, libc };
}

const SKIP_EXT = /\.(sha\d*|sha\d+sum|md5|sig|asc|pem|crt|cert|sbom|spdx|json|txt|ya?ml|blockmap|minisig|intoto\.jsonl|pub|b3|sum|bundle|provenance|att|zsync)$/i;
const SKIP_WORD = /(^|[-_.])(src|source|sources|debug|dbg|dbgsym|symbols|pdb|checksums?|sha256sums?|manifest|headers?|devel|sdk)([-_.]|$)/i;

const OS_TESTS = [
  ['windows', /windows|win32|win64|(^|[-_.])win([-_.]|$)|\.exe$|\.msi$|pc-windows|mingw|msvc/i],
  ['mac', /darwin|macos|mac-?os|(^|[-_.])mac([-_.]|$)|osx|apple|\.dmg$|\.pkg$/i],
  ['linux', /linux|appimage|\.deb$|\.rpm$|ubuntu|debian|fedora|(^|[-_.])musl([-_.]|$)|(^|[-_.])gnu([-_.]|$)|\.snap$|\.flatpak$/i],
];

const ARCH_TESTS = [
  ['arm64', /aarch64|arm64|armv8|apple-silicon/i],
  ['x64', /x86[_-]?64|amd64|x64|win64|linux64|(^|[-_.])64-?bit([-_.]|$)/i],
  ['x86', /i[3-6]86|(^|[-_.])x86([-_.]|$)|win32|(^|[-_.])32-?bit([-_.]|$)|(^|[-_.])386([-_.]|$)/i],
  ['arm', /armv[5-7]|armhf|armel|(^|[-_.])arm([-_.]|$)/i],
  ['other', /s390x|ppc64|powerpc|riscv|mips|loong|sparc|(^|[-_.])ia64/i],
];

export function assetFormat(name) {
  const n = name.toLowerCase();
  if (n.endsWith('.appimage')) return 'appimage';
  if (/\.(tar\.gz|tgz|tar\.xz|txz|tar\.bz2|tbz2?|tar\.zst|tar)$/.test(n)) return 'tar';
  if (n.endsWith('.zip')) return 'zip';
  if (n.endsWith('.deb')) return 'deb';
  if (n.endsWith('.rpm')) return 'rpm';
  if (n.endsWith('.dmg')) return 'dmg';
  if (n.endsWith('.pkg')) return 'pkg';
  if (n.endsWith('.msi')) return 'msi';
  if (n.endsWith('.exe')) return 'exe';
  if (/\.(snap|flatpak|apk|aab|ipa|whl|jar|nupkg|vsix|xpi|crx|7z|gz|xz|bz2|zst)$/.test(n)) return 'other';
  if (!/\.[a-z0-9]{1,5}$/.test(n) || /[-_](linux|darwin|macos|amd64|arm64|x86_64|aarch64)$/.test(n)) return 'raw';
  return 'other';
}

export function classifyAsset(name) {
  const skip = SKIP_EXT.test(name) || SKIP_WORD.test(name);
  const os = OS_TESTS.find(([, re]) => re.test(name))?.[0] || null;
  let arch = ARCH_TESTS.find(([, re]) => re.test(name))?.[0] || null;
  if (!arch && /universal/i.test(name)) arch = 'universal';
  return { name, os, arch, format: assetFormat(name), skip };
}

const FORMAT_SCORE = {
  linux: { appimage: 85, tar: 80, raw: 72, zip: 70, deb: 35 },
  windows: { zip: 80, exe: 70, msi: 45, raw: 40 },
  mac: { dmg: 82, tar: 80, zip: 76, raw: 60 },
};

export function scoreAsset(asset, plat = currentPlatform(), repoName = '') {
  const c = classifyAsset(asset.name);
  if (c.skip || c.os !== plat.os) return null;
  const base = FORMAT_SCORE[plat.os]?.[c.format];
  if (base == null) return null;
  let score = base;
  if (c.arch === 'other') return null;
  if (c.arch && c.arch !== 'universal' && c.arch !== plat.arch) return null;
  if (!c.arch) score -= plat.arch === 'x64' ? 8 : 40;   // unlabeled assets are almost always x64
  if (c.arch === 'universal') score += 2;
  if (plat.os === 'linux') {
    if (/(^|[-_.])musl([-_.]|$)/i.test(asset.name)) score += plat.libc === 'musl' ? 6 : 2;
    else if (/(^|[-_.])gnu([-_.]|$)/i.test(asset.name)) score += plat.libc === 'gnu' ? 5 : -30;
  }
  if (plat.os === 'windows' && c.format === 'exe' && /setup|install/i.test(asset.name)) score -= 15;
  if (/(^|[-_.])(nightly|beta|alpha|rc\d*|preview|canary|dev)([-_.]|$)/i.test(asset.name)) score -= 10;
  if (repoName && asset.name.toLowerCase().includes(repoName.toLowerCase())) score += 3;
  return { ...c, score };
}

export function pickAsset(assets, plat = currentPlatform(), repoName = '') {
  const ranked = assets
    .map((a) => ({ asset: a, s: scoreAsset(a, plat, repoName) }))
    .filter((x) => x.s)
    .sort((a, b) => b.s.score - a.s.score || (a.asset.size || 0) - (b.asset.size || 0));
  return ranked.map((x) => ({ ...x.asset, ...x.s }));
}

// Release zips that are a whole static web app (CyberChef ships one) carry no
// OS name; they are recognised later by an index.html inside.
export function webBundleCandidates(assets) {
  return assets.filter((a) => {
    const c = classifyAsset(a.name);
    return !c.skip && !c.os && !c.arch && c.format === 'zip';
  });
}

export function platformLabel(plat = currentPlatform()) {
  const os = { linux: 'Linux', mac: 'macOS', windows: 'Windows' }[plat.os] || plat.os;
  return `${os} ${plat.arch}`;
}
