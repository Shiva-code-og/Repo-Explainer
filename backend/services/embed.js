require('dotenv').config();
const { randomUUID } = require('node:crypto');
const { ChromaClient, CloudClient, ChromaNotFoundError } = require('chromadb');

const persistent = Boolean(process.env.CHROMA_API_KEY || process.env.CHROMA_HOST);
const embeddingVersion = 'local_v1';
const maxMemoryIndexes = 6;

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
            const collection = collections.get(name);
            if (!collection) throw new ChromaNotFoundError('Collection not found');
            collections.delete(name);
            collections.set(name, collection);
            return collection;
        },
        publish(name, collection) {
            collections.delete(name);
            collections.set(name, collection);
            if (collections.size > maxMemoryIndexes) collections.delete(collections.keys().next().value);
        }
    };
}

function createMemoryCollection() {
    const records = [];
    return {
        metadata: null,
        async modify({ metadata }) { this.metadata = metadata; },
        async count() { return records.length; },
        async add({ embeddings, documents, metadatas }) {
            documents.forEach((document, i) => records.push({
                embedding: embeddings[i], document, metadata: metadatas[i]
            }));
        },
        async query({ queryEmbeddings: [vector], nResults }) {
            const hits = records.map(record => ({ record, score: cosine(vector, record.embedding) }))
                .filter(hit => hit.score > 0)
                .sort((a, b) => b.score - a.score)
                .slice(0, nResults);
            return {
                documents: [hits.map(({ record }) => record.document)],
                metadatas: [hits.map(({ record }) => record.metadata)]
            };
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
        const sign = (h & VECTOR_DIM) ? 1 : -1;
        vec[idx] += sign * (1 + Math.log(count));
    }
    let norm = 0;
    for (let i = 0; i < VECTOR_DIM; i++) norm += vec[i] * vec[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < VECTOR_DIM; i++) vec[i] /= norm;
    return vec;
}

async function embedTexts(texts) {
    return texts.map(text => hashEmbed(text.slice(0, 8000)));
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
    return metadata?.generation && metadata.embeddingVersion === embeddingVersion
        ? { collection, ...metadata }
        : null;
}

async function storeChunks(name, chunks, { revision = '' } = {}) {
    const collection = persistent
        ? await chroma.getOrCreateCollection({ name, embeddingFunction: null })
        : createMemoryCollection();
    if (!chunks.length) return collection;

    const generation = randomUUID();
    const deadline = Date.now() + 240000;
    try {
        for (let offset = 0; offset < chunks.length; offset += 40) {
            if (Date.now() > deadline) throw new Error('Indexing deadline exceeded');
            const batch = chunks.slice(offset, offset + 40);
            const documents = batch.map(chunk => chunk.code);
            const embeddings = await embedTexts(
                batch.map(chunk => `${chunk.filePath} | ${chunk.type} ${chunk.name}\n${chunk.code}`)
            );
            await collection.add({
                ids: batch.map((_, index) => `${generation}-${offset + index}`),
                documents,
                embeddings,
                metadatas: batch.map(({ filePath, type, name, parentClassName, startLine, endLine }) => ({
                    filePath, type, name, parentClassName: parentClassName || '', startLine, endLine, generation
                }))
            });
        }
    } catch (error) {
        if (persistent) await collection.delete({ where: { generation } }).catch(cleanupError => {
            console.error({ operation: 'remove incomplete index', name: cleanupError.name });
        });
        throw error;
    }

    // Publish only after all vectors exist. Keep earlier generations available to in-flight queries.
    await collection.modify({ metadata: { generation, revision, totalChunks: chunks.length, embeddingVersion } });
    if (!persistent) chroma.publish(name, collection);
    return collection;
}

async function getCollectionCount(name) {
    return (await getIndex(name))?.totalChunks ?? 0;
}

module.exports = { storeChunks, getCollectionCount, getIndex, embedTexts, embeddingFunction, chroma, embeddingVersion };
