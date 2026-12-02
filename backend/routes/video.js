const express = require('express');
const { getVideo, downloadVideo, issueStreamToken } = require('../controllers/videoController');
const authenticateOrIsSharedDrive = require('../middleware/authenthicateOrIsSharedDrive');
const { requireStreamToken } = require('../middleware/streamToken');
const router = express.Router();

// Get a short-lived token for one file: needs a login, or a valid share-link token.
router.get('/:fileId/stream-token/:token?', authenticateOrIsSharedDrive, issueStreamToken);

// Stream a video (supports Range requests for seeking). Needs ?t=<stream token>.
router.get('/:fileId/stream', requireStreamToken, getVideo);

// Download a video (also supports Range, so browsers can resume). Needs ?t=<stream token>.
router.get('/:fileId/downloadVideo', requireStreamToken, downloadVideo);

module.exports = router;
