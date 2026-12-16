import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Encodes a JS Date / mtime into valid MS-DOS time & date integers (never month=0 / day=0).
 */
export function toDosDateTime(inputDate) {
  const d = inputDate instanceof Date && !Number.isNaN(inputDate.getTime()) ? inputDate : new Date();
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const month = Math.min(12, Math.max(1, d.getMonth() + 1));
  const day = Math.min(31, Math.max(1, d.getDate()));
  const hours = Math.min(23, Math.max(0, d.getHours()));
  const minutes = Math.min(59, Math.max(0, d.getMinutes()));
  const seconds2 = Math.min(29, Math.max(0, Math.floor(d.getSeconds() / 2)));

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds2 & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Pure Node PKZIP builder compliant with Windows Explorer, 7-Zip, WinRAR, macOS,
 * Chrome/Edge Load Unpacked, and Android Kiwi/Lemur (.zip direct import).
 */
export function buildZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data, mtime } of entries) {
    const cleanName = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanName) continue;
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const deflated = zlib.deflateRawSync(raw);
    const useStore = deflated.length >= raw.length || raw.length === 0;
    const payload = useStore ? raw : deflated;
    const compressionMethod = useStore ? 0 : 8;

    const nameBuf = Buffer.from(cleanName, 'utf8');
    const needsUtf8Flag = nameBuf.length !== cleanName.length;
    const gpFlag = needsUtf8Flag ? 0x0800 : 0x0000;
    const crc = crc32(raw);
    const { dosTime, dosDate } = toDosDateTime(mtime);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(gpFlag, 6);
    localHeader.writeUInt16LE(compressionMethod, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // Version made by: MS-DOS / PKZIP 2.0
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(gpFlag, 8);
    centralHeader.writeUInt16LE(compressionMethod, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0x20, 38); // DOS Archive attribute
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(centralParts.length / 2, 8);
  eocd.writeUInt16LE(centralParts.length / 2, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/**
 * Resolves chrome-extension/ reliably regardless of server working directory.
 */
export function resolveChromeExtensionRoot() {
  const candidates = [
    path.resolve(__dirname, '../chrome-extension'),
    path.resolve(process.cwd(), 'chrome-extension'),
    path.resolve(process.cwd(), '../chrome-extension'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'manifest.json'))) {
      return dir;
    }
  }
  return candidates[0];
}

/**
 * Recursively collects all extension files placing manifest.json directly at the ZIP root
 * (so Windows Extract All -> Load Unpacked and Android Kiwi/Lemur +(from .zip) both work).
 */
export function collectChromeExtensionZipEntries(extRoot = resolveChromeExtensionRoot()) {
  if (!fs.existsSync(path.join(extRoot, 'manifest.json'))) {
    return [];
  }
  const entries = [];
  const ignoredNames = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

  const walk = (dirAbs, relPrefix = '') => {
    const items = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (item.name.startsWith('.') || ignoredNames.has(item.name.toLowerCase())) continue;
      const fullPath = path.join(dirAbs, item.name);
      const relPath = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        walk(fullPath, relPath);
      } else if (item.isFile()) {
        const stat = fs.statSync(fullPath);
        entries.push({
          name: relPath,
          data: fs.readFileSync(fullPath),
          mtime: stat.mtime,
        });
      }
    }
  };

  walk(extRoot);
  entries.sort((a, b) => {
    if (a.name === 'manifest.json') return -1;
    if (b.name === 'manifest.json') return 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}

export const REQUIRED_EXTENSION_FILES = [
  'manifest.json',
  'background.js',
  'content_clientify.js',
  'popup.html',
  'popup.js',
  'icons/icon16.png',
  'icons/icon48.png',
  'icons/icon128.png',
];

/**
 * Validates that chrome-extension/ contains all required MV3 files with non-zero bytes
 * and valid manifest/PNG structures so neither the unpacked folder nor any ZIP is blank or corrupt.
 */
export function verifyChromeExtensionDirectory(extRoot = resolveChromeExtensionRoot()) {
  if (!extRoot || !fs.existsSync(extRoot)) {
    throw new Error(`Extension directory missing: ${extRoot}`);
  }
  const missing = [];
  const empty = [];
  for (const rel of REQUIRED_EXTENSION_FILES) {
    const abs = path.join(extRoot, rel);
    if (!fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size <= 0) {
      empty.push(rel);
    }
  }
  if (missing.length > 0 || empty.length > 0) {
    throw new Error(
      `Corrupt chrome-extension folder (${extRoot}): missing=[${missing.join(', ')}], empty=[${empty.join(', ')}]`
    );
  }
  const manifestRaw = fs.readFileSync(path.join(extRoot, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  if (manifest?.manifest_version !== 3 || !manifest?.background?.service_worker) {
    throw new Error('Invalid Chrome/Edge extension manifest.json (expected manifest_version: 3 & service_worker).');
  }
  for (const iconRel of ['icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png']) {
    const buf = fs.readFileSync(path.join(extRoot, iconRel));
    if (buf.length < 8 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      throw new Error(`Corrupt PNG icon in chrome-extension: ${iconRel}`);
    }
  }
  return manifest;
}

/**
 * Round-trip verifies a PKZIP buffer: checks Local Headers, Central Directory, EOCD,
 * decompresses every entry, checks CRC32, and confirms required extension files exist at ZIP root.
 */
export function verifyZipArchiveIntegrity(zipBuf, expectedNames = REQUIRED_EXTENSION_FILES) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 100) {
    throw new Error('ZIP buffer is empty or truncated.');
  }
  if (zipBuf.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('Invalid ZIP header (expected PK\\x03\\x04).');
  }

  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65558); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('ZIP End-of-Central-Directory record missing.');
  }

  const totalCdEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  let ptr = 0;
  const parsedNames = [];

  for (let i = 0; i < totalCdEntries; i++) {
    if (ptr + 30 > zipBuf.length || zipBuf.readUInt32LE(ptr) !== 0x04034b50) {
      throw new Error(`Corrupt local file header at entry index ${i}.`);
    }
    const method = zipBuf.readUInt16LE(ptr + 8);
    const expectedCrc = zipBuf.readUInt32LE(ptr + 14);
    const compSize = zipBuf.readUInt32LE(ptr + 18);
    const uncompSize = zipBuf.readUInt32LE(ptr + 22);
    const nameLen = zipBuf.readUInt16LE(ptr + 26);
    const extraLen = zipBuf.readUInt16LE(ptr + 28);
    const name = zipBuf.subarray(ptr + 30, ptr + 30 + nameLen).toString('utf8');
    const dataStart = ptr + 30 + nameLen + extraLen;
    if (dataStart + compSize > cdOffset) {
      throw new Error(`Truncated payload for ZIP entry ${name}.`);
    }
    const payload = zipBuf.subarray(dataStart, dataStart + compSize);
    const inflated = method === 0 ? payload : zlib.inflateRawSync(payload);
    if (inflated.length !== uncompSize || crc32(inflated) !== expectedCrc || inflated.length === 0) {
      throw new Error(`CRC/size corruption detected in ZIP entry ${name}.`);
    }
    parsedNames.push(name);
    ptr = dataStart + compSize;
  }

  if (ptr !== cdOffset || zipBuf.readUInt32LE(cdOffset) !== 0x02014b50) {
    throw new Error('ZIP Central Directory offset mismatch.');
  }
  if (parsedNames.some((n) => n.startsWith('chrome-extension/') || n.startsWith('clientify-gst-extension/'))) {
    throw new Error('Extension ZIP must keep manifest.json at root without double-nesting.');
  }
  for (const reqName of expectedNames) {
    if (!parsedNames.includes(reqName)) {
      throw new Error(`Required extension file missing from ZIP: ${reqName}`);
    }
  }
  return parsedNames;
}

export function buildChromeExtensionZipBuffer() {
  const extRoot = resolveChromeExtensionRoot();
  if (fs.existsSync(path.join(extRoot, 'manifest.json'))) {
    verifyChromeExtensionDirectory(extRoot);
    const entries = collectChromeExtensionZipEntries(extRoot);
    if (entries.length === 0) return null;
    const buf = buildZipArchive(entries);
    verifyZipArchiveIntegrity(buf);
    return buf;
  }
  // Fallback for split backend deployments where static bundle sits in public/clientify-gst-extension.zip
  const staticCandidates = [
    path.resolve(__dirname, '../public/clientify-gst-extension.zip'),
    path.resolve(process.cwd(), 'public/clientify-gst-extension.zip'),
  ];
  for (const cand of staticCandidates) {
    if (fs.existsSync(cand)) {
      const buf = fs.readFileSync(cand);
      verifyZipArchiveIntegrity(buf);
      return buf;
    }
  }
  return null;
}

/**
 * Rebuilds & round-trip verifies public/clientify-gst-extension.zip (and dist/clientify-gst-extension.zip if dist exists)
 * so both local unpacked folder and in-app ZIP downloads stay identically updated & non-corrupt.
 */
export function syncExtensionBundles({ quiet = false } = {}) {
  const repoRoot = path.resolve(__dirname, '..');
  const extRoot = resolveChromeExtensionRoot();
  const manifest = verifyChromeExtensionDirectory(extRoot);
  const entries = collectChromeExtensionZipEntries(extRoot);
  const zipBuf = buildZipArchive(entries);
  const parsedNames = verifyZipArchiveIntegrity(zipBuf);

  const targets = [path.join(repoRoot, 'public/clientify-gst-extension.zip')];
  const distDir = path.join(repoRoot, 'dist');
  if (fs.existsSync(distDir) && fs.statSync(distDir).isDirectory()) {
    targets.push(path.join(distDir, 'clientify-gst-extension.zip'));
  }
  for (const outPath of targets) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, zipBuf);
  }
  if (!quiet) {
    console.log(
      `✅ Synced verified Clientify extension v${manifest.version} (${parsedNames.length} files, ${zipBuf.length} bytes) -> ${targets.join(', ')}`
    );
  }
  return { zipBuf, parsedNames, targets, version: manifest.version };
}
