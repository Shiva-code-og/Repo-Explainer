require('dotenv').config();
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { ChromaClient, CloudClient } = require('chromadb');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const embedModel = genAI.getGenerativeModel({ model: 'gemini-embedding-001' });

const chroma = process.env.CHROMA_API_KEY
    ? new CloudClient({
        apiKey: process.env.CHROMA_API_KEY,
        tenant: process.env.CHROMA_TENANT,
        database: process.env.CHROMA_DATABASE
    })
    : new ChromaClient({
        host: process.env.CHROMA_HOST || 'localhost',
        port: Number(process.env.CHROMA_PORT) || 8000,
        ssl: process.env.CHROMA_SSL === 'true'
    });

// Helper for sleep/delay
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class GeminiEmbeddingFunction {
    constructor(model) {
        this.model = model;
    }

    async generate(texts) {
        if (!texts || texts.length === 0) return [];

        const embeddings = [];
        // Gemini batchEmbedContents supports up to 100 requests per batch call
        const SUB_BATCH_SIZE = 50;

        for (let i = 0; i < texts.length; i += SUB_BATCH_SIZE) {
            const chunkTexts = texts.slice(i, i + SUB_BATCH_SIZE);
            const requests = chunkTexts.map(text => ({
                content: { parts: [{ text: text.slice(0, 8000) }] } // Guard against huge single files
            }));

            let success = false;
            let retries = 0;
            const maxRetries = 4;

            while (!success && retries <= maxRetries) {
                try {
                    const res = await this.model.batchEmbedContents({ requests });
                    for (const emb of res.embeddings) {
                        embeddings.push(emb.values);
                    }
                    success = true;
                } catch (err) {
                    retries++;
                    if (err.message && err.message.includes('429') && retries <= maxRetries) {
                        const waitTime = retries * 5000;
                        console.warn(`[429 Rate Limit] Waiting ${waitTime / 1000}s before retrying batch...`);
                        await sleep(waitTime);
                    } else {
                        throw err;
                    }
                }
            }

            // Small cooldown between batches to respect RPM
            if (i + SUB_BATCH_SIZE < texts.length) {
                await sleep(1000);
            }
        }

        return embeddings;
    }
}

const embeddingFunction = new GeminiEmbeddingFunction(embedModel);

async function storeChunks(collectionName, chunks) {
    const collection = await chroma.getOrCreateCollection({
        name: collectionName,
        embeddingFunction: embeddingFunction
    });

    if (!chunks || chunks.length === 0) {
        console.log('No chunks to embed.');
        return collection;
    }

    console.log(`Generating embeddings & storing ${chunks.length} chunks in collection "${collectionName}"...`);

    const BATCH_SIZE = 50;
    for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
        const batch = chunks.slice(i, i + BATCH_SIZE);

        const ids = batch.map((chunk, idx) => `${chunk.filePath.replace(/[\/\\]/g, '_')}_${chunk.startLine}_${i + idx}`);
        const documents = batch.map(chunk => chunk.code);
        const metadatas = batch.map(chunk => ({
            filePath: chunk.filePath,
            type: chunk.type || 'unknown',
            name: chunk.name || 'anonymous',
            parentClassName: chunk.parentClassName || '',
            startLine: chunk.startLine,
            endLine: chunk.endLine
        }));

        await collection.add({
            ids: ids,
            documents: documents,
            metadatas: metadatas
        });

        console.log(`Stored batch: items ${i + 1} to ${Math.min(i + BATCH_SIZE, chunks.length)}`);
    }

    console.log('All chunks successfully stored in Chroma.');
    return collection;
}

module.exports = { storeChunks, embeddingFunction, chroma };