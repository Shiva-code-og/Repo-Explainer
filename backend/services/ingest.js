const simpleGit = require('simple-git');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { extractChunks } = require('./chunker');

const SUPPORTED_EXTENSIONS = new Set(['.js', '.mjs', '.jsx', '.cjs', '.ts', '.tsx']);
const DEPENDENCY_FILES = new Set([
    'package.json',
    'requirements.txt',
    'pyproject.toml',
    'Pipfile',
    'go.mod',
    'Cargo.toml',
    'pom.xml',
    'build.gradle',
    'Gemfile',
    'composer.json',
    'tsconfig.json'
]);
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.github', '.next']);

function findSourceFiles(dir, baseDir = dir) {
    let files = [];
    const entries = fs.readdirSync(dir, { withFileTypes: true });

    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);

        if (entry.isDirectory()) {
            if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
                files = files.concat(findSourceFiles(fullPath, baseDir));
            }
        } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (SUPPORTED_EXTENSIONS.has(ext) || DEPENDENCY_FILES.has(entry.name)) {
                const relativePath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
                files.push({ fullPath, relativePath, isDependency: DEPENDENCY_FILES.has(entry.name) });
            }
        }
    }

    return files;
}

async function ingestRepo(repoUrl) {
    const tempDir = path.join(os.tmpdir(), `rag-repo-${Date.now()}-${Math.random().toString(36).substring(7)}`);
    const git = simpleGit();

    try {
        // Clone repository with shallow depth for speed
        await git.clone(repoUrl, tempDir, ['--depth', '1']);

        const files = findSourceFiles(tempDir);
        const chunks = [];

        for (const file of files) {
            try {
                const code = fs.readFileSync(file.fullPath, 'utf8');
                if (file.isDependency) {
                    const lineCount = code.split('\n').length;
                    chunks.push({
                        filePath: file.relativePath,
                        type: 'dependency',
                        name: path.basename(file.relativePath),
                        parentClassName: null,
                        startLine: 1,
                        endLine: lineCount,
                        code: code.slice(0, 8000)
                    });
                } else {
                    const fileChunks = extractChunks(code, file.relativePath);
                    chunks.push(...fileChunks);
                }
            } catch (err) {
                console.warn(`Failed to parse file ${file.relativePath}:`, err.message);
            }
        }

        return { chunks };
    } finally {
        // Clean up temporary clone directory
        try {
            fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (cleanupErr) {
            console.error('Failed to cleanup temp dir:', cleanupErr.message);
        }
    }
}

module.exports = { ingestRepo };
