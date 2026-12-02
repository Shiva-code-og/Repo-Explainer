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
2. Mention the specific function/class names or dependency names involved when explaining logic or tech stack.
3. For multi-part questions, answer every part that can be observed in the excerpts (including \`package.json\`, \`README.md\`, and \`_repo_structure\`). If a requested technology or feature does not appear in the retrieved files or dependencies, state that clearly (e.g. "No text-splitter appears in the retrieved files or \`package.json\`") rather than refusing the whole question. Never guess or invent libraries, files, or behavior not shown in the excerpts.
4. Only say "I don't have enough context from the codebase to answer that." if the excerpts are completely unrelated to every part of the question.

Code Context:
${contextText}

Question:
${userQuestion}

Answer with citations:
`;

    const model = genAI.getGenerativeModel({
        model: 'gemini-2.5-flash',
        generationConfig: { temperature: 0 }
    });
    const response = await model.generateContent(prompt);

    return {
        answer: response.response.text(),
        sources: sources
    };
}

module.exports = { queryRepo };
