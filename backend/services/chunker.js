const Parser = require('tree-sitter');
const JavaScript = require('tree-sitter-javascript');
const TypeScript = require('tree-sitter-typescript');
const path = require('path');

const jsParser = new Parser();
jsParser.setLanguage(JavaScript);

const tsParser = new Parser();
tsParser.setLanguage(TypeScript.typescript);

const tsxParser = new Parser();
tsxParser.setLanguage(TypeScript.tsx);

function getParserForFile(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.tsx') return tsxParser;
    if (ext === '.ts') return tsParser;
    return jsParser;
}

function extractChunks(sourceCode, filePath) {
    const parser = getParserForFile(filePath);
    const tree = parser.parse(sourceCode);
    const chunks = [];

    function walk(node, parentClassName = null) {
        if (node.type === 'function_declaration') {
            chunks.push(buildChunk(node, sourceCode, filePath, 'function', getFunctionName(node), parentClassName));
        }

        if (node.type === 'class_declaration') {
            const className = getClassName(node);
            chunks.push(buildChunk(node, sourceCode, filePath, 'class', className, null));
            for (const child of node.namedChildren) {
                walk(child, className);
            }
            return;
        }

        if (node.type === 'interface_declaration') {
            const interfaceName = getClassName(node);
            chunks.push(buildChunk(node, sourceCode, filePath, 'interface', interfaceName, null));
        }

        if (node.type === 'type_alias_declaration') {
            const typeName = getClassName(node);
            chunks.push(buildChunk(node, sourceCode, filePath, 'type', typeName, null));
        }

        if (node.type === 'method_definition') {
            chunks.push(buildChunk(node, sourceCode, filePath, 'method', getFunctionName(node), parentClassName));
        }

        if (node.type === 'variable_declarator') {
            const valueNode = node.namedChildren.find(c => c.type === 'arrow_function' || c.type === 'function');
            if (valueNode) {
                const nameNode = node.namedChildren.find(c => c.type === 'identifier');
                const name = nameNode ? nameNode.text : 'anonymous';
                chunks.push(buildChunk(node, sourceCode, filePath, 'function', name, parentClassName));
            }
        }

        for (const child of node.namedChildren) {
            walk(child, parentClassName);
        }
    }

    walk(tree.rootNode);
    return chunks;
}

function buildChunk(node, sourceCode, filePath, type, name, parentClassName) {
    return {
        filePath,
        type,
        name,
        parentClassName,
        startLine: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
        code: sourceCode.slice(node.startIndex, node.endIndex)
    };
}

function getFunctionName(node) {
    const nameNode = node.namedChildren.find(c => c.type === 'identifier' || c.type === 'property_identifier');
    return nameNode ? nameNode.text : 'anonymous';
}

function getClassName(node) {
    const nameNode = node.namedChildren.find(c => c.type === 'identifier' || c.type === 'type_identifier');
    return nameNode ? nameNode.text : 'anonymous';
}

module.exports = { extractChunks };