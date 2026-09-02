require('dotenv').config();
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { ChromaClient } = require('chromadb');
const { embeddingFunction } = require('./embed');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const chroma = new ChromaClient({
    host: 'localhost',
    port: 8000,
    ssl: false
});

async function queryRepo(collectionName, userQuestion, nResults = 3) {
    const collection = await chroma.getOrCreateCollection({
        name: collectionName,
        embeddingFunction: embeddingFunction
    });

    const results = await collection.query({
        queryTexts: [userQuestion],
        nResults: nResults
    });

    const matchedDocuments = results.documents[0] || [];
    const matchedMetadatas = results.metadatas[0] || [];

    if (matchedDocuments.length === 0) {
        return {
            answer: "No relevant code found in the repository for your question.",
            sources: []
        };
    }

    let contextText = '';
    const sources = [];

    matchedDocuments.forEach((doc, idx) => {
        const meta = matchedMetadatas[idx];
        const entityLabel = meta.parentClassName ? `${meta.parentClassName}.${meta.name}` : meta.name;

        contextText += `\n\n--- Excerpt [${idx + 1}] ---\n`;
        contextText += `File: ${meta.filePath}\n`;
        contextText += `Entity: ${meta.type} ${entityLabel}\n`;
        contextText += `Lines: ${meta.startLine}-${meta.endLine}\n`;
        contextText += `Code:\n\`\`\`javascript\n${doc}\n\`\`\`\n`;

        sources.push({
            filePath: meta.filePath,
            name: meta.name,
            parentClassName: meta.parentClassName,
            type: meta.type,
            startLine: meta.startLine,
            endLine: meta.endLine,
            code: doc
        });
    });

    const prompt = `
You are a senior codebase explainer assistant. Answer the user's question based ONLY on the provided code excerpts below.

Guidelines:
1. Explain the logic clearly, accurately, and naturally in plain prose.
2. Mention the specific function/class names involved when explaining logic.
3. Do not include inline citations like [file:line] in your answer text — just answer naturally in clear sentences. The source files and line ranges will be displayed separately in dedicated cards.
4. If the answer cannot be determined from the excerpts, say "I don't have enough context from the codebase to answer that."

Code Context:
${contextText}

Question:
${userQuestion}

Answer:
`;

    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
    const response = await model.generateContent(prompt);

    return {
        answer: response.response.text(),
        sources: sources
    };
}

module.exports = { queryRepo };