require('dotenv').config();
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { embeddingFunction, chroma } = require('./embed');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

async function queryRepo(collectionName, userQuestion, nResults = 8) {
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
1. Every claim or statement you make MUST cite the source file and line numbers (e.g. \`[file.js:10-25]\`).
2. Mention the specific function/class names involved when explaining logic.
3. Use all available details from the excerpts (including file paths, repository structure, documentation, and code) to give the most helpful answer possible. Only say "I don't have enough context from the codebase to answer that." if none of the excerpts contain any relevant information at all.

Code Context:
${contextText}

Question:
${userQuestion}

Answer with citations:
`;

    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
    const response = await model.generateContent(prompt);

    return {
        answer: response.response.text(),
        sources: sources
    };
}

module.exports = { queryRepo };
