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

const VECTOR_DIM = 2048;
const STOPWORDS = new Set([
    'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
    'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'as',
    'and', 'or', 'not', 'this', 'that', 'these', 'those', 'it', 'its',
    'what', 'which', 'who', 'where', 'when', 'why', 'how', 'can', 'does', 'do', 'did'
]);

function tokenizeForVector(text) {
    const normalized = text
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase();
    const rawTokens = (normalized.match(/[a-z0-9_$]{2,}/g) || []).filter(t => !STOPWORDS.has(t));
    const tokens = [];
    for (let i = 0; i < rawTokens.length; i++) {
        tokens.push(rawTokens[i]);
        if (i + 1 < rawTokens.length) {
            tokens.push(`${rawTokens[i]}_${rawTokens[i + 1]}`);
        }
    }
    return tokens;
}

function hashEmbed(text) {
    const vec = new Array(VECTOR_DIM).fill(0);
    const counts = new Map();
    for (const token of tokenizeForVector(text)) {
        counts.set(token, (counts.get(token) || 0) + 1);
    }
    for (const [token, count] of counts) {
        let h = 2166136261;
        for (let i = 0; i < token.length; i++) {
            h ^= token.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        const idx = (h >>> 0) % VECTOR_DIM;
        const sign = (h & 1) ? 1 : -1;
        vec[idx] += sign * (1 + Math.log(count));
    }
    let norm = 0;
    for (let i = 0; i < VECTOR_DIM; i++) norm += vec[i] * vec[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < VECTOR_DIM; i++) vec[i] /= norm;
    return vec;
}

async function embedTexts(texts, taskType) {
    if (!texts.length) return [];
    if (process.env.USE_GEMINI_EMBEDDINGS !== 'true') {
        return texts.map(text => hashEmbed(text.slice(0, 8000)));
    }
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
            if (process.env.USE_GEMINI_EMBEDDINGS === 'true' && offset + 40 < chunks.length) await sleep(1500);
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
