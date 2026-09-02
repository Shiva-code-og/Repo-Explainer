const { ingestRepo } = require('./services/ingest');

ingestRepo('https://github.com/sindresorhus/is-online')
    .then(({ chunks }) => {
        console.log(`Extracted ${chunks.length} chunks`);
        console.log(JSON.stringify(chunks.slice(0, 3), null, 2)); // preview first 3
    })
    .catch(err => console.error('Error:', err.message));