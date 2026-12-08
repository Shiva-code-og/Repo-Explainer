import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import api from './api/axios';
import './App.css';

const storageKey = 'repo_explainer_session_v1';
const prompts = [
  ['Project structure', 'How is this project structured?'],
  ['Entry point', 'Where does the application start?'],
  ['Dependencies', 'Which dependencies does it use?']
];

function normalizeRepoInput(value) {
  const input = value.trim();
  if (/^[\w-]+\/[\w.-]+\/?$/.test(input)) return 'https://github.com/' + input;
  if (/^(?:www\.)?github\.com\//i.test(input)) return 'https://' + input;
  return input;
}

function repositoryName(url) {
  return url?.replace(/^https:\/\/(?:www\.)?github\.com\//i, '') || 'Repository';
}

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
      <h3>Sources <span>{entry.sources.length}</span></h3>
      {entry.sources.map((source, position) => {
        const url = sourceUrl(index?.repoUrl, entry.revision, source);
        return (
          <details key={position}>
            <summary>
              <span className="citation">{source.id || position + 1}</span>
              <code>{source.filePath}</code>
              <span className="source-lines">L{source.startLine}&ndash;{source.endLine}</span>
            </summary>
            {url && <a href={url} target="_blank" rel="noreferrer">Open on GitHub &#8599;</a>}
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
  const repoInput = useRef(null);
  const questionInput = useRef(null);
  const focusComposer = useRef(false);

  useEffect(() => {
    if (!busy && !missingIndex && focusComposer.current) {
      focusComposer.current = false;
      questionInput.current?.focus();
    }
  }, [busy, missingIndex]);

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
      const { data } = await api.post('/repos/ingest', { repoUrl: normalizeRepoInput(url), forceRefresh }, { timeout: 360000 });
      if (!forceRefresh && data.repoId !== index?.repoId) {
        setHistory([]);
        setQuestion('');
      }
      setIndex(data);
      setRepoUrl(data.repoUrl);
      setQueryError('');
      setMissingIndex(false);
      focusComposer.current = true;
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
      focusComposer.current = true;
    } catch (error) {
      setQuestion(text);
      const indexExpired = error.response?.status === 404;
      setMissingIndex(indexExpired);
      focusComposer.current = !indexExpired;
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

  const rebuild = () => indexRepository(index.repoUrl, true);

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#workspace-title">
          <span className="brand-icon" aria-hidden="true">&lt;/&gt;</span> Repo Explainer
        </a>
        <a className="repo-shortcut" href="#repo-url">Repository settings</a>
      </header>

      <main className={index ? 'workspace has-index' : 'workspace'}>
        <aside className="repository" aria-label="Repository settings">
          <h2>Repository</h2>
          <form onSubmit={event => { event.preventDefault(); indexRepository(repoUrl); }}>
            <label htmlFor="repo-url">Public GitHub URL</label>
            <input ref={repoInput} id="repo-url" type="text" inputMode="url" placeholder="github.com/owner/repo"
              value={repoUrl} onChange={event => setRepoUrl(event.target.value)}
              autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={250} disabled={busy} required />
            <button className="primary full" disabled={busy || !repoUrl.trim()}>
              {indexing ? 'Opening repository...' : 'Open repository'}
            </button>
          </form>
          {indexError && <p role="alert" className="error">{indexError}</p>}
          {indexing && <p role="status" className="repo-progress"><span className="spinner" aria-hidden="true" />
            Cloning and indexing the repository&hellip;
          </p>}
          {index && (
            <div className="active-repo">
              <div className="repo-state"><span className={missingIndex ? 'status-dot stale' : 'status-dot'} />
                {missingIndex ? 'Index unavailable' : 'Indexed repository'}
              </div>
              <strong>{repositoryName(index.repoUrl)}</strong>
              <p className="repo-meta">
                {Number.isFinite(index.totalChunks) && <span>{index.totalChunks.toLocaleString()} excerpts</span>}
                {index.revision && <code title={index.revision}>{index.revision.slice(0, 7)}</code>}
              </p>
              <button type="button" className="secondary full" disabled={busy || !index.repoUrl}
                onClick={rebuild}>{missingIndex ? 'Rebuild index' : 'Refresh index'}</button>
            </div>
          )}
          {history.length > 0 && (
            <nav className="history-nav" aria-label="Previous questions">
              <h3>Previous questions</h3>
              <ol>
                {history.map((entry, position) => (
                  <li key={position}>
                    <a href={`#question-${position + 1}`} title={entry.question}>{entry.question}</a>
                  </li>
                ))}
              </ol>
            </nav>
          )}
        </aside>

        <section className="conversation" aria-labelledby="workspace-title">
          <div className="conversation-header">
            <div className="workspace-title">
              <h1 id="workspace-title">Ask your codebase</h1>
              {index && <p>{repositoryName(index.repoUrl)}</p>}
            </div>
            {history.length > 0 && <button type="button" className="secondary" disabled={busy}
              onClick={clearConversation}>Clear chat</button>}
          </div>
          <div className="messages" ref={messages} role="region" aria-label="Conversation" tabIndex={0}>
            {!history.length && !pending && (
              <div className="empty">
                <span className="empty-icon" aria-hidden="true">&lt;/&gt;</span>
                <h2>{missingIndex ? 'Reopen your repository' : index ? 'Explore your codebase' : 'Start with a repository'}</h2>
                <p>{missingIndex ? 'Rebuild the index to continue asking questions.' : index
                  ? 'Ask a question or choose a starting point below.'
                  : 'Paste a public GitHub URL or enter an owner and repository name.'}</p>
                {!index && <button type="button" className="secondary" disabled={busy}
                  onClick={() => repoInput.current?.focus()}>Enter a GitHub URL</button>}
                {index && !missingIndex && <div className="suggestions">
                  {prompts.map(([label, prompt]) => (
                    <button type="button" key={prompt} className="secondary" aria-label={prompt}
                      disabled={busy} onClick={() => ask(prompt)}>
                      <strong>{label}</strong><span>{prompt}</span>
                    </button>
                  ))}
                </div>}
              </div>
            )}
            {history.map((entry, position) => (
              <article id={`question-${position + 1}`} key={position} className="exchange">
                <p className="question">{entry.question}</p>
                <div className="answer">
                  <ReactMarkdown skipHtml disallowedElements={['img', 'a']} unwrapDisallowed>{entry.answer}</ReactMarkdown>
                  <Sources entry={entry} index={index} />
                </div>
              </article>
            ))}
            {pending && <div className="exchange"><p className="question">{pending}</p>
              <p role="status" className="answer-progress"><span className="spinner" aria-hidden="true" />
                Searching the repository&hellip;
              </p>
            </div>}
          </div>
          <form className="composer" onSubmit={event => { event.preventDefault(); ask(question); }}>
            {queryError && <div className="query-feedback">
              <p role="alert" className="error">{missingIndex ? 'This index has expired. Rebuild it to retry your question.' : queryError}</p>
              {missingIndex && <button type="button" className="secondary" disabled={busy || !index?.repoUrl}
                onClick={rebuild}>Rebuild and continue</button>}
            </div>}
            <label htmlFor="question">Your question</label>
            <div className="composer-row">
              <textarea ref={questionInput} id="question" rows={2} maxLength={2000} value={question}
                onChange={event => setQuestion(event.target.value)} disabled={!index || busy || missingIndex}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    ask(question);
                  }
                }}
                placeholder={index ? 'Ask about a file, feature, or implementation...' : 'Open a repository to start asking questions'} />
              <button className="primary" disabled={!index || busy || missingIndex || !question.trim()}>
                Ask <span aria-hidden="true">&uarr;</span>
              </button>
            </div>
            {index && !missingIndex && <div className="composer-hint"><span>Enter to send &middot; Shift+Enter for a new line</span>
              {question.length >= 1800 && <span>{question.length.toLocaleString()} / 2,000</span>}
            </div>}
          </form>
        </section>
      </main>
    </>
  );
}
