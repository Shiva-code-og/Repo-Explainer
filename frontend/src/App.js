import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import api from './api/axios';
import './App.css';

const storageKey = 'repo_explainer_session_v1';
const prompts = ['How is this project structured?', 'Where does the application start?', 'Which dependencies does it use?'];

function loadSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey)) || {};
    return {
      repoUrl: typeof saved.repoUrl === 'string' ? saved.repoUrl : '',
      index: saved.repoId ? { repoId: saved.repoId, repoUrl: saved.repoUrl, ...saved.ingestInfo } : null,
      history: Array.isArray(saved.chatHistory) ? saved.chatHistory : []
    };
  } catch {
    return { repoUrl: '', index: null, history: [] };
  }
}

function sourceUrl(repoUrl, revision, source) {
  if (!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/i.test(repoUrl || '') ||
      !/^[a-f0-9]{40}$/i.test(revision || '') || source.type === 'overview') return null;
  const path = source.filePath.split('/').map(encodeURIComponent).join('/');
  return `${repoUrl}/blob/${revision}/${path}#L${source.startLine}-L${source.endLine}`;
}

function Sources({ entry, index }) {
  if (!entry.sources?.length) return null;
  return (
    <div className="sources">
      <h3>Retrieved excerpts</h3>
      {entry.sources.map((source, position) => {
        const url = sourceUrl(index?.repoUrl, entry.revision, source);
        return (
          <details key={position}>
            <summary><span className="citation">{source.id || position + 1}</span> <code>{source.filePath}</code>
              <span className="muted"> · lines {source.startLine}–{source.endLine}</span>
            </summary>
            {url && <a href={url} target="_blank" rel="noreferrer">Open on GitHub ↗</a>}
            {source.code && <pre><code>{source.code}</code></pre>}
          </details>
        );
      })}
    </div>
  );
}

export default function App() {
  const [saved] = useState(loadSession);
  const [repoUrl, setRepoUrl] = useState(saved.repoUrl);
  const [index, setIndex] = useState(saved.index);
  const [history, setHistory] = useState(saved.history);
  const [question, setQuestion] = useState('');
  const [indexing, setIndexing] = useState(false);
  const [pending, setPending] = useState('');
  const [indexError, setIndexError] = useState('');
  const [queryError, setQueryError] = useState('');
  const [missingIndex, setMissingIndex] = useState(false);
  const busy = indexing || Boolean(pending);
  const messages = useRef(null);

  useEffect(() => {
    const panel = messages.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [pending, history.length]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        repoUrl: index?.repoUrl || repoUrl,
        repoId: index?.repoId,
        ingestInfo: index,
        chatHistory: history.slice(-12)
      }));
    } catch {
      // The workspace remains usable if browser storage is unavailable.
    }
  }, [index, repoUrl, history]);

  async function indexRepository(url, forceRefresh = false) {
    if (!url?.trim() || busy) return;
    setIndexing(true);
    setIndexError('');
    try {
      const { data } = await api.post('/repos/ingest', { repoUrl: url.trim(), forceRefresh }, { timeout: 360000 });
      if (data.repoId !== index?.repoId) {
        setHistory([]);
        setQuestion('');
      }
      setIndex(data);
      setRepoUrl(data.repoUrl);
      setQueryError('');
      setMissingIndex(false);
    } catch (error) {
      setIndexError(error.response?.data?.error || 'Indexing did not respond. Try opening the repository again.');
    } finally {
      setIndexing(false);
    }
  }

  async function ask(value) {
    const text = value.trim();
    if (!index || busy || missingIndex || !text) return;
    setPending(text);
    setQuestion('');
    setQueryError('');
    try {
      const { data } = await api.post('/repos/query', { repoId: index.repoId, question: text });
      setHistory(previous => [...previous, { question: text, ...data }]);
    } catch (error) {
      setQuestion(text);
      setMissingIndex(error.response?.status === 404);
      setQueryError(error.response?.data?.error || 'The request did not respond. Your question is ready to retry.');
    } finally {
      setPending('');
    }
  }

  function clearConversation() {
    setHistory([]);
    setQuestion('');
    setQueryError('');
  }

  return (
    <>
      <header className="topbar">
        <div className="brand"><span className="brand-icon" aria-hidden="true">&lt;/&gt;</span> Repo Explainer</div>
        <a href="#repository">Repository</a>
      </header>
      <main className="workspace">
        <aside className="repository panel" id="repository">
          <h2>Repository</h2>
          <form onSubmit={event => { event.preventDefault(); indexRepository(repoUrl); }}>
            <label htmlFor="repo-url">Public GitHub URL</label>
            <input id="repo-url" type="url" placeholder="https://github.com/owner/repo" value={repoUrl}
              onChange={event => setRepoUrl(event.target.value)} autoComplete="off" maxLength={250} disabled={busy} required />
            <button className="primary full" disabled={busy || !repoUrl.trim()}>
              {indexing ? 'Indexing repository…' : 'Open repository'}
            </button>
          </form>
          {indexError && <p role="alert" className="error">{indexError}</p>}
          {indexing && <p role="status" className="muted">Cloning and indexing can take a few minutes.</p>}
          {index && (
            <div className="active-repo">
              <p className="eyebrow">{missingIndex ? 'Index unavailable' : 'Active repository'}</p>
              <strong>{index.repoUrl?.replace(/^https:\/\/(?:www\.)?github\.com\//i, '') || 'Repository'}</strong>
              <p className="muted">{index.totalChunks?.toLocaleString()} excerpts{index.revision && ` · ${index.revision.slice(0, 7)}`}</p>
              <button type="button" className="secondary full" disabled={busy || !index.repoUrl}
                onClick={() => indexRepository(index.repoUrl, true)}>{missingIndex ? 'Rebuild index' : 'Refresh index'}</button>
            </div>
          )}
        </aside>

        <section className="conversation panel" aria-labelledby="workspace-title">
          <div className="conversation-header">
            <h1 id="workspace-title">Ask your codebase</h1>
            {history.length > 0 && <button type="button" className="secondary" disabled={busy}
              onClick={clearConversation}>Clear chat</button>}
          </div>
          <div className="messages" ref={messages}>
            {!history.length && !pending && (
              <div className="empty">
                <span className="empty-icon" aria-hidden="true">&lt;/&gt;</span>
                <h2>{index ? 'What would you like to know?' : 'Start with a repository'}</h2>
                <p>{index ? 'Ask about the code and open the excerpts behind the answer.' :
                  'Open a public GitHub repository to get answers you can trace back to the code.'}</p>
                {index && !missingIndex && <div className="suggestions">
                  {prompts.map(prompt => <button type="button" key={prompt} className="secondary"
                    disabled={busy} onClick={() => ask(prompt)}>{prompt}</button>)}
                </div>}
              </div>
            )}
            {history.map((entry, position) => (
              <article key={position} className="exchange">
                <p className="question">{entry.question}</p>
                <div className="answer">
                  <ReactMarkdown skipHtml disallowedElements={['img', 'a']} unwrapDisallowed>{entry.answer}</ReactMarkdown>
                  <Sources entry={entry} index={index} />
                </div>
              </article>
            ))}
            {pending && <div className="exchange"><p className="question">{pending}</p>
              <p role="status" className="muted">Searching the index and writing an answer…</p></div>}
          </div>
          <form className="composer" onSubmit={event => { event.preventDefault(); ask(question); }}>
            {queryError && <p role="alert" className="error">{queryError}</p>}
            <label htmlFor="question">Your question</label>
            <div className="composer-row">
              <textarea id="question" rows={2} maxLength={2000} value={question}
                onChange={event => setQuestion(event.target.value)} disabled={!index || busy || missingIndex}
                placeholder={index ? 'Ask about a file, feature, or implementation…' : 'Open a repository to start asking questions'} />
              <button className="primary" disabled={!index || busy || missingIndex || !question.trim()}>Ask <span aria-hidden="true">↑</span></button>
            </div>
          </form>
        </section>
      </main>
    </>
  );
}
