/**
 * harness/image-size.mjs — lightweight header dimension parsers for PNG, JPEG, WebP, TGA, KTX2, EXR, and Radiance HDR.
 * Reads header bytes only (never decodes pixel payloads). Used by harness/asset-gate.mjs and harness/asset-budgets.mjs.
 */

function parseJpeg(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
      return { format: 'jpeg', w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    }
    i += 2 + len;
  }
  return null;
}

function parseWebp(buf) {
  if (buf.length < 30 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const tag = buf.toString('latin1', 12, 16);
  if (tag === 'VP8X' && buf.length >= 30) {
    const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { format: 'webp', w, h };
  }
  if (tag === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    return { format: 'webp', w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
  }
  if (tag === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    return { format: 'webp', w: 1 + (bits & 0x3fff), h: 1 + ((bits >> 14) & 0x3fff) };
  }
  return null;
}

function parseExr(buf) {
  let off = 8;
  const out = { format: 'exr', w: 0, h: 0 };
  const str = () => {
    const e = buf.indexOf(0, off);
    const s = e < 0 ? null : buf.toString('latin1', off, e);
    off = e + 1;
    return s;
  };
  while (off < buf.length) {
    const name = str();
    if (!name) break;
    str();
    if (off + 4 > buf.length) break;
    const len = buf.readInt32LE(off);
    off += 4;
    if (name === 'dataWindow' && off + 16 <= buf.length) {
      out.w = buf.readInt32LE(off + 8) - buf.readInt32LE(off) + 1;
      out.h = buf.readInt32LE(off + 12) - buf.readInt32LE(off + 4) + 1;
    }
    if (name === 'compression' && off < buf.length) out.raw = buf[off] === 0;
    off += len;
  }
  return out.w > 0 && out.h > 0 ? out : null;
}

function parseHdr(buf) {
  const head = buf.toString('latin1', 0, Math.min(buf.length, 512));
  const m = head.match(/^#\?(?:RADIANCE|RGBE)[\s\S]*?[-+]Y\s+(\d+)\s+[-+]X\s+(\d+)/);
  return m ? { format: 'hdr', w: Number(m[2]), h: Number(m[1]) } : null;
}

function parseTga(buf, hint = '') {
  if (buf.length < 18) return null;
  const imgType = buf[2];
  const colorMapType = buf[1];
  const bpp = buf[16];
  const w = buf.readUInt16LE(12);
  const h = buf.readUInt16LE(14);
  const validType = [1, 2, 3, 9, 10, 11].includes(imgType);
  const validBpp = [8, 15, 16, 24, 32].includes(bpp);
  const validMap = colorMapType === 0 || colorMapType === 1;
  if (!validType || !validBpp || !validMap || w <= 0 || h <= 0) return null;
  if (hint && !/tga/i.test(hint)) return null;
  return { format: 'tga', w, h, raw: true };
}

/** Parse { format, w, h, gpu?, raw? } from an image header buffer, or null. */
export function parseImageSize(buf, hint = '') {
  if (!buf || buf.length < 12) return null;
  if (buf.length >= 24 && buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG' && buf.toString('latin1', 12, 16) === 'IHDR') {
    return { format: 'png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) return parseJpeg(buf);
  if (buf.toString('latin1', 0, 4) === 'RIFF') return parseWebp(buf);
  if (buf.length >= 28 && buf[0] === 0xab && buf.toString('latin1', 1, 7) === 'KTX 20') {
    return { format: 'ktx2', w: buf.readUInt32LE(20), h: buf.readUInt32LE(24), gpu: true };
  }
  if (buf.length >= 16 && buf.readUInt32BE(0) === 0x762f3101) return parseExr(buf);
  if (buf[0] === 0x23 && buf[1] === 0x3f) return parseHdr(buf);
  return parseTga(buf, hint);
}
