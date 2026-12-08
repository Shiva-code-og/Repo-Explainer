require('dotenv').config();
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { ChromaClient, CloudClient, ChromaNotFoundError } = require('chromadb');

const embedModel = new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
    .getGenerativeModel({ model: 'gemini-embedding-001' }, { timeout: 20000 });
const persistent = Boolean(process.env.CHROMA_API_KEY || process.env.CHROMA_HOST);
if (process.env.NODE_ENV === 'production' && !process.env.GEMINI_API_KEY) {
    throw new Error('Production requires GEMINI_API_KEY.');
}

const chroma = process.env.CHROMA_API_KEY
    ? new CloudClient({ apiKey: process.env.CHROMA_API_KEY, tenant: process.env.CHROMA_TENANT, database: process.env.CHROMA_DATABASE })
    : persistent
        ? new ChromaClient({ host: process.env.CHROMA_HOST, port: Number(process.env.CHROMA_PORT) || 8000, ssl: process.env.CHROMA_SSL === 'true' })
        : createMemoryStore();

function cosine(a, b) {
    let dot = 0;
    let left = 0;
    let right = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        left += a[i] ** 2;
        right += b[i] ** 2;
    }
    return dot / (Math.sqrt(left * right) || 1);
}

function createMemoryStore() {
    const collections = new Map();
    return {
        async heartbeat() { return Date.now(); },
        async getCollection({ name }) {
            if (!collections.has(name)) throw new ChromaNotFoundError('Collection not found');
            return collections.get(name);
        },
        async getOrCreateCollection({ name }) {
            if (!collections.has(name)) {
                const records = new Map();
                collections.set(name, {
                    metadata: null,
                    async modify({ metadata }) { this.metadata = metadata; },
                    async count() { return records.size; },
                    async add({ ids, embeddings, documents, metadatas }) {
                        ids.forEach((id, i) => records.set(id, {
                            embedding: embeddings[i], document: documents[i], metadata: metadatas[i]
                        }));
                    },
                    async delete({ where }) {
                        for (const [id, record] of records) {
                            if (record.metadata.generation === where.generation) records.delete(id);
                        }
                    },
                    async query({ queryEmbeddings: [vector], nResults, where }) {
                        const hits = Array.from(records.values())
                            .filter(record => !where || record.metadata.generation === where.generation)
                            .map(record => ({ ...record, score: cosine(vector, record.embedding) }))
                            .sort((a, b) => b.score - a.score)
                            .slice(0, nResults);
                        return { documents: [hits.map(hit => hit.document)], metadatas: [hits.map(hit => hit.metadata)] };
                    }
                });
            }
            return collections.get(name);
        }
    };
}

async function embedTexts(texts, taskType) {
    const requests = texts.map(text => ({
        content: { parts: [{ text }] },
        ...(taskType && { taskType })
    }));
    for (let attempt = 0; ; attempt++) {
        try {
            const result = await embedModel.batchEmbedContents({ requests });
            if (result.embeddings?.length !== texts.length) throw new Error('Incomplete embedding response');
            return result.embeddings.map(embedding => embedding.values);
        } catch (error) {
            if (attempt >= 5 || ![429, 500, 502, 503, 504].includes(error.status)) throw error;
            if (error.status === 429) {
                const match = error.message?.match(/retry in ([\d.]+)s/i) || error.message?.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
                const delay = match
                    ? Math.ceil(parseFloat(match[1])) * 1000 + 2000
                    : Math.min(60000, 15000 * (attempt + 1));
                console.warn(`[429 Rate Limit] Waiting ${delay / 1000}s before retrying embedding batch...`);
                await sleep(delay);
            } else {
                await sleep((1000 * 2 ** attempt) + Math.random() * 500);
            }
        }
    }
}

const embeddingFunction = { generate: texts => embedTexts(texts) };

async function getIndex(name) {
    let collection;
    try {
        collection = await chroma.getCollection({ name, embeddingFunction: null });
    } catch (error) {
        if (error instanceof ChromaNotFoundError) return null;
        throw error;
    }
    const metadata = collection.metadata;
    if (metadata?.generation) return { collection, ...metadata };
    if (name.startsWith('repo_v2_')) return null;
    const totalChunks = await collection.count();
    return totalChunks ? { collection, totalChunks } : null;
}

async function storeChunks(name, chunks, { revision = '' } = {}) {
    const collection = await chroma.getOrCreateCollection({ name, embeddingFunction: null });
    if (!chunks.length) return collection;

    const generation = randomUUID();
    const deadline = Date.now() + 240000;
    try {
        for (let offset = 0; offset < chunks.length; offset += 40) {
            if (Date.now() > deadline) throw new Error('Indexing deadline exceeded');
            const batch = chunks.slice(offset, offset + 40);
            const documents = batch.map(chunk => chunk.code);
            const embeddings = await embedTexts(
                batch.map(chunk => `${chunk.filePath} | ${chunk.type} ${chunk.name}\n${chunk.code}`),
                'RETRIEVAL_DOCUMENT'
            );
            await collection.add({
                ids: batch.map((_, index) => `${generation}-${offset + index}`),
                documents,
                embeddings,
                metadatas: batch.map(({ filePath, type, name, parentClassName, startLine, endLine }) => ({
                    filePath, type, name, parentClassName: parentClassName || '', startLine, endLine, generation
                }))
            });
            if (offset + 40 < chunks.length) await sleep(1500);
        }
    } catch (error) {
        await collection.delete({ where: { generation } }).catch(cleanupError => {
            console.error({ operation: 'remove incomplete index', name: cleanupError.name });
        });
        throw error;
    }

    // Publish only after all vectors exist. Keep earlier generations available to in-flight queries.
    await collection.modify({ metadata: { generation, revision, totalChunks: chunks.length } });
    return collection;
}

async function getCollectionCount(name) {
    return (await getIndex(name))?.totalChunks ?? 0;
}

module.exports = { storeChunks, getCollectionCount, getIndex, embedTexts, embeddingFunction, chroma };
