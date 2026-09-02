const { ChromaClient } = require('chromadb')
async function test() {
    console.log('Connecting to Chroma on port 8000...')
    const client = new ChromaClient({ path: 'http://localhost:8000' })
    const collection = await client.getOrCreateCollection({ name: 'test_collection' });
    console.log('Adding sample data...')
    await collection.add({
        ids: ['chunk1', 'chunk2'],
        embeddings: [
            [0.1, 0.2, 0.3],
            [0.9, 0.8, 0.7]
        ],
        documents: [
            'function that adds numbers',
            'function that fetches user data'
        ],
        metadata: [
            { file: 'math.js' },
            { file: 'user.js' }
        ]
    })

    console.log('Querying Chroma...')
    const results = await collection.query({
        queryEmbeddings: [[0.1, 0.2, 0.35]],
        nResults: 2

    })
    console.log('\nResults from Chroma:')
    console.log(JSON.stringify(results, null, 2))

}

test().catch(err => console.error('Error:', err.message));
