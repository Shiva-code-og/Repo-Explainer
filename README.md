# Repo Explainer 🚀

An AI-powered Codebase Explainer using AST-based chunking (Tree-sitter), Vector Search (ChromaDB), and Google Gemini.

## 🌟 Features
- **Semantic AST Chunking**: Parses functions, classes, interfaces, and methods using Tree-sitter for JS, JSX, TS, and TSX.
- **Fast Vector Embeddings**: Uses Google Gemini Embedding API with batching & exponential backoff rate-limit handling.
- **Local ChromaDB Vector Database**: Stores code vectors and fast similarity search.
- **Reasoned Explanations**: Gemini produces clear prose explanations referencing relevant code sources and line ranges.
- **React Frontend**: Web interface for indexing repositories and querying codebases.

## 🛠️ Architecture
- **Frontend**: React, ReactMarkdown, Axios
- **Backend**: Node.js, Express.js
- **AST Parsing**: Tree-sitter (`tree-sitter-javascript`, `tree-sitter-typescript`)
- **Vector DB**: ChromaDB
- **LLM & Embeddings**: Google Generative AI (`gemini-2.5-flash`, `gemini-embedding-001`)

---

## 🚀 Quick Start

### 1. Start ChromaDB
```bash
chroma run --path ./chroma_data
```

### 2. Configure Backend
Create `backend/.env`:
```env
GEMINI_API_KEY=your_google_gemini_api_key
PORT=5000
```

Install backend dependencies and run:
```bash
cd backend
npm install
node server.js
```

### 3. Start Frontend
```bash
cd frontend
npm install
npm start
```

Visit `http://localhost:3000` in your browser.
