/**
 * HTTP Range header parsing (RFC 7233), single byte range only.
 *
 * parseRange(header, size) returns:
 *   - null            no usable Range header -> answer 200 with the whole file
 *                     (also used for malformed or multi-range headers, which a
 *                     server is allowed to ignore)
 *   - UNSATISFIABLE   range starts past the end of the file -> answer 416
 *   - { start, end }  inclusive byte offsets, already clamped to the file size
 *
 * Supported forms: "bytes=0-99", "bytes=100-" and "bytes=-500" (last 500 bytes).
 */
const UNSATISFIABLE = 'unsatisfiable';

const parseRange = (header, size) => {
    if (!header) return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
    if (!match) return null;

    const [, first, last] = match;
    if (first === '' && last === '') return null;
    if (size <= 0) return UNSATISFIABLE;

    if (first === '') {
        // Suffix range: the last N bytes.
        const length = Number(last);
        if (length === 0) return UNSATISFIABLE;
        return { start: Math.max(size - length, 0), end: size - 1 };
    }

    const start = Number(first);
    if (last !== '' && Number(last) < start) return null; // invalid -> ignore
    if (start >= size) return UNSATISFIABLE;
    const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
    return { start, end };
};

module.exports = { parseRange, UNSATISFIABLE };
