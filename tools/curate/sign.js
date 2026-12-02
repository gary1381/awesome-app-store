#!/usr/bin/env node
// Sign catalog/curated.json with Ed25519.
//
//   node tools/curate/sign.js [--catalog catalog/curated.json]
//
// The private key comes from $CATALOG_SIGNING_KEY (PEM, used in CI) or from
// .keys/catalog-ed25519.pem. When neither exists (and this is not CI) a new
// key pair is made: the private key stays in .keys/ (git-ignored, mode 0600),
// the public key goes to catalog/catalog-key.pub.pem for the app to check with.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const KEY_FILE = path.join(ROOT, '.keys', 'catalog-ed25519.pem');
export const PUB_FILE = path.join(ROOT, 'catalog', 'catalog-key.pub.pem');
// Offline backup key (docs/CURATION.md, "Signing keys"): its private half is
// not in CI. Signing with it works only when its public half is committed here.
export const BACKUP_PUB_FILE = path.join(ROOT, 'catalog', 'catalog-key-backup.pub.pem');
export const CATALOG = path.join(ROOT, 'catalog', 'curated.json');

// Private key object; makes a key pair on first use outside CI.
export function loadSigningKey({ keyFile = KEY_FILE, pubFile = PUB_FILE, backupPubFile = BACKUP_PUB_FILE, env = process.env } = {}) {
  let pem = env.CATALOG_SIGNING_KEY || null;
  if (!pem && fs.existsSync(keyFile)) pem = fs.readFileSync(keyFile, 'utf8');
  if (!pem) {
    if (env.CI) throw new Error('No signing key: set the CATALOG_SIGNING_KEY secret');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(pubFile, publicKey.export({ type: 'spki', format: 'pem' }));
    pem = fs.readFileSync(keyFile, 'utf8');
  }
  const key = crypto.createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The signing key is not an Ed25519 key');
  // the published main or backup public key must belong to this private key
  const pub = crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' });
  if (!fs.existsSync(pubFile)) fs.writeFileSync(pubFile, pub);
  else if (fs.readFileSync(pubFile, 'utf8').trim() !== pub.trim()
    && !(fs.existsSync(backupPubFile) && fs.readFileSync(backupPubFile, 'utf8').trim() === pub.trim())) {
    throw new Error(`The signing key does not match ${path.relative(ROOT, pubFile)}; the app would refuse the catalog`);
  }
  return key;
}

export function signBytes(bytes, privateKey) {
  return crypto.sign(null, Buffer.from(bytes), privateKey).toString('base64');
}

// true when sigBase64 is a valid Ed25519 signature of bytes under pubPem.
export function verifyCatalog(bytes, sigBase64, pubPem) {
  try {
    const sig = Buffer.from(String(sigBase64).trim(), 'base64');
    return sig.length === 64 && crypto.verify(null, Buffer.from(bytes), crypto.createPublicKey(pubPem), sig);
  } catch {
    return false;
  }
}

// Sign the exact bytes on disk; write <catalog>.sig and check it round-trips.
export function signCatalogFile(catalog = CATALOG, opts = {}) {
  const key = loadSigningKey(opts);
  const bytes = fs.readFileSync(catalog);
  const sig = signBytes(bytes, key);
  fs.writeFileSync(catalog + '.sig', sig);
  const pub = crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' });
  if (!verifyCatalog(bytes, sig, pub)) throw new Error('Signature does not verify');
  return sig;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const i = process.argv.indexOf('--catalog');
  const file = i > 0 ? path.resolve(process.argv[i + 1]) : CATALOG;
  signCatalogFile(file);
  console.log(`signed ${path.relative(ROOT, file)} → ${path.relative(ROOT, file)}.sig`);
}
