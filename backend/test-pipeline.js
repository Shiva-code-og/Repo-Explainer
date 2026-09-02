const { ingestRepo } = require('./services/ingest');
const { storeChunks } = require('./services/embed');
const { queryRepo } = require('./services/query');

async function runFullPipeline() {
    const collectionName = 'test_pipeline_run';

    // 1. Ingest a tiny utility repo (or local repo)
    console.log('--- Step 1: Ingesting Repo ---');
    const repoUrl = 'https://github.com/lodash/lodash.git';
    const { chunks } = await ingestRepo(repoUrl);
    console.log(`Ingested ${chunks.length} chunks.`);

    // 2. Embed and Store
    console.log('\n--- Step 2: Embedding & Storing Chunks ---');
    // Store first 15 chunks for a fast test run
    await storeChunks(collectionName, chunks.slice(0, 15));

    // 3. Query
    console.log('\n--- Step 3: Querying Repo ---');
    const question = 'What utility functions are available in this codebase?';
    const response = await queryRepo(collectionName, question, 2);

    console.log('\n=== Gemini Response ===\n');
    console.log(response.answer);
    console.log('\n=== Citations Used ===\n');
    console.log(response.sources);
}

runFullPipeline().catch(console.error);