/**
 * Pure Node.js Source 2 VPK reader (versions 1 and 2) and writer (version 2).
 * Reads single-file or multi-archive VPKs and packs self-contained addon _dir.vpk files.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

const VPK_SIGNATURE = 0x55aa1234;

/** Parse a VPK directory tree into a Map<path, entry>. */
export function readVpkIndex(dirPath) {
  const buf = fs.readFileSync(dirPath);
  const sig = buf.readUInt32LE(0);
  const ver = buf.readUInt32LE(4);
  const treeSize = buf.readUInt32LE(8);
  if (sig !== VPK_SIGNATURE || (ver !== 1 && ver !== 2)) throw new Error(`${dirPath}: not a version 1 or 2 VPK`);
  let o = ver === 1 ? 12 : 28;
  const base = o + treeSize;
  const readStr = () => {
    const end = buf.indexOf(0, o);
    const str = buf.subarray(o, end).toString('latin1');
    o = end + 1;
    return str;
  };
  const entries = new Map();
  while (true) {
    const ext = readStr();
    if (!ext) break;
    while (true) {
      const dir = readStr();
      if (!dir) break;
      while (true) {
        const name = readStr();
        if (!name) break;
        const crc = buf.readUInt32LE(o);
        const preloadBytes = buf.readUInt16LE(o + 4);
        const archiveIndex = buf.readUInt16LE(o + 6);
        const entryOffset = buf.readUInt32LE(o + 8);
        const entryLength = buf.readUInt32LE(o + 12);
        o += 18;
        const preload = buf.subarray(o, o + preloadBytes);
        o += preloadBytes;
        const fullPath = dir === ' ' ? `${name}.${ext}` : `${dir}/${name}.${ext}`;
        entries.set(fullPath, { crc, archiveIndex, entryOffset, entryLength, preload, base });
      }
    }
  }
  return { buf, dirPath, entries };
}

/** Read one file from an indexed VPK (either embedded or from pakNN_NNN.vpk). */
export function readVpkFile(index, wantPath) {
  const entry = index.entries.get(wantPath);
  if (!entry) throw new Error(`File not found in VPK: ${wantPath}`);
  if (entry.archiveIndex === 0x7fff) {
    const body = index.buf.subarray(entry.base + entry.entryOffset, entry.base + entry.entryOffset + entry.entryLength);
    return entry.preload.length ? Buffer.concat([entry.preload, body]) : Buffer.from(body);
  }
  const archPath = index.dirPath.replace('_dir.vpk', `_${String(entry.archiveIndex).padStart(3, '0')}.vpk`);
  const fd = fs.openSync(archPath, 'r');
  try {
    const body = Buffer.allocUnsafe(entry.entryLength);
    fs.readSync(fd, body, 0, entry.entryLength, entry.entryOffset);
    return entry.preload.length ? Buffer.concat([entry.preload, body]) : body;
  } finally {
    fs.closeSync(fd);
  }
}

/** Convenience one-shot read from a VPK path. */
export function vpkRead(dirPath, wantPath) {
  return readVpkFile(readVpkIndex(dirPath), wantPath);
}

/** Pack a map/record of { 'path/name.ext': Buffer } into one self-contained VPK v2 buffer. */
export function vpkWrite(files) {
  const entries = files instanceof Map ? [...files.entries()] : Object.entries(files);
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const tree = new Map();
  for (const [full, raw] of entries) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    const slash = full.lastIndexOf('/');
    const dir = slash >= 0 ? full.slice(0, slash) : ' ';
    const file = slash >= 0 ? full.slice(slash + 1) : full;
    const dot = file.lastIndexOf('.');
    const name = dot >= 0 ? file.slice(0, dot) : file;
    const ext = dot >= 0 ? file.slice(dot + 1) : ' ';
    if (!tree.has(ext)) tree.set(ext, new Map());
    const byDir = tree.get(ext);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push([name, buf]);
  }

  const treeChunks = [];
  const dataChunks = [];
  let dataOffset = 0;
  for (const [ext, byDir] of tree) {
    treeChunks.push(Buffer.from(ext, 'latin1'), Buffer.from([0]));
    for (const [dir, list] of byDir) {
      treeChunks.push(Buffer.from(dir, 'latin1'), Buffer.from([0]));
      for (const [name, blob] of list) {
        treeChunks.push(Buffer.from(name, 'latin1'), Buffer.from([0]));
        const meta = Buffer.alloc(18);
        meta.writeUInt32LE(zlib.crc32(blob) >>> 0, 0);
        meta.writeUInt16LE(0, 4);
        meta.writeUInt16LE(0x7fff, 6);
        meta.writeUInt32LE(dataOffset, 8);
        meta.writeUInt32LE(blob.length, 12);
        meta.writeUInt16LE(0xffff, 16);
        treeChunks.push(meta);
        dataChunks.push(blob);
        dataOffset += blob.length;
      }
      treeChunks.push(Buffer.from([0]));
    }
    treeChunks.push(Buffer.from([0]));
  }
  treeChunks.push(Buffer.from([0]));

  const treeBuf = Buffer.concat(treeChunks);
  const dataBuf = Buffer.concat(dataChunks);
  const head = Buffer.alloc(28);
  head.writeUInt32LE(VPK_SIGNATURE, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(treeBuf.length, 8);
  head.writeUInt32LE(dataBuf.length, 12);
  head.writeUInt32LE(0, 16);
  head.writeUInt32LE(48, 20);
  head.writeUInt32LE(0, 24);

  const md5 = b => crypto.createHash('md5').update(b).digest();
  const body = Buffer.concat([head, treeBuf, dataBuf, md5(treeBuf), md5(Buffer.alloc(0))]);
  return Buffer.concat([body, md5(body)]);
}
