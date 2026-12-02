import {Inflate} from 'fflate';

const MiB = 1024 * 1024;
const decoder = new TextDecoder('utf-8', {fatal: true});
const checksumTable = Uint32Array.from({length: 256}, (_, byte) => {
  for (let bit = 0; bit < 8; bit++) byte = byte & 1 ? (byte >>> 1) ^ 0xedb88320 : byte >>> 1;
  return byte >>> 0;
});

function invalid() {
  throw new Error('Unsupported schedule archive');
}

// Read only the requested OOXML parts, one at a time. No files are extracted to disk.
export function rosterArchive(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 22 || bytes.length > 5 * MiB) invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = offset => view.getUint16(offset, true);
  const u32 = offset => view.getUint32(offset, true);
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && u32(end) !== 0x06054b50) end--;
  if (end < 0 || u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length) invalid();
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) invalid();
  const count = u16(end + 10);
  const directory = u32(end + 16);
  if (!count || count > 512 || directory + u32(end + 12) !== end) invalid();
  const entries = new Map();
  let offset = directory;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50) invalid();
    const length = u16(offset + 28);
    if (!length || length > 512) invalid();
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + length));
    if (entries.has(name)) invalid();
    entries.set(name, {
      flags: u16(offset + 8), method: u16(offset + 10), checksum: u32(offset + 16),
      compressed: u32(offset + 20), size: u32(offset + 24), local: u32(offset + 42)
    });
    offset += 46 + length + u16(offset + 30) + u16(offset + 32);
  }
  if (offset !== end) invalid();
  let total = 0;
  return (name, maxSize = MiB, {optional = false, worksheet = false} = {}) => {
    const entry = entries.get(name);
    if (!entry && optional) return '';
    if (!entry || entry.flags & 1 || ![0, 8].includes(entry.method) || entry.size > maxSize) invalid();
    const {local} = entry;
    if (local + 30 > directory || u32(local) !== 0x04034b50 || u16(local + 8) !== entry.method) invalid();
    const nameEnd = local + 30 + u16(local + 26);
    const start = nameEnd + u16(local + 28);
    if (start + entry.compressed > directory || decoder.decode(bytes.subarray(local + 30, nameEnd)) !== name) invalid();
    if (entry.size + total > 36 * MiB) invalid();
    const remaining = [];
    const utf8 = new TextDecoder('utf-8', {fatal: true});
    let pending = '';
    let length = 0;
    let crc = 0xffffffff;
    const write = chunk => {
      length += chunk.length;
      if (length > entry.size) invalid();
      for (let i = 0; i < chunk.length; i++) crc = checksumTable[(crc ^ chunk[i]) & 255] ^ (crc >>> 8);
      const decoded = utf8.decode(chunk,{stream:true});
      if (!worksheet) {
        remaining.push(decoded);
        return;
      }
      // In a formatted worksheet most cells are blank style-only elements. Drop those
      // as soon as their end tag arrives, before creating a worksheet-sized string.
      const segment = pending + decoded;
      const cut = segment.lastIndexOf('>') + 1;
      pending = segment.slice(cut);
      if (pending.length > 64 * 1024) invalid();
      const filtered = segment.slice(0,cut).replace(/<c\s[^<>]{1,400}\/>/g,'');
      if (filtered) remaining.push(filtered);
    };
    const compressed = bytes.subarray(start, start + entry.compressed);
    if (entry.method === 0) {
      for (let i = 0; i < compressed.length; i += 32768) write(compressed.subarray(i,i+32768));
    } else {
      const stream = new Inflate(write);
      // Smaller chunks limit intermediate expansion on unusually dense entries.
      const step = entry.size > compressed.length * 64 ? 1024 : 16384;
      for (let i = 0; i < compressed.length; i += step) {
        stream.push(compressed.subarray(i, i + step), i + step >= compressed.length);
      }
    }
    if (length !== entry.size) invalid();
    total += length;
    if (((crc ^ 0xffffffff) >>> 0) !== entry.checksum) invalid();
    remaining.push(pending,utf8.decode());
    const xml = remaining.join('');
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) invalid();
    return xml;
  };
}
