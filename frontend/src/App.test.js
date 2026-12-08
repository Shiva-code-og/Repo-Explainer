import { fireEvent, render, screen } from '@testing-library/react';
import App from './App';
import api from './api/axios';

jest.mock('./api/axios', () => ({ post: jest.fn() }));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }) => children }));

beforeEach(() => {
  localStorage.clear();
  api.post.mockReset();
});

test('opens a repository, asks a question, and exposes its commit permalink', async () => {
  const repoUrl = 'https://github.com/example/project';
  const revision = 'a'.repeat(40);
  api.post.mockResolvedValueOnce({ data: { repoUrl, repoId: 'repo_test', revision, totalChunks: 2 } });
  api.post.mockResolvedValueOnce({ data: {
    answer: 'The entry point is in src/index.js [1].',
    revision,
    sources: [{ id: 1, filePath: 'src/index.js', startLine: 1, endLine: 3, code: 'start();' }]
  } });

  render(<App />);
  expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Public GitHub URL'), { target: { value: repoUrl } });
  fireEvent.click(screen.getByRole('button', { name: 'Open repository' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Where does the application start?' }));
  expect(await screen.findByText('The entry point is in src/index.js [1].')).toBeInTheDocument();
  fireEvent.click(screen.getByText('src/index.js'));
  expect(screen.getByRole('link', { name: /open on github/i }))
    .toHaveAttribute('href', `${repoUrl}/blob/${revision}/src/index.js#L1-L3`);
});

test('preserves a draft when its request fails', async () => {
  const repoUrl = 'https://github.com/example/project';
  localStorage.setItem('repo_explainer_session_v1', JSON.stringify({ repoUrl, repoId: 'repo_test' }));
  api.post.mockRejectedValueOnce({ response: { status: 503, data: { error: 'Try again shortly.' } } });

  render(<App />);
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'How does it start?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Try again shortly.');
  expect(screen.getByLabelText('Your question')).toHaveValue('How does it start?');
});

test('opens a shorthand repository and rebuilds an expired index without losing the question', async () => {
  const repoUrl = 'https://github.com/example/project';
  const index = { repoUrl, repoId: 'repo_test', totalChunks: 2 };
  api.post.mockResolvedValueOnce({ data: index });
  api.post.mockRejectedValueOnce({ response: { status: 404 } });
  api.post.mockResolvedValueOnce({ data: { ...index, repoId: 'repo_rebuilt' } });

  render(<App />);
  fireEvent.change(screen.getByLabelText('Public GitHub URL'), { target: { value: 'example/project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open repository' }));
  await screen.findByText('Indexed repository');
  expect(api.post.mock.calls[0][1]).toEqual({ repoUrl, forceRefresh: false });

  const question = screen.getByLabelText('Your question');
  fireEvent.change(question, { target: { value: 'Where does it start?' } });
  fireEvent.keyDown(question, { key: 'Enter', shiftKey: true });
  expect(api.post).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(question, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild and continue' }));
  await screen.findByText('Indexed repository');
  expect(api.post.mock.calls[2][1]).toEqual({ repoUrl, forceRefresh: true });
  expect(question).toBeEnabled();
  expect(question).toHaveValue('Where does it start?');
});
