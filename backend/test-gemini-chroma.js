require('dotenv').config();
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { ChromaClient } = require('chromadb');

// Helper: Custom embedding function wrapper so Chroma doesn't complain
class GeminiEmbeddingFunction {
    constructor(embedModel) {
        this.embedModel = embedModel;
    }
    async generate(texts) {
        const embeddings = [];
        for (const text of texts) {
            const res = await this.embedModel.embedContent(text);
            embeddings.push(res.embedding.values);
        }
        return embeddings;
    }
}

async function testGeminiEmbeddings() {
    console.log('1. Initializing Gemini & Chroma Client...');
    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

    // Use gemini-embedding-001
    const embedModel = genAI.getGenerativeModel({ model: 'gemini-embedding-001' });

    const client = new ChromaClient({
        host: 'localhost',
        port: 8000,
        ssl: false
    });

    const embeddingFunction = new GeminiEmbeddingFunction(embedModel);

    // Clean up any previous test collection
    try {
        await client.deleteCollection({ name: 'code_embeddings_test' });
    } catch (e) {
        // Collection doesn't exist yet, ignore
    }

    // Passing embeddingFunction silences the DefaultEmbeddingFunction warnings
    const collection = await client.getOrCreateCollection({
        name: 'code_embeddings_test',
        embeddingFunction: embeddingFunction
    });

    // Two sample code snippets
    const snippets = [
        {
            id: 'math_func',
            code: 'function calculateTotal(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}',
            file: 'cart.js'
        },
        {
            id: 'auth_func',
            code: 'async function loginUser(email, password) {\n  const user = await User.findOne({ email });\n  return bcrypt.compare(password, user.passwordHash);\n}',
            file: 'auth.js'
        }
    ];

    console.log('2. Generating embeddings & storing snippets in Chroma...');
    // Because we registered embeddingFunction, Chroma can embed documents automatically!
    await collection.add({
        ids: snippets.map(s => s.id),
        documents: snippets.map(s => s.code),
        metadatas: snippets.map(s => ({ file: s.file }))
    });

    // Test query: Asking in plain English about authentication
    const question = 'How does the app verify login credentials?';
    console.log(`3. Querying Chroma with text: "${question}"...`);

    const results = await collection.query({
        queryTexts: [question],
        nResults: 1
    });

    console.log('\n--- Retrieved Result ---');
    console.log('Matched ID:', results.ids[0][0]);
    console.log('File:', results.metadatas[0][0].file);
    console.log('Code:\n' + results.documents[0][0]);
}

testGeminiEmbeddings().catch(err => console.error('Error:', err));