import { useState, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import api from './api/axios';

const SESSION_STORAGE_KEY = 'repo_explainer_session_v1';

function loadSavedSession() {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export default function App() {
  const [saved] = useState(loadSavedSession);
  const [repoUrl, setRepoUrl] = useState(saved.repoUrl || '');
  const [repoId, setRepoId] = useState(saved.repoId || null);
  const [ingesting, setIngesting] = useState(false);
  const [ingestInfo, setIngestInfo] = useState(saved.ingestInfo || null);
  const [ingestError, setIngestError] = useState('');

  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [chatHistory, setChatHistory] = useState(Array.isArray(saved.chatHistory) ? saved.chatHistory : []); // { question, answer, sources }

  useEffect(() => {
    try {
      localStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({ repoUrl, repoId, ingestInfo, chatHistory })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [repoUrl, repoId, ingestInfo, chatHistory]);

  const handleClearSession = () => {
    setRepoUrl('');
    setRepoId(null);
    setIngestInfo(null);
    setIngestError('');
    setChatHistory([]);
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  const handleIngest = async (e) => {
    e.preventDefault();
    if (!repoUrl.trim()) return;
    setIngesting(true);
    setIngestError('');
    setIngestInfo(null);
    setRepoId(null);
    setChatHistory([]);

    try {
      const res = await api.post('/repos/ingest', { repoUrl });
      setRepoId(res.data.repoId);
      setIngestInfo(res.data);
    } catch (err) {
      setIngestError(err.response?.data?.error || 'Ingestion failed. Please check the repository URL and try again.');
    }
    setIngesting(false);
  };

  const handleAsk = async (e) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    const currentQuestion = question;
    setQuestion('');

    try {
      const res = await api.post('/repos/query', { repoId, question: currentQuestion });
      setChatHistory(prev => [...prev, {
        question: currentQuestion,
        answer: res.data.answer,
        sources: res.data.sources
      }]);
    } catch (err) {
      setChatHistory(prev => [...prev, {
        question: currentQuestion,
        answer: `Error: ${err.response?.data?.error || 'Query failed'}`,
        sources: []
      }]);
    }
    setAsking(false);
  };

  return (
    <div style={{ maxWidth: 900, margin: '40px auto', padding: '0 20px', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif', color: '#1f2937' }}>
      <header style={{ marginBottom: 30, borderBottom: '2px solid #e5e7eb', paddingBottom: 15 }}>
        <h1 style={{ margin: 0, fontSize: '1.8rem', color: '#111827' }}>Repo Explainer</h1>
        <p style={{ margin: '6px 0 0 0', color: '#6b7280', fontSize: '0.95rem' }}>
          Semantic AST codebase indexing & AI-powered architectural explanations
        </p>
      </header>

      {/* Stage 1: Ingest */}
      <section style={{ background: '#f9fafb', padding: '20px', borderRadius: 8, border: '1px solid #e5e7eb', marginBottom: 25 }}>
        <h3 style={{ marginTop: 0, marginBottom: 12, fontSize: '1.05rem', color: '#374151' }}>1. Index Repository</h3>
        <form onSubmit={handleIngest} style={{ display: 'flex', gap: 10 }}>
          <input
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            placeholder="https://github.com/username/repository"
            style={{
              flex: 1,
              padding: '10px 14px',
              borderRadius: 6,
              border: '1px solid #d1d5db',
              fontSize: '0.95rem',
              outline: 'none'
            }}
          />
          <button
            type="submit"
            disabled={ingesting || !repoUrl.trim()}
            style={{
              padding: '10px 20px',
              borderRadius: 6,
              background: ingesting ? '#9ca3af' : '#2563eb',
              color: '#fff',
              border: 'none',
              fontWeight: 600,
              cursor: ingesting ? 'not-allowed' : 'pointer'
            }}
          >
            {ingesting ? 'Indexing Codebase...' : 'Ingest Repo'}
          </button>
        </form>

        {ingestError && (
          <p style={{ color: '#dc2626', marginTop: 12, marginBottom: 0, fontSize: '0.9rem', fontWeight: 500 }}>
            {ingestError}
          </p>
        )}
        {ingestInfo && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 12 }}>
            <p style={{ color: '#16a34a', margin: 0, fontSize: '0.9rem', fontWeight: 500 }}>
              {ingestInfo.cached ? 'Loaded from cache: ' : 'Successfully indexed '}
              {ingestInfo.totalChunks} code chunks into collection <code>{ingestInfo.repoId}</code>. You can now ask questions below!
            </p>
            <button
              type="button"
              onClick={handleClearSession}
              style={{
                padding: '6px 12px',
                borderRadius: 6,
                background: '#fff',
                color: '#4b5563',
                border: '1px solid #d1d5db',
                fontSize: '0.82rem',
                fontWeight: 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              Clear Session
            </button>
          </div>
        )}
      </section>

      {/* Stage 2: Chat & Explanation */}
      {repoId && (
        <section>
          <form onSubmit={handleAsk} style={{ display: 'flex', gap: 10, marginBottom: 30 }}>
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask a question (e.g. 'Where is authentication handled and how does it work?')"
              style={{
                flex: 1,
                padding: '12px 14px',
                borderRadius: 6,
                border: '1px solid #d1d5db',
                fontSize: '0.95rem',
                outline: 'none'
              }}
            />
            <button
              type="submit"
              disabled={asking || !question.trim()}
              style={{
                padding: '12px 24px',
                borderRadius: 6,
                background: asking ? '#9ca3af' : '#059669',
                color: '#fff',
                border: 'none',
                fontWeight: 600,
                cursor: asking ? 'not-allowed' : 'pointer'
              }}
            >
              {asking ? 'Thinking...' : 'Ask'}
            </button>
          </form>

          {asking && (
            <div style={{ color: '#6b7280', fontSize: '0.95rem', marginBottom: 20, fontStyle: 'italic' }}>
              Retrieving relevant code blocks and formulating explanation...
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            {chatHistory.map((entry, i) => (
              <div
                key={i}
                style={{
                  background: '#ffffff',
                  border: '1px solid #e5e7eb',
                  borderRadius: 8,
                  padding: 20,
                  boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
                }}
              >
                <div style={{ marginBottom: 14 }}>
                  <span style={{ fontWeight: 700, color: '#4b5563', fontSize: '0.9rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Question</span>
                  <p style={{ margin: '4px 0 0 0', fontSize: '1.05rem', fontWeight: 600, color: '#111827' }}>
                    {entry.question}
                  </p>
                </div>

                <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 14, marginBottom: 16 }}>
                  <span style={{ fontWeight: 700, color: '#4b5563', fontSize: '0.9rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Explanation</span>
                  <div style={{ color: '#374151', lineHeight: '1.7', fontSize: '0.98rem', marginTop: 6 }}>
                    <ReactMarkdown>{entry.answer}</ReactMarkdown>
                  </div>
                </div>

                {entry.sources && entry.sources.length > 0 && (
                  <div style={{ marginTop: 16, borderTop: '1px solid #f3f4f6', paddingTop: 14 }}>
                    <span style={{ fontWeight: 700, color: '#6b7280', fontSize: '0.85rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Referenced Source Files</span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                      {entry.sources.map((src, j) => (
                        <div
                          key={j}
                          style={{
                            background: '#f8fafc',
                            borderLeft: '4px solid #3b82f6',
                            borderTop: '1px solid #e2e8f0',
                            borderRight: '1px solid #e2e8f0',
                            borderBottom: '1px solid #e2e8f0',
                            padding: '10px 14px',
                            borderRadius: '0 6px 6px 0',
                            fontSize: '0.88rem'
                          }}
                        >
                          <div style={{ fontWeight: 600, color: '#1e293b' }}>
                            <code style={{ background: '#e2e8f0', padding: '2px 6px', borderRadius: 4, fontFamily: 'Consolas, Monaco, monospace' }}>
                              {src.filePath}
                            </code>
                            {src.startLine && (
                              <span style={{ color: '#64748b', marginLeft: 8 }}>
                                lines {src.startLine}–{src.endLine}
                              </span>
                            )}
                          </div>
                          {src.name && (
                            <div style={{ color: '#475569', marginTop: 4, fontSize: '0.83rem' }}>
                              {src.type}: <strong>{src.parentClassName ? `${src.parentClassName}.${src.name}` : src.name}</strong>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
