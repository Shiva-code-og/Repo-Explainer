const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = 'test-key';
process.env.CHROMA_API_KEY = '';
process.env.CHROMA_HOST = '';

const { getIndex, storeChunks } = require('./services/embed');
const { queryRepo } = require('./services/query');
const app = require('./server');

test('publishes complete generations and retains the prior snapshot when a batch fails', async t => {
    let rateLimited = false;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.match(String(url), /generateContent/);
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
    const fallback = await queryRepo(name, 'Where is src/index.js?');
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
