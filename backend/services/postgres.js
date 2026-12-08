const { Pool } = require('pg');

function createPostgresStore(pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000
})) {
    pool.on?.('error', error => {
        console.error({ operation: 'postgres idle connection', code: error.code });
    });

    let initialized;
    async function initialize() {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query("SELECT pg_advisory_xact_lock(hashtext('repo_explainer_schema'))");
            await client.query(`
                CREATE EXTENSION IF NOT EXISTS vector;
                CREATE TABLE IF NOT EXISTS repo_explainer_indexes (
                    name text PRIMARY KEY,
                    generation uuid NOT NULL,
                    revision text NOT NULL,
                    total_chunks integer NOT NULL,
                    embedding_version text NOT NULL
                );
                CREATE TABLE IF NOT EXISTS repo_explainer_excerpts (
                    generation uuid NOT NULL,
                    ordinal integer NOT NULL,
                    name text NOT NULL,
                    document text NOT NULL,
                    metadata jsonb NOT NULL,
                    embedding vector(2048) NOT NULL,
                    retired_at timestamptz,
                    PRIMARY KEY (generation, ordinal)
                );
                CREATE INDEX IF NOT EXISTS repo_explainer_excerpts_name
                    ON repo_explainer_excerpts (name);
            `);
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
        }
    }

    function ready() {
        initialized ||= initialize().catch(error => {
            initialized = null;
            throw error;
        });
        return initialized;
    }

    return {
        async heartbeat() {
            await ready();
            await pool.query('SELECT 1');
        },
        async getIndex(name) {
            await ready();
            const { rows: [index] } = await pool.query(`
                SELECT generation, revision, total_chunks AS "totalChunks",
                       embedding_version AS "embeddingVersion"
                FROM repo_explainer_indexes WHERE name = $1
            `, [name]);
            if (!index) return null;
            const collection = {
                async query({ queryEmbeddings: [vector], nResults }) {
                    const { rows } = await pool.query(`
                        SELECT document, metadata FROM repo_explainer_excerpts
                        WHERE generation = $1 AND embedding <#> $2::vector < 0
                        ORDER BY embedding <#> $2::vector, ordinal
                        LIMIT $3
                    `, [index.generation, JSON.stringify(vector), nResults]);
                    return {
                        documents: [rows.map(row => row.document)],
                        metadatas: [rows.map(row => row.metadata)]
                    };
                }
            };
            return { collection, ...index };
        },
        async publish(name, metadata, batches) {
            await ready();
            const client = await pool.connect();
            const { generation, revision, totalChunks, embeddingVersion } = metadata;
            try {
                await client.query('BEGIN');
                await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [name]);
                let ordinal = 0;
                for await (const { documents, embeddings, metadatas } of batches) {
                    const rows = documents.map((document, i) => ({
                        ordinal: ordinal++,
                        document,
                        metadata: metadatas[i],
                        embedding: JSON.stringify(embeddings[i])
                    }));
                    await client.query(`
                        INSERT INTO repo_explainer_excerpts
                            (generation, ordinal, name, document, metadata, embedding)
                        SELECT $1, ordinal, $2, document, metadata, embedding::vector
                        FROM jsonb_to_recordset($3::jsonb)
                            AS entry(ordinal integer, document text, metadata jsonb, embedding text)
                    `, [generation, name, JSON.stringify(rows)]);
                }
                // Keep the previous generation available to requests already using it.
                await client.query(`
                    UPDATE repo_explainer_excerpts SET retired_at = now()
                    WHERE generation = (SELECT generation FROM repo_explainer_indexes WHERE name = $1)
                `, [name]);
                await client.query(`
                    INSERT INTO repo_explainer_indexes (name, generation, revision, total_chunks, embedding_version)
                    VALUES ($1, $2, $3, $4, $5)
                    ON CONFLICT (name) DO UPDATE SET generation = EXCLUDED.generation,
                        revision = EXCLUDED.revision, total_chunks = EXCLUDED.total_chunks,
                        embedding_version = EXCLUDED.embedding_version
                `, [name, generation, revision, totalChunks, embeddingVersion]);
                await client.query(`
                    DELETE FROM repo_explainer_excerpts
                    WHERE name = $1 AND retired_at < now() - interval '10 minutes'
                `, [name]);
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});
                throw error;
            } finally {
                client.release();
            }
        }
    };
}

module.exports = { createPostgresStore };
