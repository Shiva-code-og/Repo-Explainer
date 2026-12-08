const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
process.env.GEMINI_API_KEY = 'test-key';
process.env.CHROMA_API_KEY = '';
process.env.CHROMA_HOST = '';

const { getIndex, storeChunks } = require('./services/embed');
const { queryRepo } = require('./services/query');
const app = require('./server');

test('publishes complete generations and retains the prior snapshot when a batch fails', async t => {
    let rateLimited = false;
    let generationCalls = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.match(String(url), /generateContent/);
        generationCalls++;
        if (rateLimited) return new Response('{}', { status: 429 });
        const request = JSON.parse(options.body);
        const context = JSON.parse(request.contents[0].parts[0].text);
        assert.equal(context.excerpts[0].filePath, 'src/index.js');
        return Response.json({ candidates: [{ content: { parts: [{ text: 'The app starts here [1].' }] } }] });
    });

    const name = 'repo_v2_test';
    const chunk = { filePath: 'src/index.js', type: 'module', name: 'index.js', startLine: 1, endLine: 2, code: 'start();' };
    assert.equal(await getIndex(name), null);
    await storeChunks(name, [chunk], { revision: 'first' });
    const initial = await getIndex(name);

    const brokenChunk = { ...chunk, get code() { throw new Error('Unreadable code'); } };
    await assert.rejects(storeChunks(name, [...Array(40).fill(chunk), brokenChunk], { revision: 'failed' }), /Unreadable code/);
    assert.equal((await getIndex(name)).generation, initial.generation);
    assert.equal(await initial.collection.count(), 1);

    await storeChunks(name, [{ ...chunk, code: 'startAgain();' }], { revision: 'second' });
    const latest = await queryRepo(name, 'Where is src/index.js?');
    assert.equal(latest.revision, 'second');
    assert.equal(latest.sources[0].code, 'startAgain();');
    assert.equal((await queryRepo(name, 'Where is src/index.js?', 8, initial)).sources[0].code, 'start();');
    rateLimited = true;
    assert.deepEqual(await queryRepo(name, 'Where is src/index.js?'), latest);
    assert.equal(generationCalls, 2);
    const fallback = await queryRepo(name, 'Explain src/index.js');
    rateLimited = false;
    assert.equal((await queryRepo(name, 'Explain src/index.js')).answer, 'The app starts here [1].');
    assert.match(fallback.answer, /AI generation is currently unavailable/);
    assert.equal(fallback.sources[0].code, 'startAgain();');
});

test('rejects invalid repository input and returns 404 for a missing index', async t => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}/api/repos`;
    const post = (route, body) => fetch(base + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });

    for (const repoUrl of ['file:///tmp/repo', 'https://github.com.evil.test/a/b', 'https://github.com/a/b/issues', 'https://github.com/a/..']) {
        assert.equal((await post('/ingest', { repoUrl })).status, 400);
    }
    assert.equal((await post('/query', { repoId: 'repo_missing', question: 'Where is the entry point?' })).status, 404);
});

test('Postgres publishes and retrieves local vectors and rolls back an interrupted refresh', async t => {
    const { randomUUID } = require('node:crypto');
    const { PGlite } = require('@electric-sql/pglite');
    const { vector } = require('@electric-sql/pglite-pgvector');
    const { createPostgresStore } = require('./services/postgres');
    const { embedTexts } = require('./services/embed');
    const db = new PGlite({ extensions: { vector } });
    t.after(() => db.close());
    const query = (sql, params) => db.query(sql, params);
    const pool = {
        query,
        async connect() {
            return { query: (sql, params) => params ? query(sql, params) : db.exec(sql), release() {} };
        }
    };
    const store = createPostgresStore(pool);
    const name = 'repo_local_v1_postgres_test';
    await store.heartbeat();
    assert.equal(await store.getIndex(name), null);

    const vectors = await embedTexts(['src/index.js initializes the app']);
    const batch = {
        documents: ['start();'],
        embeddings: vectors,
        metadatas: [{ filePath: 'src/index.js', startLine: 1, endLine: 1 }]
    };
    const initial = { generation: randomUUID(), revision: 'first', totalChunks: 1, embeddingVersion: 'local_v1' };
    await store.publish(name, initial, [batch]);
    const reader = createPostgresStore(pool);
    const saved = await reader.getIndex(name);
    assert.equal(saved.revision, 'first');
    const search = collection => collection.query({ queryEmbeddings: vectors, nResults: 1 });
    assert.deepEqual(await search(saved.collection), {
        documents: [batch.documents],
        metadatas: [batch.metadatas]
    });
    assert.deepEqual((await saved.collection.query({
        queryEmbeddings: await embedTexts(['the']), nResults: 1
    })).documents, [[]]);

    async function* interrupted() {
        yield batch;
        throw new Error('refresh interrupted');
    }
    const refresh = { ...initial, generation: randomUUID(), revision: 'second' };
    await assert.rejects(store.publish(name, refresh, interrupted()), /refresh interrupted/);
    assert.equal((await reader.getIndex(name)).generation, initial.generation);
    const { rows } = await query('SELECT ordinal FROM repo_explainer_excerpts WHERE generation = $1', [refresh.generation]);
    assert.deepEqual(rows, []);

    await store.publish(name, refresh, [{ ...batch, documents: ['restart();'] }]);
    assert.equal((await reader.getIndex(name)).revision, 'second');
    assert.deepEqual((await search(saved.collection)).documents, [['start();']]);
});
