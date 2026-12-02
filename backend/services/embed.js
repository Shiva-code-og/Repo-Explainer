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
    : process.env.CHROMA_HOST
        ? new ChromaClient({
            host: process.env.CHROMA_HOST,
            port: Number(process.env.CHROMA_PORT) || 8000,
            ssl: process.env.CHROMA_SSL === 'true'
        })
        : createInMemoryChromaClient();

function cosineSimilarity(a, b) {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
}

function createInMemoryChromaClient() {
    console.log('No CHROMA_HOST or CHROMA_API_KEY set; using built-in in-memory vector store.');
    const collections = new Map();

    return {
        async getOrCreateCollection({ name, embeddingFunction: ef }) {
            if (!collections.has(name)) {
                const records = new Map();
                collections.set(name, {
                    async count() {
                        return records.size;
                    },
                    async add({ ids, documents, metadatas }) {
                        const embeddings = await ef.generate(documents);
                        for (let i = 0; i < ids.length; i++) {
                            records.set(ids[i], {
                                document: documents[i],
                                metadata: metadatas[i],
                                embedding: embeddings[i]
                            });
                        }
                    },
                    async query({ queryTexts, nResults = 3 }) {
                        const queryEmbeddings = await ef.generate(queryTexts);
                        const queryVec = queryEmbeddings[0];
                        if (!queryVec || records.size === 0) {
                            return { documents: [[]], metadatas: [[]] };
                        }
                        const scored = Array.from(records.values())
                            .map(record => ({
                                record,
                                score: cosineSimilarity(queryVec, record.embedding)
                            }))
                            .sort((a, b) => b.score - a.score)
                            .slice(0, nResults);
                        return {
                            documents: [scored.map(s => s.record.document)],
                            metadatas: [scored.map(s => s.record.metadata)]
                        };
                    }
                });
            }
            return collections.get(name);
        }
    };
}

// Helper for sleep/delay
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class GeminiEmbeddingFunction {
    constructor(model) {
        this.model = model;
    }

    async generate(texts) {
        if (!texts || texts.length === 0) return [];

        const embeddings = [];
        // Keep sub-batches at 40 to stay safely under the 100 RPM free-tier limit on small/medium repos
        const SUB_BATCH_SIZE = 40;

        for (let i = 0; i < texts.length; i += SUB_BATCH_SIZE) {
            const chunkTexts = texts.slice(i, i + SUB_BATCH_SIZE);
            const requests = chunkTexts.map(text => ({
                content: { parts: [{ text: text.slice(0, 8000) }] } // Guard against huge single files
            }));

            let success = false;
            let retries = 0;
            const maxRetries = 6;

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
                        const match = err.message.match(/retry in ([\d.]+)s/i) || err.message.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
                        const waitTime = match
                            ? Math.ceil( parseFloat(match[1]) ) * 1000 + 2000
                            : Math.min(65000, retries * 15000);
                        console.warn(`[429 Rate Limit] Waiting ${waitTime / 1000}s before retrying batch...`);
                        await sleep(waitTime);
                    } else {
                        throw err;
                    }
                }
            }

            // Small cooldown between batches to respect RPM
            if (i + SUB_BATCH_SIZE < texts.length) {
                await sleep(1500);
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

async function getCollectionCount(collectionName) {
    try {
        const collection = await chroma.getOrCreateCollection({
            name: collectionName,
            embeddingFunction: embeddingFunction
        });
        return await collection.count();
    } catch {
        return 0;
    }
}

module.exports = { storeChunks, getCollectionCount, embeddingFunction, chroma };