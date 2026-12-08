require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('node:path');
const repoRoutes = require('./routes/repos');
const { indexStorage } = require('./services/embed');

const app = express();
const production = process.env.NODE_ENV === 'production';
const port = process.env.PORT || 5000;
const allowedOrigins = process.env.FRONTEND_ORIGIN
    ? process.env.FRONTEND_ORIGIN.split(',').map(s => s.trim())
    : true;
app.disable('x-powered-by');
app.use(cors({ origin: allowedOrigins }));
app.use('/api', express.json({ limit: '16kb' }));
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/api/repos', repoRoutes);
app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));

app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.get('/ready', async (_req, res) => {
    try {
        await indexStorage.heartbeat();
        res.json({ status: 'ready' });
    } catch {
        res.status(503).json({ status: 'unavailable' });
    }
});

if (production) app.use(express.static(path.join(__dirname, '../frontend/build')));
app.use((error, _req, res, _next) => {
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON request.' });
    console.error({ operation: 'request', name: error.name });
    return res.status(500).json({ error: 'Unexpected server error.' });
});

if (require.main === module) {
    const server = app.listen(port, '0.0.0.0', () => console.log(`Repo Explainer listening on port ${port}`));
    for (const signal of ['SIGTERM', 'SIGINT']) {
        process.once(signal, () => {
            server.close();
            setTimeout(() => process.exit(1), 30000).unref();
        });
    }
}

module.exports = app;
