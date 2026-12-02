/**
 * Short-lived, per-file tokens for <video src> and download links.
 *
 * A <video> element cannot send an Authorization header, so the page first asks
 * GET /api/videos/:fileId/stream-token (which is protected like any other file
 * route: login, or a valid share link) and then plays
 * /api/videos/:fileId/stream?t=<token>.
 *
 * The token is only valid for that one file and for a few hours, so a copied
 * link cannot be used to browse the rest of the drive, and it cannot be used as
 * a login token (it has no user id, and login tokens have no "use" claim).
 */
const jwt = require('jsonwebtoken');

const STREAM_TOKEN_TTL_SECONDS = 12 * 60 * 60;

const signStreamToken = (fileId) =>
    jwt.sign({ use: 'stream', fid: Number(fileId) }, process.env.JWT_SECRET, {
        expiresIn: STREAM_TOKEN_TTL_SECONDS,
    });

const requireStreamToken = (req, res, next) => {
    const token = req.query.t;
    if (typeof token !== 'string' || token === '') {
        return res.status(401).json({ error: 'Missing stream token' });
    }
    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        if (payload.use !== 'stream' || String(payload.fid) !== String(req.params.fileId)) {
            throw new Error('token is for another file');
        }
        return next();
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired stream token' });
    }
};

module.exports = { signStreamToken, requireStreamToken, STREAM_TOKEN_TTL_SECONDS };
