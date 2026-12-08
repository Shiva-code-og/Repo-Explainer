const express = require('express');
const { createHash } = require('node:crypto');
const { ingestRepo } = require('../services/ingest');
const { storeChunks, getIndex, embeddingVersion } = require('../services/embed');
const { queryRepo } = require('../services/query');

const router = express.Router();
let indexing = false;
let queries = 0;

function normalizeRepoUrl(value) {
    const match = typeof value === 'string' && value.trim().match(
        /^https:\/\/(?:www\.)?github\.com\/([a-z\d][a-z\d-]{0,38})\/([a-z\d_.-]{1,100})\/?$/i
    );
    const name = match && match[2].replace(/\.git$/i, '');
    if (!name || name === '.' || name === '..') return null;
    return `https://github.com/${match[1].toLowerCase()}/${name.toLowerCase()}`;
}

function serviceError(res, error, operation) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    console.error({ operation, name: error.name, status: error.status });
    return res.status(503).json({ error: 'A backend service is unavailable. Try again shortly.' });
}

router.post('/ingest', async (req, res) => {
    const repoUrl = normalizeRepoUrl(req.body?.repoUrl);
    const forceRefresh = req.body?.forceRefresh ?? false;
    if (!repoUrl || typeof forceRefresh !== 'boolean') {
        return res.status(400).json({ error: 'Enter a public GitHub repository URL such as https://github.com/owner/repo.' });
    }
    if (indexing) {
        return res.set('Retry-After', '10').status(429).json({ error: 'Indexing is busy. Try again shortly.' });
    }

    const repoId = 'repo_' + embeddingVersion + '_' + createHash('sha256').update(repoUrl).digest('hex').slice(0, 40);
    indexing = true;
    try {
        const index = await getIndex(repoId);
        if (index && !forceRefresh) {
            return res.json({ success: true, cached: true, repoUrl, repoId, revision: index.revision, totalChunks: index.totalChunks });
        }
        const { chunks, revision } = await ingestRepo(repoUrl);
        if (!chunks.length) {
            return res.status(422).json({ error: 'No supported source or documentation files were found.' });
        }
        await storeChunks(repoId, chunks, { revision });
        return res.json({ success: true, cached: false, repoUrl, repoId, revision, totalChunks: chunks.length });
    } catch (error) {
        return serviceError(res, error, 'ingest');
    } finally {
        indexing = false;
    }
});

router.post('/query', async (req, res) => {
    const { repoId, question } = req.body || {};
    if (typeof repoId !== 'string' || !/^repo_[a-zA-Z0-9_]{1,60}$/.test(repoId)
        || typeof question !== 'string' || !question.trim() || question.length > 2000) {
        return res.status(400).json({ error: 'Choose a repository and enter a question of up to 2,000 characters.' });
    }
    if (queries >= 4) {
        return res.set('Retry-After', '5').status(429).json({ error: 'Question processing is busy. Try again shortly.' });
    }

    queries++;
    try {
        const index = await getIndex(repoId);
        if (!index) return res.status(404).json({ error: 'This index is unavailable. Index the repository again.' });
        return res.json({ success: true, ...await queryRepo(repoId, question.trim(), 8, index) });
    } catch (error) {
        return serviceError(res, error, 'query');
    } finally {
        queries--;
    }
});

module.exports = router;
