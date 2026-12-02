const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream');
const mime = require('mime-types');
const File = require('../models/File');
const { parseRange, UNSATISFIABLE } = require('../utils/range');
const { signStreamToken, STREAM_TOKEN_TTL_SECONDS } = require('../middleware/streamToken');

const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');

// "inline; filename=..." that survives accents/emoji in file names (a raw
// non-latin1 header value would make Node throw and kill the request).
const contentDisposition = (type, name) => {
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
    const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
};

const findFile = async (fileId) => {
    if (!/^\d+$/.test(String(fileId))) return null;
    return File.findOne({ where: { id: fileId } });
};

/**
 * Serve a stored file with HTTP range support (seeking in <video>, resumable
 * downloads). `disposition` is "inline" for playback, "attachment" for download.
 */
const serveFile = (disposition) => async (req, res) => {
    try {
        const file = await findFile(req.params.fileId);
        if (!file) return res.status(404).json({ error: 'File not found' });

        const filePath = path.join(UPLOADS_DIR, String(file.folder_id), path.basename(file.name));
        let stat;
        try {
            stat = await fs.promises.stat(filePath);
        } catch (err) {
            return res.status(404).json({ error: 'File not found on disk' });
        }
        if (!stat.isFile()) return res.status(404).json({ error: 'File not found on disk' });

        const size = stat.size;
        const range = parseRange(req.headers.range, size);
        if (range === UNSATISFIABLE) {
            res.writeHead(416, { 'Content-Range': `bytes */${size}` });
            return res.end();
        }

        const headers = {
            'Content-Type': mime.lookup(file.name) || 'application/octet-stream',
            'Content-Disposition': contentDisposition(disposition, file.name),
            'Accept-Ranges': 'bytes',
            'Last-Modified': stat.mtime.toUTCString(),
            'Cache-Control': 'private',
        };

        let status = 200;
        let start = 0;
        let end = size - 1;
        if (range) {
            ({ start, end } = range);
            status = 206;
            headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
        }
        headers['Content-Length'] = size === 0 ? 0 : end - start + 1;

        res.writeHead(status, headers);
        if (req.method === 'HEAD' || size === 0) return res.end();

        // pipeline() closes the file when the viewer seeks away or closes the tab.
        pipeline(fs.createReadStream(filePath, { start, end }), res, (err) => {
            if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
                console.error(`Error streaming file ${file.id}:`, err.message);
            }
        });
    } catch (error) {
        console.error('Error serving file:', error);
        if (!res.headersSent) res.status(500).json({ error: 'Error serving file' });
        else res.destroy();
    }
};

exports.getVideo = serveFile('inline');
exports.downloadVideo = serveFile('attachment');

// Hand out a short-lived token for one file (route is behind login / share-link auth).
exports.issueStreamToken = async (req, res) => {
    try {
        const file = await findFile(req.params.fileId);
        if (!file) return res.status(404).json({ error: 'File not found' });
        res.json({ token: signStreamToken(file.id), expiresIn: STREAM_TOKEN_TTL_SECONDS });
    } catch (error) {
        console.error('Error issuing stream token:', error);
        res.status(500).json({ error: 'Could not issue stream token' });
    }
};
