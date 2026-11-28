/**
 * ============================================================================
 * MHT & MHTML IMAGE EXTRACTOR - CLIENT-SIDE ENGINE
 * ============================================================================
 * 1. Binary-Safe MIME Multipart Parser:
 *    - Reads raw ArrayBuffer -> Uint8Array so binary/8bit payloads are never
 *      corrupted by UTF-8 decoding errors.
 *    - Unfolds folded RFC 5322 headers (\r\n[ \t]+).
 *    - Extracts multipart boundary parameters (quoted/unquoted) and recursively
 *      traverses nested multipart/* containers.
 *    - Decodes base64, quoted-printable, and 7bit/8bit/binary transfer encodings.
 *    - Extracts image/* parts and application/octet-stream parts with image
 *      extensions, plus magic-byte format detection.
 *    - Optionally scans text/html and text/css parts for inline data:image/* URIs.
 *
 * 2. Zero-Dependency PKZIP & CRC-32 Builder:
 *    - Generates IEEE 802.3 CRC-32 checksums.
 *    - Writes valid Local File Headers, Central Directory Headers (with UTF-8
 *      flag 0x0800), and End of Central Directory records using STORE (method 0).
 *
 * 3. Reactive Gallery & Filter State:
 *    - Live filtering by inline data URI toggle, < 1 KB tracking pixel filter,
 *      and format pills.
 *    - Editable filenames with automatic collision resolution on export.
 * ============================================================================
 */

document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  // -------------------------------------------------------------------------
  // Application State
  // -------------------------------------------------------------------------
  const state = {
    archives: [],          // { id, name, imageCount }
    images: [],            // Extracted image objects
    includeInline: true,   // Filter: include data:image/* URIs from HTML/CSS
    skipTiny: true,        // Filter: skip images < 1024 bytes
    activeFormat: 'ALL',   // Filter: 'ALL' | 'PNG' | 'JPG' | 'WEBP' | 'GIF' | 'SVG' | ...
    lightboxImageId: null, // Currently inspected image ID in modal
  };

  const TINY_THRESHOLD_BYTES = 1024; // 1 KB tracking pixel threshold

  const IMAGE_EXTENSIONS = new Set([
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif', 'tif', 'tiff', 'apng'
  ]);

  const MIME_TO_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/pjpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'image/x-icon': 'ico',
    'image/vnd.microsoft.icon': 'ico',
    'image/bmp': 'bmp',
    'image/x-ms-bmp': 'bmp',
    'image/avif': 'avif',
    'image/tiff': 'tiff',
    'image/apng': 'apng',
  };

  // -------------------------------------------------------------------------
  // DOM Element References
  // -------------------------------------------------------------------------
  const els = {
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    dropZone: document.getElementById('dropZone'),
    fileInput: document.getElementById('fileInput'),
    loadSampleBtn: document.getElementById('loadSampleBtn'),
    statusBanner: document.getElementById('statusBanner'),
    statusIcon: document.getElementById('statusIcon'),
    statusTitle: document.getElementById('statusTitle'),
    statusDetail: document.getElementById('statusDetail'),
    dismissStatusBtn: document.getElementById('dismissStatusBtn'),
    loadedFilesBar: document.getElementById('loadedFilesBar'),
    loadedFileChips: document.getElementById('loadedFileChips'),
    clearAllBtn: document.getElementById('clearAllBtn'),
    controlsSection: document.getElementById('controlsSection'),
    includeInlineCheckbox: document.getElementById('includeInlineCheckbox'),
    inlineCountBadge: document.getElementById('inlineCountBadge'),
    skipTinyCheckbox: document.getElementById('skipTinyCheckbox'),
    tinyCountBadge: document.getElementById('tinyCountBadge'),
    formatFilterPills: document.getElementById('formatFilterPills'),
    selectAllBtn: document.getElementById('selectAllBtn'),
    deselectAllBtn: document.getElementById('deselectAllBtn'),
    selectionSummary: document.getElementById('selectionSummary'),
    downloadZipBtn: document.getElementById('downloadZipBtn'),
    downloadZipBtnText: document.getElementById('downloadZipBtnText'),
    gallerySection: document.getElementById('gallerySection'),
    galleryGrid: document.getElementById('galleryGrid'),
    emptyFilterState: document.getElementById('emptyFilterState'),
    resetFiltersBtn: document.getElementById('resetFiltersBtn'),
    lightboxModal: document.getElementById('lightboxModal'),
    lightboxTitle: document.getElementById('lightboxTitle'),
    lightboxMeta: document.getElementById('lightboxMeta'),
    lightboxImage: document.getElementById('lightboxImage'),
    lightboxDownloadBtn: document.getElementById('lightboxDownloadBtn'),
    closeLightboxBtn: document.getElementById('closeLightboxBtn'),
  };

  // -------------------------------------------------------------------------
  // Theme Management (Hybrid Auto / Manual Light & Dark)
  // -------------------------------------------------------------------------
  function applySavedTheme() {
    try {
      const savedTheme = localStorage.getItem('mht-extractor-theme');
      if (savedTheme === 'dark') {
        document.documentElement.classList.add('dark');
        document.documentElement.classList.remove('light');
      } else if (savedTheme === 'light') {
        document.documentElement.classList.add('light');
        document.documentElement.classList.remove('dark');
      }
    } catch (_) {
      // Ignore storage restrictions
    }
  }

  applySavedTheme();

  els.themeToggleBtn.addEventListener('click', () => {
    const root = document.documentElement;
    const isCurrentlyDark =
      root.classList.contains('dark') ||
      (!root.classList.contains('light') &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);

    const nextDark = !isCurrentlyDark;
    root.classList.toggle('dark', nextDark);
    root.classList.toggle('light', !nextDark);

    try {
      localStorage.setItem('mht-extractor-theme', nextDark ? 'dark' : 'light');
    } catch (_) {
      // Ignore storage restrictions
    }
  });

  // -------------------------------------------------------------------------
  // Status Notification Helpers
  // -------------------------------------------------------------------------
  function showStatus(type, title, detail) {
    const configs = {
      success: {
        modifier: 'status-banner--success',
        icon: '<svg class="status-icon--accent" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>',
      },
      warning: {
        modifier: 'status-banner--warning',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>',
      },
      error: {
        modifier: 'status-banner--error',
        icon: '<svg class="status-icon--danger" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>',
      },
      info: {
        modifier: '',
        icon: '<svg class="status-icon--accent spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="9" stroke-opacity="0.25"></circle><path stroke-linecap="round" d="M12 3a9 9 0 019 9"></path></svg>',
      },
    };

    const config = configs[type] || configs.info;
    els.statusBanner.className = config.modifier
      ? `status-banner ${config.modifier}`
      : 'status-banner';
    els.statusIcon.innerHTML = config.icon;
    els.statusTitle.textContent = title;
    els.statusDetail.textContent = detail || '';
    els.statusBanner.classList.remove('hidden');
  }

  els.dismissStatusBtn.addEventListener('click', () => {
    els.statusBanner.classList.add('hidden');
  });

  // -------------------------------------------------------------------------
  // Binary & String Utilities
  // -------------------------------------------------------------------------
  function bytesToLatin1(bytes) {
    const CHUNK_SIZE = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK_SIZE)));
    }
    return chunks.join('');
  }

  function latin1ToBytes(str) {
    const len = str.length;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = str.charCodeAt(i) & 0xff;
    }
    return out;
  }

  function decodeBase64ToBytes(b64Str) {
    let cleaned = b64Str.replace(/[\r\n\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
    cleaned = cleaned.replace(/[^A-Za-z0-9+/=]/g, '');
    if (!cleaned) return new Uint8Array(0);

    const remainder = cleaned.length % 4;
    if (remainder === 2) cleaned += '==';
    else if (remainder === 3) cleaned += '=';
    else if (remainder === 1) cleaned = cleaned.slice(0, -1);

    try {
      const binaryStr = atob(cleaned);
      return latin1ToBytes(binaryStr);
    } catch (_) {
      const bytes = [];
      for (let i = 0; i < cleaned.length; i += 4) {
        const block = cleaned.slice(i, i + 4);
        try {
          const bin = atob(block);
          for (let j = 0; j < bin.length; j++) bytes.push(bin.charCodeAt(j));
        } catch (__) {
          // Skip invalid 4-char quantum
        }
      }
      return new Uint8Array(bytes);
    }
  }

  function decodeQuotedPrintableToBytes(qpStr) {
    const unfolded = qpStr.replace(/=[ \t]*\r?\n/g, '');
    const bytes = [];
    for (let i = 0; i < unfolded.length; i++) {
      if (
        unfolded[i] === '=' &&
        i + 2 < unfolded.length &&
        /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))
      ) {
        bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(unfolded.charCodeAt(i) & 0xff);
      }
    }
    return new Uint8Array(bytes);
  }

  function decodeRfc2047(text) {
    if (!text || text.indexOf('=?') === -1) return text;
    return text.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, charset, encoding, payload) => {
      try {
        let bytes;
        if (encoding.toUpperCase() === 'B') {
          bytes = decodeBase64ToBytes(payload);
        } else {
          const qp = payload.replace(/_/g, ' ');
          bytes = decodeQuotedPrintableToBytes(qp);
        }
        const decoder = new TextDecoder(charset.trim(), { fatal: false });
        return decoder.decode(bytes);
      } catch (_) {
        return payload;
      }
    });
  }

  function sniffImageFormat(bytes) {
    if (!bytes || bytes.length < 4) return null;

    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return { ext: 'png', mime: 'image/png', badge: 'PNG' };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return { ext: 'jpg', mime: 'image/jpeg', badge: 'JPG' };
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return { ext: 'gif', mime: 'image/gif', badge: 'GIF' };
    }
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return { ext: 'webp', mime: 'image/webp', badge: 'WEBP' };
    }
    if (bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) {
      return { ext: 'ico', mime: 'image/x-icon', badge: 'ICO' };
    }
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return { ext: 'bmp', mime: 'image/bmp', badge: 'BMP' };
    }
    if (
      bytes.length >= 12 &&
      bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
      bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69 && bytes[11] === 0x66
    ) {
      return { ext: 'avif', mime: 'image/avif', badge: 'AVIF' };
    }

    const head = bytesToLatin1(bytes.subarray(0, Math.min(bytes.length, 512))).trimStart();
    if (/^(\xef\xbb\xbf)?(<svg[\s>]|<\?xml[^>]*>[\s\S]*?<svg[\s>])/i.test(head)) {
      return { ext: 'svg', mime: 'image/svg+xml', badge: 'SVG' };
    }

    return null;
  }

  // -------------------------------------------------------------------------
  // Pure Client-Side MIME Multipart Parser
  // -------------------------------------------------------------------------
  function parseMimeHeaders(rawHeaderBlock) {
    const unfolded = rawHeaderBlock.replace(/\r?\n[ \t]+/g, ' ');
    const lines = unfolded.split(/\r?\n/);
    const headers = {};

    for (const line of lines) {
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim();
      if (!(key in headers)) {
        headers[key] = val;
      }
    }
    return headers;
  }

  function extractHeaderParam(headerValue, paramName) {
    if (!headerValue) return null;

    const extRegex = new RegExp(`(?:^|;)\\s*${paramName}\\*\\s*=\\s*([^;]+)`, 'i');
    const extMatch = headerValue.match(extRegex);
    if (extMatch) {
      const raw = extMatch[1].trim().replace(/^["']|["']$/g, '');
      const parts = raw.split("''");
      const encoded = parts.length === 2 ? parts[1] : raw;
      try {
        return decodeURIComponent(encoded);
      } catch (_) {
        return encoded;
      }
    }

    const stdRegex = new RegExp(`(?:^|;)\\s*${paramName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^;\\s]+))`, 'i');
    const stdMatch = headerValue.match(stdRegex);
    if (stdMatch) {
      const val = stdMatch[1] ?? stdMatch[2] ?? stdMatch[3] ?? '';
      return decodeRfc2047(val.trim());
    }

    return null;
  }

  function deriveCleanFilename(headers, fallbackBase, ext) {
    let candidate =
      extractHeaderParam(headers['content-disposition'], 'filename') ||
      extractHeaderParam(headers['content-type'], 'name');

    if (!candidate && headers['content-location']) {
      const loc = decodeRfc2047(headers['content-location'].trim().replace(/^<|>$/g, ''));
      try {
        const withoutQuery = loc.split(/[?#]/)[0];
        const segments = withoutQuery.split('/').filter(Boolean);
        if (segments.length > 0) {
          candidate = decodeURIComponent(segments[segments.length - 1]);
        }
      } catch (_) {
        const parts = loc.split(/[?#]/)[0].split('/').filter(Boolean);
        if (parts.length > 0) candidate = parts[parts.length - 1];
      }
    }

    if (!candidate && headers['content-id']) {
      const cid = headers['content-id'].trim().replace(/^<|>$/g, '');
      const localPart = cid.split('@')[0];
      if (localPart && localPart.length <= 64) {
        candidate = localPart;
      }
    }

    if (candidate) {
      candidate = candidate
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .replace(/^\.+/, '')
        .trim();
    }

    if (!candidate || candidate === '.' || candidate === '..') {
      candidate = `${fallbackBase}.${ext}`;
    }

    const dotIdx = candidate.lastIndexOf('.');
    if (dotIdx > 0) {
      const existingExt = candidate.slice(dotIdx + 1).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(existingExt)) {
        candidate = `${candidate}.${ext}`;
      }
    } else {
      candidate = `${candidate}.${ext}`;
    }

    return candidate;
  }

  function splitMultipartRanges(bodyLatin1, boundary) {
    const ranges = [];
    const marker = '--' + boundary;
    let searchPos = 0;

    let firstIdx = -1;
    if (bodyLatin1.startsWith(marker)) {
      firstIdx = 0;
    } else {
      const nlCr = bodyLatin1.indexOf('\r\n' + marker);
      const nlLf = bodyLatin1.indexOf('\n' + marker);
      if (nlCr !== -1 && (nlLf === -1 || nlCr <= nlLf)) {
        firstIdx = nlCr + 2;
      } else if (nlLf !== -1) {
        firstIdx = nlLf + 1;
      }
    }

    if (firstIdx === -1) return ranges;

    const lineEnd = bodyLatin1.indexOf('\n', firstIdx);
    if (lineEnd === -1) return ranges;
    searchPos = lineEnd + 1;

    while (searchPos < bodyLatin1.length) {
      const nextNl = bodyLatin1.indexOf('\n' + marker, searchPos);
      if (nextNl === -1) {
        if (searchPos < bodyLatin1.length) {
          ranges.push({ start: searchPos, end: bodyLatin1.length });
        }
        break;
      }

      let partEnd = nextNl;
      if (partEnd > searchPos && bodyLatin1[partEnd - 1] === '\r') {
        partEnd -= 1;
      }

      if (partEnd > searchPos) {
        ranges.push({ start: searchPos, end: partEnd });
      }

      const afterMarkerPos = nextNl + 1 + marker.length;
      if (bodyLatin1.startsWith('--', afterMarkerPos)) {
        break;
      }

      const nextLineEnd = bodyLatin1.indexOf('\n', afterMarkerPos);
      if (nextLineEnd === -1) break;
      searchPos = nextLineEnd + 1;
    }

    return ranges;
  }

  function extractInlineDataUris(textContent, archiveBaseName, startCounter) {
    const results = [];
    const dataUriRegex = /data:image\/([a-zA-Z0-9.+-]+)((?:;[a-zA-Z0-9._=-]+)*),([A-Za-z0-9+/=_%.,!~*'()-]+)/gi;
    let match;
    let counter = startCounter;

    while ((match = dataUriRegex.exec(textContent)) !== null) {
      const subtype = match[1].toLowerCase();
      const params = (match[2] || '').toLowerCase();
      const rawPayload = match[3];

      if (!rawPayload || rawPayload.length < 8) continue;

      let bytes;
      if (params.includes(';base64')) {
        bytes = decodeBase64ToBytes(rawPayload);
      } else {
        try {
          const decodedStr = decodeURIComponent(rawPayload);
          bytes = new TextEncoder().encode(decodedStr);
        } catch (_) {
          bytes = new TextEncoder().encode(rawPayload);
        }
      }

      if (!bytes || bytes.length === 0) continue;

      const declaredMime = `image/${subtype}`;
      const sniffed = sniffImageFormat(bytes);
      const ext = sniffed ? sniffed.ext : (MIME_TO_EXT[declaredMime] || subtype.replace(/[^a-z0-9]/g, '') || 'png');
      const mime = sniffed ? sniffed.mime : declaredMime;
      const badge = sniffed ? sniffed.badge : ext.toUpperCase();

      const paddedIndex = String(counter++).padStart(2, '0');
      const filename = `${archiveBaseName}-inline-${paddedIndex}.${ext}`;

      results.push({
        bytes,
        mime,
        ext,
        badge,
        filename,
        sourceType: 'inline',
        contentLocation: 'Inline HTML/CSS data: URI',
      });
    }

    return results;
  }

  function parseMimeEntity(rawBytes, archiveBaseName, counterState) {
    const extracted = [];
    const rawLatin1 = bytesToLatin1(rawBytes);

    let sepIndex = rawLatin1.indexOf('\r\n\r\n');
    let sepLength = 4;
    const lfSepIndex = rawLatin1.indexOf('\n\n');
    if (lfSepIndex !== -1 && (sepIndex === -1 || lfSepIndex < sepIndex)) {
      sepIndex = lfSepIndex;
      sepLength = 2;
    }

    if (sepIndex === -1) return extracted;

    const headerText = rawLatin1.slice(0, sepIndex);
    const bodyStartOffset = sepIndex + sepLength;
    const headers = parseMimeHeaders(headerText);

    const contentTypeRaw = headers['content-type'] || '';
    const mimeType = contentTypeRaw.split(';')[0].trim().toLowerCase();
    const transferEncoding = (headers['content-transfer-encoding'] || '7bit').trim().toLowerCase();

    let boundary = extractHeaderParam(contentTypeRaw, 'boundary');

    if (!boundary && (mimeType.startsWith('multipart/') || !mimeType)) {
      const bodyPreview = rawLatin1.slice(bodyStartOffset, bodyStartOffset + 4096);
      const boundaryMatch = bodyPreview.match(/(?:^|\r?\n)--([^\r\n]{4,120})\r?\nContent-/i);
      if (boundaryMatch) {
        boundary = boundaryMatch[1];
      }
    }

    if (boundary) {
      const bodyLatin1 = rawLatin1.slice(bodyStartOffset);
      const partRanges = splitMultipartRanges(bodyLatin1, boundary);

      for (const range of partRanges) {
        const subBytes = rawBytes.subarray(bodyStartOffset + range.start, bodyStartOffset + range.end);
        const subItems = parseMimeEntity(subBytes, archiveBaseName, counterState);
        extracted.push(...subItems);
      }
      return extracted;
    }

    const bodyRawBytes = rawBytes.subarray(bodyStartOffset);
    const bodyRawLatin1 = rawLatin1.slice(bodyStartOffset);

    function decodeLeafPayload() {
      if (transferEncoding === 'base64') {
        return decodeBase64ToBytes(bodyRawLatin1);
      }
      if (transferEncoding === 'quoted-printable') {
        return decodeQuotedPrintableToBytes(bodyRawLatin1);
      }
      return new Uint8Array(bodyRawBytes);
    }

    if (mimeType === 'text/html' || mimeType === 'application/xhtml+xml' || mimeType === 'text/css') {
      const decodedBytes = decodeLeafPayload();
      const charset = extractHeaderParam(contentTypeRaw, 'charset') || 'utf-8';
      let textContent;
      try {
        textContent = new TextDecoder(charset, { fatal: false }).decode(decodedBytes);
      } catch (_) {
        textContent = new TextDecoder('utf-8', { fatal: false }).decode(decodedBytes);
      }
      const inlineImages = extractInlineDataUris(textContent, archiveBaseName, counterState.inlineCount);
      counterState.inlineCount += inlineImages.length;
      extracted.push(...inlineImages);
      return extracted;
    }

    const isExplicitImage = mimeType.startsWith('image/');
    const tentativeName =
      extractHeaderParam(headers['content-disposition'], 'filename') ||
      extractHeaderParam(headers['content-type'], 'name') ||
      (headers['content-location'] || '').split(/[?#]/)[0];
    const tentativeExt = tentativeName.includes('.')
      ? tentativeName.split('.').pop().toLowerCase()
      : '';
    const isOctetImage =
      (mimeType === 'application/octet-stream' || mimeType === 'binary/octet-stream' || !mimeType) &&
      IMAGE_EXTENSIONS.has(tentativeExt);

    if (isExplicitImage || isOctetImage) {
      const decodedBytes = decodeLeafPayload();
      if (!decodedBytes || decodedBytes.length === 0) return extracted;

      const sniffed = sniffImageFormat(decodedBytes);
      const ext = sniffed
        ? sniffed.ext
        : MIME_TO_EXT[mimeType] || (IMAGE_EXTENSIONS.has(tentativeExt) ? tentativeExt : 'png');
      const finalMime = sniffed
        ? sniffed.mime
        : isExplicitImage
          ? mimeType
          : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
      const badge = sniffed ? sniffed.badge : ext.toUpperCase();

      const paddedIdx = String(counterState.mimeCount++).padStart(2, '0');
      const filename = deriveCleanFilename(headers, `${archiveBaseName}-img-${paddedIdx}`, ext);

      extracted.push({
        bytes: decodedBytes,
        mime: finalMime,
        ext,
        badge,
        filename,
        sourceType: 'mime',
        contentLocation: headers['content-location'] || headers['content-id'] || 'MIME attachment',
      });
    }

    return extracted;
  }

  // -------------------------------------------------------------------------
  // Zero-Dependency Client-Side PKZIP & CRC-32 Builder
  // -------------------------------------------------------------------------
  const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function computeCrc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function getDosDateTime(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    const dosTime =
      ((date.getHours() & 0x1f) << 11) |
      ((date.getMinutes() & 0x3f) << 5) |
      ((Math.floor(date.getSeconds() / 2)) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((date.getMonth() + 1) & 0x0f) << 5) |
      (date.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  function buildZipBlob(entries) {
    const textEncoder = new TextEncoder();
    const { dosTime, dosDate } = getDosDateTime();
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = textEncoder.encode(entry.filename);
      const dataBytes = entry.bytes;
      const crc = computeCrc32(dataBytes);
      const size = dataBytes.length;

      // 1. Local File Header (30 bytes + filename)
      const localHeader = new ArrayBuffer(30 + nameBytes.length);
      const localView = new DataView(localHeader);
      const localU8 = new Uint8Array(localHeader);

      localView.setUint32(0, 0x04034b50, true);
      localView.setUint16(4, 20, true);
      localView.setUint16(6, 0x0800, true);
      localView.setUint16(8, 0, true);
      localView.setUint16(10, dosTime, true);
      localView.setUint16(12, dosDate, true);
      localView.setUint32(14, crc, true);
      localView.setUint32(18, size, true);
      localView.setUint32(22, size, true);
      localView.setUint16(26, nameBytes.length, true);
      localView.setUint16(28, 0, true);
      localU8.set(nameBytes, 30);

      localChunks.push(localU8, dataBytes);

      // 2. Central Directory File Header (46 bytes + filename)
      const centralHeader = new ArrayBuffer(46 + nameBytes.length);
      const centralView = new DataView(centralHeader);
      const centralU8 = new Uint8Array(centralHeader);

      centralView.setUint32(0, 0x02014b50, true);
      centralView.setUint16(4, 20, true);
      centralView.setUint16(6, 20, true);
      centralView.setUint16(8, 0x0800, true);
      centralView.setUint16(10, 0, true);
      centralView.setUint16(12, dosTime, true);
      centralView.setUint16(14, dosDate, true);
      centralView.setUint32(16, crc, true);
      centralView.setUint32(20, size, true);
      centralView.setUint32(24, size, true);
      centralView.setUint16(28, nameBytes.length, true);
      centralView.setUint16(30, 0, true);
      centralView.setUint16(32, 0, true);
      centralView.setUint16(34, 0, true);
      centralView.setUint16(36, 0, true);
      centralView.setUint32(38, 0, true);
      centralView.setUint32(42, offset, true);
      centralU8.set(nameBytes, 46);

      centralChunks.push(centralU8);
      offset += localU8.length + size;
    }

    const centralDirStart = offset;
    let centralDirSize = 0;
    for (const c of centralChunks) {
      centralDirSize += c.length;
    }

    // 3. End of Central Directory Record (22 bytes)
    const eocd = new ArrayBuffer(22);
    const eocdView = new DataView(eocd);
    eocdView.setUint32(0, 0x06054b50, true);
    eocdView.setUint16(4, 0, true);
    eocdView.setUint16(6, 0, true);
    eocdView.setUint16(8, entries.length, true);
    eocdView.setUint16(10, entries.length, true);
    eocdView.setUint32(12, centralDirSize, true);
    eocdView.setUint32(16, centralDirStart, true);
    eocdView.setUint16(20, 0, true);

    return new Blob([...localChunks, ...centralChunks, new Uint8Array(eocd)], {
      type: 'application/zip',
    });
  }

  // -------------------------------------------------------------------------
  // Formatting & Download Helpers
  // -------------------------------------------------------------------------
  function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    const val = bytes / Math.pow(k, i);
    return `${val >= 100 || i === 0 ? Math.round(val) : val.toFixed(1)} ${sizes[i]}`;
  }

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function getDeduplicatedEntries(items) {
    const used = new Map();
    return items.map((item) => {
      let cleanName = (item.filename || 'image.png')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .trim();
      if (!cleanName) cleanName = `image.${item.ext || 'png'}`;

      const key = cleanName.toLowerCase();
      if (!used.has(key)) {
        used.set(key, 1);
        return { filename: cleanName, bytes: item.bytes };
      }

      const count = used.get(key) + 1;
      used.set(key, count);
      const dotIdx = cleanName.lastIndexOf('.');
      const uniqueName =
        dotIdx > 0
          ? `${cleanName.slice(0, dotIdx)} (${count})${cleanName.slice(dotIdx)}`
          : `${cleanName} (${count})`;
      return { filename: uniqueName, bytes: item.bytes };
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // -------------------------------------------------------------------------
  // File Ingestion & Image Dimension Probing
  // -------------------------------------------------------------------------
  let nextImageUid = 1;
  let nextArchiveUid = 1;

  function probeImageDimensions(imageItem) {
    const probeImg = new Image();
    probeImg.onload = () => {
      imageItem.width = probeImg.naturalWidth || null;
      imageItem.height = probeImg.naturalHeight || null;
      const dimEl = document.getElementById(`dim-${imageItem.id}`);
      if (dimEl) {
        dimEl.textContent =
          imageItem.width && imageItem.height
            ? `${imageItem.width} × ${imageItem.height}`
            : imageItem.badge === 'SVG'
              ? 'Vector SVG'
              : 'Unknown';
      }
    };
    probeImg.onerror = () => {
      const dimEl = document.getElementById(`dim-${imageItem.id}`);
      if (dimEl) {
        dimEl.textContent = imageItem.badge === 'SVG' ? 'Vector SVG' : 'Raw binary';
      }
    };
    probeImg.src = imageItem.objectUrl;
  }

  async function processUploadedFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    showStatus(
      'info',
      'Parsing web archives...',
      `Reading ${files.length} file${files.length > 1 ? 's' : ''} locally in your browser.`
    );

    let newlyExtractedCount = 0;
    let processedArchives = 0;
    const warnings = [];

    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        const rawBytes = new Uint8Array(buffer);
        const archiveBaseName = file.name.replace(/\.[^.]+$/, '') || 'archive';
        const counterState = { mimeCount: 1, inlineCount: 1 };

        const rawParts = parseMimeEntity(rawBytes, archiveBaseName, counterState);
        const archiveId = `arch-${nextArchiveUid++}`;

        const enrichedImages = rawParts.map((part) => {
          const blob = new Blob([part.bytes], { type: part.mime });
          const objectUrl = URL.createObjectURL(blob);
          const isTiny = part.bytes.length < TINY_THRESHOLD_BYTES;

          const item = {
            id: `img-${nextImageUid++}`,
            archiveId,
            archiveName: file.name,
            bytes: part.bytes,
            size: part.bytes.length,
            mime: part.mime,
            ext: part.ext,
            badge: part.badge,
            filename: part.filename,
            sourceType: part.sourceType,
            contentLocation: part.contentLocation,
            objectUrl,
            width: null,
            height: null,
            isTiny,
            selected: true,
          };

          probeImageDimensions(item);
          return item;
        });

        state.archives.push({
          id: archiveId,
          name: file.name,
          imageCount: enrichedImages.length,
        });
        state.images.push(...enrichedImages);

        newlyExtractedCount += enrichedImages.length;
        processedArchives += 1;

        if (enrichedImages.length === 0) {
          warnings.push(`No images found in "${file.name}".`);
        }
      } catch (err) {
        warnings.push(`Failed to parse "${file.name}": ${err.message}`);
      }
    }

    renderAll();

    if (newlyExtractedCount > 0) {
      const tinyHidden = state.skipTiny
        ? state.images.filter((i) => i.isTiny).length
        : 0;
      const detailParts = [
        `Extracted ${newlyExtractedCount} image${newlyExtractedCount !== 1 ? 's' : ''} from ${processedArchives} archive${processedArchives !== 1 ? 's' : ''}.`,
      ];
      if (tinyHidden > 0) {
        detailParts.push(`${tinyHidden} tiny pixel${tinyHidden !== 1 ? 's' : ''} (< 1 KB) currently hidden by filter.`);
      }
      if (warnings.length > 0) {
        detailParts.push(warnings.join(' '));
      }
      showStatus('success', 'Extraction Complete', detailParts.join(' '));
    } else {
      showStatus(
        'warning',
        'No Images Extracted',
        warnings.join(' ') || 'The selected file(s) did not contain recognisable MIME image parts or inline data URIs.'
      );
    }
  }

  // -------------------------------------------------------------------------
  // Filtering & Rendering Logic
  // -------------------------------------------------------------------------
  function getVisibleImages() {
    return state.images.filter((img) => {
      if (!state.includeInline && img.sourceType === 'inline') return false;
      if (state.skipTiny && img.isTiny) return false;
      if (state.activeFormat !== 'ALL' && img.badge !== state.activeFormat) return false;
      return true;
    });
  }

  function renderLoadedArchives() {
    if (state.archives.length === 0) {
      els.loadedFilesBar.classList.add('hidden');
      return;
    }
    els.loadedFilesBar.classList.remove('hidden');
    els.loadedFileChips.innerHTML = '';

    for (const arch of state.archives) {
      const chip = document.createElement('span');
      chip.className = 'archive-chip';
      chip.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
        <span class="archive-chip-name" title="${escapeHtml(arch.name)}">${escapeHtml(arch.name)}</span>
        <span class="archive-chip-count">(${arch.imageCount})</span>
      `;
      els.loadedFileChips.appendChild(chip);
    }
  }

  function renderFormatPills() {
    const baseItems = state.images.filter((img) => {
      if (!state.includeInline && img.sourceType === 'inline') return false;
      if (state.skipTiny && img.isTiny) return false;
      return true;
    });

    const counts = new Map();
    for (const item of baseItems) {
      counts.set(item.badge, (counts.get(item.badge) || 0) + 1);
    }

    if (state.activeFormat !== 'ALL' && !counts.has(state.activeFormat)) {
      state.activeFormat = 'ALL';
    }

    const formats = ['ALL', ...Array.from(counts.keys()).sort()];
    els.formatFilterPills.innerHTML = '';

    for (const fmt of formats) {
      const isActive = state.activeFormat === fmt;
      const count = fmt === 'ALL' ? baseItems.length : counts.get(fmt);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isActive ? 'format-pill is-active' : 'format-pill';
      btn.textContent = fmt === 'ALL' ? `All (${count})` : `${fmt} (${count})`;
      btn.addEventListener('click', () => {
        state.activeFormat = fmt;
        renderAll();
      });
      els.formatFilterPills.appendChild(btn);
    }
  }

  function updateSelectionCounters() {
    const visible = getVisibleImages();
    const selectedVisible = visible.filter((img) => img.selected);
    const totalSelectedBytes = selectedVisible.reduce((sum, img) => sum + img.size, 0);

    els.selectionSummary.textContent = `${selectedVisible.length} of ${visible.length} shown selected`;
    els.downloadZipBtn.disabled = selectedVisible.length === 0;
    els.downloadZipBtnText.textContent =
      selectedVisible.length > 0
        ? `Download ZIP (${selectedVisible.length} • ${formatBytes(totalSelectedBytes)})`
        : 'Download ZIP (0)';
  }

  function renderGallery() {
    const hasAnyImages = state.images.length > 0;
    if (!hasAnyImages) {
      els.controlsSection.classList.add('hidden');
      els.gallerySection.classList.add('hidden');
      return;
    }

    els.controlsSection.classList.remove('hidden');
    els.gallerySection.classList.remove('hidden');

    const inlineTotal = state.images.filter((img) => img.sourceType === 'inline').length;
    const tinyTotal = state.images.filter((img) => img.isTiny).length;
    els.inlineCountBadge.textContent = String(inlineTotal);
    els.tinyCountBadge.textContent = String(tinyTotal);

    renderFormatPills();

    const visible = getVisibleImages();
    els.galleryGrid.innerHTML = '';

    if (visible.length === 0) {
      els.galleryGrid.classList.add('hidden');
      els.emptyFilterState.classList.remove('hidden');
      updateSelectionCounters();
      return;
    }

    els.galleryGrid.classList.remove('hidden');
    els.emptyFilterState.classList.add('hidden');

    const fragment = document.createDocumentFragment();

    for (const img of visible) {
      const card = document.createElement('article');
      card.className = img.selected ? 'image-card is-selected' : 'image-card';

      const dimText =
        img.width && img.height
          ? `${img.width} × ${img.height}`
          : img.badge === 'SVG'
            ? 'Vector SVG'
            : 'Loading…';

      card.innerHTML = `
        <div class="card-preview checkerboard">
          <img
            src="${img.objectUrl}"
            alt="${escapeHtml(img.filename)}"
            loading="lazy"
            data-action="preview"
          />

          <label class="card-select-box" title="Include in ZIP export">
            <input
              type="checkbox"
              ${img.selected ? 'checked' : ''}
              data-action="toggle-select"
              aria-label="Select ${escapeHtml(img.filename)}"
            />
          </label>

          <div class="card-badges">
            ${img.sourceType === 'inline' ? '<span class="badge-uri">URI</span>' : ''}
            <span class="badge-format">${escapeHtml(img.badge)}</span>
          </div>

          <button
            type="button"
            data-action="preview"
            aria-label="Inspect full image"
            class="card-zoom-btn"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0zM10 7v3m0 0v3m0-3h3m-3 0H7" />
            </svg>
          </button>
        </div>

        <div class="card-body">
          <div>
            <input
              type="text"
              value="${escapeHtml(img.filename)}"
              aria-label="Edit filename"
              title="Click to rename file"
              data-action="rename"
              class="rename-input"
            />
            <div class="card-meta">
              <span id="dim-${img.id}">${dimText}</span>
              <span class="card-meta-size">${formatBytes(img.size)}</span>
            </div>
          </div>

          <div class="card-footer">
            <span class="card-archive-name" title="${escapeHtml(img.archiveName)}">
              ${escapeHtml(img.archiveName)}
            </span>
            <button
              type="button"
              data-action="download-single"
              class="btn btn-soft btn-xs"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              Save
            </button>
          </div>
        </div>
      `;

      const checkbox = card.querySelector('[data-action="toggle-select"]');
      checkbox.addEventListener('change', (e) => {
        img.selected = e.target.checked;
        card.classList.toggle('is-selected', img.selected);
        updateSelectionCounters();
      });

      const renameInput = card.querySelector('[data-action="rename"]');
      renameInput.addEventListener('input', (e) => {
        img.filename = e.target.value;
      });
      renameInput.addEventListener('blur', (e) => {
        const trimmed = e.target.value.trim();
        if (!trimmed) {
          img.filename = `image.${img.ext}`;
          e.target.value = img.filename;
        } else {
          img.filename = trimmed;
        }
      });

      const singleDlBtn = card.querySelector('[data-action="download-single"]');
      singleDlBtn.addEventListener('click', () => {
        const blob = new Blob([img.bytes], { type: img.mime });
        const safeName = (img.filename || `image.${img.ext}`).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
        triggerBlobDownload(blob, safeName);
      });

      card.querySelectorAll('[data-action="preview"]').forEach((el) => {
        el.addEventListener('click', () => openLightbox(img));
      });

      fragment.appendChild(card);
    }

    els.galleryGrid.appendChild(fragment);
    updateSelectionCounters();
  }

  function renderAll() {
    renderLoadedArchives();
    renderGallery();
  }

  // -------------------------------------------------------------------------
  // Lightbox Modal Controls
  // -------------------------------------------------------------------------
  function openLightbox(img) {
    state.lightboxImageId = img.id;
    els.lightboxTitle.textContent = img.filename;
    const dimStr = img.width && img.height ? `${img.width} × ${img.height} px • ` : '';
    els.lightboxMeta.textContent = `${dimStr}${img.badge} • ${formatBytes(img.size)} • From ${img.archiveName}`;
    els.lightboxImage.src = img.objectUrl;
    els.lightboxModal.classList.remove('hidden');
  }

  function closeLightbox() {
    els.lightboxModal.classList.add('hidden');
    els.lightboxImage.src = '';
    state.lightboxImageId = null;
  }

  els.closeLightboxBtn.addEventListener('click', closeLightbox);
  els.lightboxModal.addEventListener('click', (e) => {
    if (e.target === els.lightboxModal) closeLightbox();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.lightboxModal.classList.contains('hidden')) {
      closeLightbox();
    }
  });

  els.lightboxDownloadBtn.addEventListener('click', () => {
    const img = state.images.find((i) => i.id === state.lightboxImageId);
    if (!img) return;
    const blob = new Blob([img.bytes], { type: img.mime });
    const safeName = (img.filename || `image.${img.ext}`).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    triggerBlobDownload(blob, safeName);
  });

  // -------------------------------------------------------------------------
  // Filter, Selection, Clear, and ZIP Export Event Listeners
  // -------------------------------------------------------------------------
  els.includeInlineCheckbox.addEventListener('change', (e) => {
    state.includeInline = e.target.checked;
    renderGallery();
  });

  els.skipTinyCheckbox.addEventListener('change', (e) => {
    state.skipTiny = e.target.checked;
    renderGallery();
  });

  els.resetFiltersBtn.addEventListener('click', () => {
    state.includeInline = true;
    state.skipTiny = false;
    state.activeFormat = 'ALL';
    els.includeInlineCheckbox.checked = true;
    els.skipTinyCheckbox.checked = false;
    renderGallery();
  });

  els.selectAllBtn.addEventListener('click', () => {
    const visible = getVisibleImages();
    for (const img of visible) img.selected = true;
    renderGallery();
  });

  els.deselectAllBtn.addEventListener('click', () => {
    const visible = getVisibleImages();
    for (const img of visible) img.selected = false;
    renderGallery();
  });

  els.clearAllBtn.addEventListener('click', () => {
    for (const img of state.images) {
      if (img.objectUrl) URL.revokeObjectURL(img.objectUrl);
    }
    state.archives = [];
    state.images = [];
    state.activeFormat = 'ALL';
    els.fileInput.value = '';
    els.statusBanner.classList.add('hidden');
    renderAll();
  });

  els.downloadZipBtn.addEventListener('click', () => {
    const visible = getVisibleImages();
    const selected = visible.filter((img) => img.selected);
    if (selected.length === 0) return;

    try {
      const entries = getDeduplicatedEntries(selected);
      const zipBlob = buildZipBlob(entries);

      const zipBaseName =
        state.archives.length === 1
          ? state.archives[0].name.replace(/\.[^.]+$/, '') + '-images'
          : `mht-extracted-images-${new Date().toISOString().slice(0, 10)}`;

      triggerBlobDownload(zipBlob, `${zipBaseName}.zip`);

      showStatus(
        'success',
        'ZIP Archive Ready',
        `Packaged ${entries.length} image${entries.length !== 1 ? 's' : ''} (${formatBytes(zipBlob.size)}) into "${zipBaseName}.zip".`
      );
    } catch (err) {
      showStatus(
        'error',
        'ZIP Generation Failed',
        err.message || 'An unexpected error occurred while creating the ZIP file.'
      );
    }
  });

  // -------------------------------------------------------------------------
  // Drag-and-Drop & File Input Handlers
  // -------------------------------------------------------------------------
  els.dropZone.addEventListener('click', (e) => {
    if (e.target.closest('#loadSampleBtn')) return;
    els.fileInput.click();
  });

  els.dropZone.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('#loadSampleBtn')) {
      e.preventDefault();
      els.fileInput.click();
    }
  });

  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      processUploadedFiles(e.target.files);
      e.target.value = '';
    }
  });

  ['dragenter', 'dragover'].forEach((evtName) => {
    els.dropZone.addEventListener(evtName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropZone.classList.add('is-dragover');
    });
  });

  ['dragleave', 'drop'].forEach((evtName) => {
    els.dropZone.addEventListener(evtName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropZone.classList.remove('is-dragover');
    });
  });

  els.dropZone.addEventListener('drop', (e) => {
    const droppedFiles = e.dataTransfer && e.dataTransfer.files;
    if (droppedFiles && droppedFiles.length > 0) {
      processUploadedFiles(droppedFiles);
    }
  });

  // -------------------------------------------------------------------------
  // Built-In Sample MHTML Generator (For Instant Testing)
  // -------------------------------------------------------------------------
  els.loadSampleBtn.addEventListener('click', async (e) => {
    e.stopPropagation();

    const canvas1 = document.createElement('canvas');
    canvas1.width = 320;
    canvas1.height = 200;
    const ctx1 = canvas1.getContext('2d');
    const grad1 = ctx1.createLinearGradient(0, 0, 320, 200);
    grad1.addColorStop(0, '#0f766e');
    grad1.addColorStop(1, '#14b8a6');
    ctx1.fillStyle = grad1;
    ctx1.fillRect(0, 0, 320, 200);
    ctx1.fillStyle = 'rgba(255,255,255,0.18)';
    ctx1.beginPath();
    ctx1.arc(260, 55, 65, 0, Math.PI * 2);
    ctx1.fill();
    ctx1.fillStyle = '#ffffff';
    ctx1.font = 'bold 20px system-ui, sans-serif';
    ctx1.fillText('Hero Banner Asset', 24, 105);
    ctx1.font = '13px system-ui, sans-serif';
    ctx1.fillStyle = '#ccfbf1';
    ctx1.fillText('MIME image/png • Base64 Encoded', 24, 130);
    const pngBase64 = canvas1.toDataURL('image/png').split(',')[1].replace(/(.{76})/g, '$1\r\n');

    const canvas2 = document.createElement('canvas');
    canvas2.width = 240;
    canvas2.height = 180;
    const ctx2 = canvas2.getContext('2d');
    ctx2.fillStyle = '#1e293b';
    ctx2.fillRect(0, 0, 240, 180);
    const bars = [65, 115, 85, 135, 105];
    bars.forEach((h, idx) => {
      ctx2.fillStyle = idx % 2 === 0 ? '#5eead4' : '#2dd4bf';
      ctx2.fillRect(28 + idx * 38, 155 - h, 24, h);
    });
    const jpgBase64 = canvas2.toDataURL('image/jpeg', 0.9).split(',')[1].replace(/(.{76})/g, '$1\r\n');

    const pixelBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f766e"/>
      <stop offset="100%" stop-color="#0d9488"/>
    </linearGradient>
  </defs>
  <rect width="240" height="160" rx="18" fill="url(#g)"/>
  <circle cx="120" cy="68" r="30" fill="#ccfbf1" opacity="0.9"/>
  <path d="M108 68l8 8 16-16" stroke="#0f766e" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="120" y="126" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="14" font-weight="bold">Vector SVG Badge</text>
  <!-- Realistic SVG asset metadata comment -->
</svg>`;
    const inlineSvgUri = 'data:image/svg+xml;base64,' + btoa(svgContent);

    const boundary = '----MultipartBoundary--SampleArchive2026----';
    const sampleMhtml = [
      'From: <Saved by MHT Image Extractor>',
      'Subject: Sample Web Archive',
      'Date: Sat, 28 Nov 2026 15:00:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: multipart/related;',
      '\ttype="text/html";',
      `\tboundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset="utf-8"',
      'Content-Transfer-Encoding: 8bit',
      'Content-Location: https://example.com/report.html',
      '',
      `<!doctype html><html><body><h1>Sample Archive</h1><img src="${inlineSvgUri}" alt="Badge" /></body></html>`,
      `--${boundary}`,
      'Content-Type: image/png',
      'Content-Transfer-Encoding: base64',
      'Content-Location: https://example.com/assets/hero-banner.png',
      '',
      pngBase64,
      `--${boundary}`,
      'Content-Type: application/octet-stream',
      'Content-Disposition: attachment; filename="analytics-chart.jpg"',
      'Content-Transfer-Encoding: base64',
      '',
      jpgBase64,
      `--${boundary}`,
      'Content-Type: image/png',
      'Content-Transfer-Encoding: base64',
      'Content-Location: https://example.com/pixel/tracker-1x1.png',
      '',
      pixelBase64,
      `--${boundary}--`,
      '',
    ].join('\r\n');

    const sampleFile = new File([sampleMhtml], 'sample-web-archive.mhtml', {
      type: 'multipart/related',
    });
    await processUploadedFiles([sampleFile]);
  });
});
