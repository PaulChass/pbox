/**
 * Video streaming: Range parsing, stream tokens and the /api/videos routes.
 * No database needed: the File model and the login middleware are mocked.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../models/File', () => ({ findOne: jest.fn() }));
jest.mock('../middleware/authenthicateOrIsSharedDrive', () => (req, res, next) => next());

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const File = require('../models/File');
const { parseRange, UNSATISFIABLE } = require('../utils/range');
const { signStreamToken } = require('../middleware/streamToken');
const videoRoutes = require('../routes/video');

const FOLDER_ID = 987654321; // unlikely to clash with a real folder
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', String(FOLDER_ID));
const ACCENTED_NAME = "été d'or (1).mkv";
const CONTENT = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));

const app = express();
app.use('/api/videos', videoRoutes);

beforeAll(() => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, 'clip.mp4'), CONTENT);
    fs.writeFileSync(path.join(UPLOAD_DIR, ACCENTED_NAME), CONTENT);
});

afterAll(() => {
    fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
});

beforeEach(() => {
    File.findOne.mockImplementation(async ({ where }) => {
        if (String(where.id) === '1') return { id: 1, name: 'clip.mp4', folder_id: FOLDER_ID };
        if (String(where.id) === '2') return { id: 2, name: ACCENTED_NAME, folder_id: FOLDER_ID };
        if (String(where.id) === '3') return { id: 3, name: 'gone.mp4', folder_id: FOLDER_ID };
        return null;
    });
});

describe('parseRange', () => {
    test.each([
        ['bytes=0-99', 1000, { start: 0, end: 99 }],
        ['bytes=500-', 1000, { start: 500, end: 999 }],
        ['bytes=-100', 1000, { start: 900, end: 999 }],
        ['bytes=-5000', 1000, { start: 0, end: 999 }], // suffix longer than the file
        ['bytes=900-5000', 1000, { start: 900, end: 999 }], // end clamped
        ['bytes=0-0', 1000, { start: 0, end: 0 }],
    ])('%s on %i bytes', (header, size, expected) => {
        expect(parseRange(header, size)).toEqual(expected);
    });

    test.each([
        ['bytes=1000-', 1000],
        ['bytes=2000-3000', 1000],
        ['bytes=-0', 1000],
        ['bytes=0-10', 0],
    ])('%s on %i bytes is unsatisfiable', (header, size) => {
        expect(parseRange(header, size)).toBe(UNSATISFIABLE);
    });

    test.each([undefined, '', 'bytes=', 'bytes=-', 'bytes=10-5', 'bytes=0-1,5-6', 'items=0-1', 'garbage'])(
        'ignores %p', (header) => {
            expect(parseRange(header, 1000)).toBeNull();
        });
});

describe('stream token', () => {
    test('is required', async () => {
        await request(app).get('/api/videos/1/stream').expect(401);
        await request(app).get('/api/videos/1/downloadVideo').expect(401);
    });

    test('must be for the same file', async () => {
        await request(app).get(`/api/videos/1/stream?t=${signStreamToken(2)}`).expect(401);
    });

    test('a login token or a forged token is rejected', async () => {
        const login = jwt.sign({ id: 19 }, process.env.JWT_SECRET);
        const forged = jwt.sign({ use: 'stream', fid: 1 }, 'other-secret');
        const expired = jwt.sign({ use: 'stream', fid: 1 }, process.env.JWT_SECRET, { expiresIn: -10 });
        for (const t of [login, forged, expired, 'not-a-jwt']) {
            await request(app).get(`/api/videos/1/stream?t=${t}`).expect(401);
        }
    });

    test('is issued for an existing file only', async () => {
        const ok = await request(app).get('/api/videos/1/stream-token').expect(200);
        expect(jwt.verify(ok.body.token, process.env.JWT_SECRET)).toMatchObject({ use: 'stream', fid: 1 });
        await request(app).get('/api/videos/999/stream-token').expect(404);
        await request(app).get('/api/videos/abc/stream-token').expect(404);
    });
});

describe('GET /api/videos/:id/stream', () => {
    const url = (id = 1) => `/api/videos/${id}/stream?t=${signStreamToken(id)}`;
    const binary = (res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
    };
    const get = (u) => request(app).get(u).buffer(true).parse(binary);

    test('whole file without Range', async () => {
        const res = await get(url());
        expect(res.status).toBe(200);
        expect(res.headers['accept-ranges']).toBe('bytes');
        expect(res.headers['content-type']).toMatch(/video\/mp4/);
        expect(res.headers['content-disposition']).toMatch(/^inline;/);
        expect(Number(res.headers['content-length'])).toBe(1000);
        expect(res.body.equals(CONTENT)).toBe(true);
    });

    test('partial content for a closed range', async () => {
        const res = await get(url()).set('Range', 'bytes=10-19');
        expect(res.status).toBe(206);
        expect(res.headers['content-range']).toBe('bytes 10-19/1000');
        expect(Number(res.headers['content-length'])).toBe(10);
        expect(res.body.equals(CONTENT.subarray(10, 20))).toBe(true);
    });

    test('open-ended and suffix ranges (what browsers send when seeking)', async () => {
        const open = await get(url()).set('Range', 'bytes=990-');
        expect(open.status).toBe(206);
        expect(open.body.equals(CONTENT.subarray(990))).toBe(true);

        const suffix = await get(url()).set('Range', 'bytes=-5');
        expect(suffix.status).toBe(206);
        expect(suffix.headers['content-range']).toBe('bytes 995-999/1000');
        expect(suffix.body.equals(CONTENT.subarray(995))).toBe(true);
    });

    test('range past the end gets 416, malformed range gets the whole file', async () => {
        const past = await get(url()).set('Range', 'bytes=5000-');
        expect(past.status).toBe(416);
        expect(past.headers['content-range']).toBe('bytes */1000');

        const bad = await get(url()).set('Range', 'bytes=banana');
        expect(bad.status).toBe(200);
        expect(bad.body.length).toBe(1000);
    });

    test('HEAD sends headers only', async () => {
        const res = await request(app).head(url());
        expect(res.status).toBe(200);
        expect(Number(res.headers['content-length'])).toBe(1000);
    });

    test('unknown file id and missing file on disk give 404, not a crash', async () => {
        await request(app).get(url(999)).expect(404);
        await request(app).get(url(3)).expect(404);
    });

    test('file names with accents, apostrophes and brackets do not break the headers', async () => {
        const res = await get(url(2));
        expect(res.status).toBe(200);
        expect(res.headers['content-disposition']).toContain("filename*=UTF-8''%C3%A9t%C3%A9%20d%27or%20%281%29.mkv");
    });
});

describe('GET /api/videos/:id/downloadVideo', () => {
    test('is an attachment and supports Range', async () => {
        const res = await request(app)
            .get(`/api/videos/1/downloadVideo?t=${signStreamToken(1)}`)
            .set('Range', 'bytes=0-9')
            .buffer(true)
            .parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
        expect(res.status).toBe(206);
        expect(res.headers['content-disposition']).toMatch(/^attachment;/);
    });
});
