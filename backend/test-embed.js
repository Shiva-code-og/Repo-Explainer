require('dotenv').config()
const { GoogleGenerativeAI } = require('@google/generative-ai')

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
const embeddingModel = genAI.getGenerativeModel({ model: 'gemini-embedding-001' });

async function getEmbegging(text) {
    const result = await embeddingModel.embedContent(text)
    return result.embedding.values
}

async function test() {
    const vec1 = await getEmbegging('function that ads two numbers')
    console.log('Embedding length:', vec1.length)
    console.log('First 5 values:', vec1.slice(0, 5))
}

test()