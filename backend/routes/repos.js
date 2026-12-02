const express = require('express');
const router = express.Router();
const { ingestRepo } = require('../services/ingest');
const { storeChunks, getCollectionCount } = require('../services/embed');
const { queryRepo } = require('../services/query');

// Helper to create a valid, consistent Chroma collection name from a repo URL
function getCollectionName(repoUrl) {
    // Normalize trailing slashes and .git suffix so cache hits work consistently
    const normalized = repoUrl.trim().replace(/\/+$/, '').replace(/\.git$/i, '');
    // Chroma collection names must be alphanumeric and 3-63 chars
    const sanitized = normalized
        .replace(/https?:\/\/(www\.)?github\.com\//, '')
        .replace(/[^a-zA-Z0-9]/g, '_')
        .slice(0, 60);
    return `repo_${sanitized}`;
}

// 1. Ingest Route
router.post('/ingest', async (req, res) => {
    const { repoUrl, forceRefresh } = req.body;

    if (!repoUrl) {
        return res.status(400).json({ error: 'repoUrl is required' });
    }

    try {
        const collectionName = getCollectionName(repoUrl);

        if (!forceRefresh) {
            const cachedCount = await getCollectionCount(collectionName);
            if (cachedCount > 0) {
                console.log(`Cache hit for ${repoUrl} (${collectionName}, ${cachedCount} chunks)`);
                return res.json({
                    success: true,
                    cached: true,
                    message: 'Repository loaded from cache.',
                    repoId: collectionName,
                    totalChunks: cachedCount
                });
            }
        }

        console.log(`Starting ingestion for: ${repoUrl}`);
        const { chunks } = await ingestRepo(repoUrl);

        if (chunks.length === 0) {
            return res.status(400).json({ error: 'No parseable JavaScript files found in the repository.' });
        }

        console.log(`Embedding ${chunks.length} chunks into collection: ${collectionName}`);
        await storeChunks(collectionName, chunks);

        return res.json({
            success: true,
            message: 'Repository ingested and indexed successfully.',
            repoId: collectionName,
            totalChunks: chunks.length
        });
    } catch (error) {
        console.error('Ingestion error:', error);
        return res.status(500).json({ error: error.message || 'Failed to ingest repository.' });
    }
});

// 2. Query Route
router.post('/query', async (req, res) => {
    const { repoId, question } = req.body;

    if (!repoId || !question) {
        return res.status(400).json({ error: 'Both repoId and question are required' });
    }

    try {
        console.log(`Querying collection: ${repoId} with: "${question}"`);
        const result = await queryRepo(repoId, question, 8);

        return res.json({
            success: true,
            answer: result.answer,
            sources: result.sources
        });
    } catch (error) {
        console.error('Query error:', error);
        return res.status(500).json({ error: error.message || 'Failed to query codebase.' });
    }
});

module.exports = router;