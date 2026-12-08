const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { extractChunks } = require('./chunker');

const runGit = promisify(execFile);

const astExtensions = new Set(['.js', '.mjs', '.jsx', '.cjs', '.ts', '.tsx']);
const textExtensions = new Set(['.md', '.py', '.go', '.rs', '.java', '.cs', '.rb', '.php', '.sql']);
const configFiles = new Set(['package.json', 'requirements.txt', 'pyproject.toml', 'go.mod', 'cargo.toml', 'pom.xml', 'build.gradle', 'gemfile', 'composer.json', 'tsconfig.json', 'dockerfile']);
const ignoredDirectories = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor', 'target']);
const inputError = message => Object.assign(new Error(message), { statusCode: 422 });

function splitLines(code, metadata, overlap = 0) {
    const lines = code.split(/\r?\n/);
    const chunks = [];
    for (let start = 0; start < lines.length;) {
        let end = start;
        let length = 0;
        while (end < lines.length && (end === start || (end - start < 80 && length + lines[end].length < 4800))) {
            length += lines[end].length + 1;
            end++;
        }
        const text = lines.slice(start, end).join('\n');
        for (let offset = 0; offset < text.length; offset += 4800) {
            const code = text.slice(offset, offset + 4800);
            if (code.trim()) chunks.push({ ...metadata, code, startLine: metadata.startLine + start, endLine: metadata.startLine + end - 1 });
        }
        if (end === lines.length) break;
        start = Math.max(start + 1, end - overlap);
    }
    return chunks;
}

async function collectChunks(root) {
    const chunks = [];
    let entriesSeen = 0;

    async function walk(dir) {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));
        entriesSeen += entries.length;
        if (entriesSeen > 15000) throw inputError('This repository exceeds the file limit for indexing.');

        for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) await walk(fullPath);
            if (!entry.isFile()) continue;

            const name = entry.name.toLowerCase();
            const ext = path.extname(name);
            const documentation = name === 'readme' || ext === '.md';
            if (!astExtensions.has(ext) && !textExtensions.has(ext) && !configFiles.has(name) && !documentation) continue;
            if ((await fs.stat(fullPath)).size > 256 * 1024) continue;
            const code = await fs.readFile(fullPath, 'utf8');
            if (code.includes('\0')) continue;

            const filePath = path.relative(root, fullPath).split(path.sep).join('/');
            const type = documentation ? 'documentation' : configFiles.has(name) ? 'dependency' : 'module';
            if (astExtensions.has(ext)) {
                for (const symbol of extractChunks(code, filePath)) {
                    chunks.push(...splitLines(symbol.code, symbol));
                }
            }
            chunks.push(...splitLines(code, { filePath, type, name: entry.name, startLine: 1 }, 6));
            if (chunks.length > 1500) throw inputError('This repository exceeds the 1,500-excerpt indexing limit.');
        }
    }

    await walk(root);
    return chunks;
}

async function ingestRepo(repoUrl) {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rag-repo-'));
    try {
        const template = path.join(tempDir, 'empty-template');
        await fs.mkdir(template);
        const options = {
            cwd: tempDir,
            timeout: 60000,
            windowsHide: true,
            env: {
                ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
                    /^(path|pathext|systemroot|windir|home|userprofile|temp|tmp|tmpdir|https?_proxy|no_proxy|ssl_cert_file|ssl_cert_dir)$/i.test(key)
                )),
                GIT_TERMINAL_PROMPT: '0',
                GIT_ALLOW_PROTOCOL: 'https',
                GCM_INTERACTIVE: 'Never',
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: path.join(tempDir, 'empty-git-config'),
                GIT_LFS_SKIP_SMUDGE: '1'
            }
        };
        const checkout = path.join(tempDir, 'checkout');
        try {
            await runGit('git', ['-c', 'http.followRedirects=false', 'clone', '--quiet',
                '--depth', '1', '--single-branch', '--no-tags', '--template=' + template, '--', repoUrl, checkout], options);
        } catch (cause) {
            throw Object.assign(inputError('Could not clone the repository. Confirm it is public and reachable.'), { cause });
        }
        const { stdout } = await runGit('git', ['rev-parse', 'HEAD'], { ...options, cwd: checkout });
        const revision = stdout.trim();
        return { chunks: await collectChunks(checkout), revision };
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(error => {
            console.error({ operation: 'remove temporary clone', code: error.code });
        });
    }
}

module.exports = { ingestRepo };
