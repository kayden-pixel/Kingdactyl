import { ApiError } from '../lib/api';
import { droppedFiles, uploadFile, type UploadItem } from '../lib/uploads';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { files as filesApi } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import type { FileContent, FileEntry } from '../lib/types';
import { formatBytes, formatDateTime, joinPath, parentPath } from '../lib/format';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  InlineError,
  Modal,
  SkeletonRows,
} from '../components/ui';
import {
  IconArchive,
  IconChevronLeft,
  IconDownload,
  IconFile,
  IconFolder,
  IconImage,
  IconMove,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconUpload,
} from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

type ModalKind = 'mkdir' | 'rename' | 'move' | 'delete' | 'extract' | null;

interface EditorState {
  path: string;
  content: string;
  original: string;
  language: FileContent['language'];
  truncated: boolean;
  modifiedAt: string;
}

function fileIconClass(entry: FileEntry): string {
  if (entry.type === 'directory') return 'directory';
  const lower = entry.name.toLowerCase();
  if (/\.(zip|tar|gz|tgz|rar|7z)$/.test(lower)) return 'archive';
  if (/\.(png|jpe?g|gif|webp|bmp)$/.test(lower)) return 'image';
  return '';
}

export function FileManagerPage() {
  const toast = useToast();
  const { can } = useAuth();

  const [cwd, setCwd] = useState('');
  const [modal, setModal] = useState<ModalKind>(null);
  const [modalTarget, setModalTarget] = useState<FileEntry | null>(null);
  const [inputValue, setInputValue] = useState('');
  const [secondValue, setSecondValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<FileEntry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const listing = useAsync(() => filesApi.list(cwd), [cwd]);

  const openModal = useCallback((kind: ModalKind, target?: FileEntry) => {
    setModal(kind);
    setModalTarget(target ?? null);
    setModalError(null);
    setInputValue('');
    setSecondValue('');
  }, []);

  const refresh = listing.reload;

  async function performAction(action: () => Promise<unknown>, successMessage: string) {
    setBusy(true);
    setModalError(null);
    try {
      await action();
      toast.success(successMessage);
      setModal(null);
      refresh();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The action failed.';
      setModalError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function openFile(entry: FileEntry) {
    if (entry.type === 'directory') {
      setCwd(entry.path);
      return;
    }
    setSaving(false);
    try {
      const content = await filesApi.read(entry.path);
      setEditor({
        path: content.path,
        content: content.content,
        original: content.content,
        language: content.language,
        truncated: content.truncated,
        modifiedAt: content.modifiedAt,
      });
      setEditorDirty(false);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The file could not be opened.');
    }
  }

  async function saveEditor() {
    if (!editor) return;
    setSaving(true);
    try {
      await filesApi.write(editor.path, editor.content);
      toast.success(`Saved ${editor.path}.`);
      setEditor({ ...editor, original: editor.content });
      setEditorDirty(false);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The file could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  async function uploadItems(items: UploadItem[]) {
    if (!items.length || busy || !can('files:write')) return;
    const controller = new AbortController(); uploadAbort.current = controller;
    setBusy(true);
    let completed = 0;
    try {
      for (const item of items) {
        if (controller.signal.aborted) throw new Error('Upload cancelled.');
        const destination = joinPath(cwd, item.relative);
        const directory = parentPath(destination);
        const progress = (percent: number) => setUploadProgress(`${completed + 1}/${items.length} · ${item.relative} · ${percent}%`);
        try { await uploadFile('files/upload', item.file, directory, controller.signal, progress); }
        catch (error) {
          if (!(error instanceof ApiError) || error.status !== 409 || !window.confirm(`Replace ${destination}? The existing file will be backed up.`)) throw error;
          await uploadFile('files/upload', item.file, directory, controller.signal, progress, true);
        }
        completed++;
      }
      toast.success(`Uploaded ${completed} file(s).`);
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Upload failed.'); }
    finally { setBusy(false); setUploadProgress(null); uploadAbort.current = null; refresh(); if (fileInputRef.current) fileInputRef.current.value = ''; if (folderInputRef.current) folderInputRef.current.value = ''; }
  }
  async function handleUpload(fileList: FileList | null) {
    await uploadItems(Array.from(fileList ?? []).map(file => ({ file, relative: file.webkitRelativePath || file.name })));
  }

  async function runSearch() {
    const term = searchTerm.trim();
    if (!term) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    try {
      const response = await filesApi.search(term, cwd);
      setSearchResults(response.results);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The search failed.');
    } finally {
      setSearching(false);
    }
  }

  const breadcrumbs = useMemo(() => {
    const parts = cwd.split('/').filter(Boolean);
    const crumbs: { label: string; path: string }[] = [{ label: 'root', path: '' }];
    let accumulated = '';
    for (const part of parts) {
      accumulated = accumulated ? `${accumulated}/${part}` : part;
      crumbs.push({ label: part, path: accumulated });
    }
    return crumbs;
  }, [cwd]);

  const entries = listing.data?.entries ?? [];
  const showSearch = searchResults !== null;

  return (
    <div className="page" onDragOver={event => { if (can('files:write')) event.preventDefault(); }} onDrop={event => { event.preventDefault(); if (event.dataTransfer.files.length) void droppedFiles(event.dataTransfer).then(uploadItems).catch(error => toast.error(String(error))); }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">File Manager</h1>
          <p className="page-description">
            Browse, edit and transfer the files in your server directory.
          </p>
        </div>
        <div className="page-actions">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="sr-only"
            aria-label="Upload files"
            onChange={(event) => void handleUpload(event.target.files)}
          />
          <Button onClick={() => fileInputRef.current?.click()} disabled={!can('files:write')} loading={busy}>
            <IconUpload size={14} />
            Upload
          </Button>
          <input ref={folderInputRef} type="file" multiple {...{ webkitdirectory: '' }} className="sr-only" aria-label="Upload folder" onChange={event => void handleUpload(event.target.files)} />
          <Button onClick={() => folderInputRef.current?.click()} disabled={!can('files:write') || busy}>Upload folder</Button>
          <Button onClick={() => openModal('mkdir')} disabled={!can('files:write')}>
            <IconPlus size={14} />
            New folder
          </Button>
          <Button variant="ghost" onClick={refresh}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      <p className="text-muted">Drop files, folders, ZIPs or JARs here to upload. Drag a file onto a folder to move it.</p>
      {uploadProgress && <div role="status" className="row gap-3"><span>{uploadProgress}</span><Button onClick={() => uploadAbort.current?.abort()}>Cancel uploads</Button></div>}
      <Card flush>
        <div className="card-header" style={{ flexWrap: 'wrap' }}>
          <nav className="breadcrumb" aria-label="Directory path">
            {breadcrumbs.map((crumb, index) => (
              <span key={crumb.path} className="row gap-1">
                {index > 0 && (
                  <span className="breadcrumb-sep" aria-hidden="true">
                    /
                  </span>
                )}
                {index === breadcrumbs.length - 1 ? (
                  <span className="crumb-current" aria-current="page">
                    {crumb.label}
                  </span>
                ) : (
                  <button type="button" onClick={() => setCwd(crumb.path)}>
                    {crumb.label}
                  </button>
                )}
              </span>
            ))}
          </nav>

          <form
            className="row gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void runSearch();
            }}
          >
            <div className="search-input" style={{ width: 240 }}>
              <IconSearch size={14} className="search-icon" />
              <input
                className="input"
                placeholder="Search files…"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                aria-label="Search for files"
              />
            </div>
            <Button size="sm" type="submit" loading={searching}>
              Search
            </Button>
            {showSearch && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSearchResults(null);
                  setSearchTerm('');
                }}
              >
                Clear
              </Button>
            )}
          </form>
        </div>

        {listing.error && (
          <div style={{ padding: 'var(--sp-4)' }}>
            <ErrorState error={listing.error} onRetry={refresh} />
          </div>
        )}

        {showSearch ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Path</th>
                  <th scope="col" className="text-right">
                    Size
                  </th>
                  <th scope="col" className="text-right">
                    Modified
                  </th>
                </tr>
              </thead>
              <tbody>
                {searchResults.length === 0 ? (
                  <tr>
                    <td colSpan={4}>
                      <EmptyState
                        title="No matches"
                        description={`Nothing in this directory tree matches “${searchTerm}”.`}
                      />
                    </td>
                  </tr>
                ) : (
                  searchResults.map((entry) => (
                    <tr key={entry.path} draggable={can('files:write')} onDragStart={event => { event.dataTransfer.setData('application/x-kingdactyl-path', entry.path); event.dataTransfer.setData('text/plain', entry.path); event.dataTransfer.effectAllowed = 'move'; }} onDragOver={event => { if (entry.type === 'directory') event.preventDefault(); }} onDrop={event => { const from = event.dataTransfer.getData('application/x-kingdactyl-path'); if (!from || entry.type !== 'directory' || !can('files:write')) return; event.preventDefault(); event.stopPropagation(); const name = from.split('/').pop()!; void filesApi.move(from, joinPath(entry.path, name)).then(() => { toast.success('Moved file.'); refresh(); }).catch(error => toast.error(error.message)); }}>
                      <td>
                        <span className="file-name-cell" draggable={can('files:write')} onDragStart={event => { event.dataTransfer.setData('application/x-kingdactyl-path', entry.path); event.dataTransfer.effectAllowed = 'move'; }}>
                          <span className={`file-icon ${fileIconClass(entry)}`}>
                            {entry.type === 'directory' ? (
                              <IconFolder size={14} />
                            ) : (
                              <IconFile size={14} />
                            )}
                          </span>
                          <span className="truncate">{entry.name}</span>
                        </span>
                      </td>
                      <td className="mono text-xs text-muted truncate">{entry.path}</td>
                      <td className="text-right mono text-xs">
                        {entry.type === 'directory' ? '—' : formatBytes(entry.size)}
                      </td>
                      <td className="text-right text-xs text-muted">{formatDateTime(entry.modifiedAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : listing.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <SkeletonRows rows={6} />
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col" className="text-right">
                    Size
                  </th>
                  <th scope="col" className="text-right">
                    Modified
                  </th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {cwd !== '' && (
                  <tr>
                    <td>
                      <button
                        type="button"
                        className="file-name-btn row gap-3"
                        onClick={() => setCwd(parentPath(cwd))}
                      >
                        <span className="file-icon directory">
                          <IconChevronLeft size={14} />
                        </span>
                        <span>..</span>
                      </button>
                    </td>
                    <td className="text-right text-muted">—</td>
                    <td className="text-right text-muted">—</td>
                    <td />
                  </tr>
                )}
                {entries.length === 0 ? (
                  <tr>
                    <td colSpan={4}>
                      <EmptyState
                        title="This directory is empty"
                        description="Upload a file or create a folder to get started."
                        icon={<IconFolder size={20} />}
                      />
                    </td>
                  </tr>
                ) : (
                  entries.map((entry) => (
                    <tr key={entry.path} draggable={can('files:write')} onDragStart={event => { event.dataTransfer.setData('application/x-kingdactyl-path', entry.path); event.dataTransfer.setData('text/plain', entry.path); event.dataTransfer.effectAllowed = 'move'; }} onDragOver={event => { if (entry.type === 'directory') event.preventDefault(); }} onDrop={event => { const from = event.dataTransfer.getData('application/x-kingdactyl-path'); if (!from || entry.type !== 'directory' || !can('files:write')) return; event.preventDefault(); event.stopPropagation(); const name = from.split('/').pop()!; void filesApi.move(from, joinPath(entry.path, name)).then(() => { toast.success('Moved file.'); refresh(); }).catch(error => toast.error(error.message)); }}>
                      <td>
                        <span className="file-name-cell" draggable={can('files:write')} onDragStart={event => { event.dataTransfer.setData('application/x-kingdactyl-path', entry.path); event.dataTransfer.effectAllowed = 'move'; }}>
                          <span className={`file-icon ${fileIconClass(entry)}`}>
                            {entry.type === 'directory' ? (
                              <IconFolder size={14} />
                            ) : entry.type === 'symlink' ? (
                              <IconMove size={14} />
                            ) : fileIconClass(entry) === 'image' ? (
                              <IconImage size={14} />
                            ) : fileIconClass(entry) === 'archive' ? (
                              <IconArchive size={14} />
                            ) : (
                              <IconFile size={14} />
                            )}
                          </span>
                          <button
                            type="button"
                            className="file-name-btn"
                            onClick={() => void openFile(entry)}
                            title={entry.linkTarget ?? entry.path}
                          >
                            {entry.name}
                          </button>
                        </span>
                      </td>
                      <td className="text-right mono text-xs">
                        {entry.type === 'directory' ? '—' : formatBytes(entry.size)}
                      </td>
                      <td className="text-right text-xs text-muted">
                        {formatDateTime(entry.modifiedAt)}
                      </td>
                      <td>
                        <div className="table-actions">
                          {entry.type === 'file' && (
                            <a
                              className="btn btn-ghost btn-sm btn-icon"
                              href={filesApi.downloadUrl(entry.path)}
                              aria-label={`Download ${entry.name}`}
                              title="Download"
                            >
                              <IconDownload size={14} />
                            </a>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            iconOnly
                            aria-label={`Rename ${entry.name}`}
                            title="Rename"
                            disabled={!can('files:write')}
                            onClick={() => {
                              setModalTarget(entry);
                              setInputValue(entry.name);
                              setModal('rename');
                            }}
                          >
                            <IconPencil size={14} />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            iconOnly
                            aria-label={`Move ${entry.name}`}
                            title="Move"
                            disabled={!can('files:write')}
                            onClick={() => {
                              setModalTarget(entry);
                              setInputValue(entry.path);
                              setModal('move');
                            }}
                          >
                            <IconMove size={14} />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            iconOnly
                            aria-label={`Delete ${entry.name}`}
                            title="Delete"
                            disabled={!can('files:delete')}
                            onClick={() => {
                              setModalTarget(entry);
                              setModal('delete');
                            }}
                          >
                            <IconTrash size={14} />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        <div className="pagination">
          <span>
            {showSearch
              ? `${searchResults?.length ?? 0} search result(s)`
              : `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`}
          </span>
          <span className="row gap-2">
            <Button size="sm" variant="ghost" onClick={() => openModal('extract')}>
              <IconArchive size={13} />
              Extract ZIP
            </Button>
          </span>
        </div>
      </Card>

      {editor && (
        <Card
          title={editor.path}
          subtitle={`Modified ${formatDateTime(editor.modifiedAt)} · ${editor.language.toUpperCase()}`}
          actions={
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEditor(null);
                  setEditorDirty(false);
                }}
              >
                Close
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void saveEditor()}
                loading={saving}
                disabled={!can('files:write') || !editorDirty}
              >
                Save
              </Button>
            </>
          }
        >
          {editor.truncated && (
            <div style={{ marginBottom: 'var(--sp-3)' }}>
              <InlineError>
                This file is larger than the editor limit and was truncated. Saving would overwrite
                the full file with the truncated content.
              </InlineError>
            </div>
          )}
          <CodeEditor
            value={editor.content}
            language={editor.language}
            onChange={(value) => {
              setEditor({ ...editor, content: value });
              setEditorDirty(value !== editor.original);
            }}
            readOnly={!can('files:write')}
          />
        </Card>
      )}

      {modal === 'mkdir' && (
        <Modal
          title="Create folder"
          description={`A new folder will be created inside ${cwd || 'the server root'}.`}
          onClose={() => setModal(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={busy}
                onClick={() =>
                  void performAction(() => filesApi.mkdir(joinPath(cwd, inputValue)), 'Folder created.')
                }
              >
                Create
              </Button>
            </>
          }
        >
          {modalError && <InlineError>{modalError}</InlineError>}
          <Field label="Folder name" htmlFor="mkdir-name" required>
            <input
              id="mkdir-name"
              className="input"
              value={inputValue}
              onChange={(event) => setInputValue(event.target.value)}
              autoFocus
            />
          </Field>
        </Modal>
      )}

      {modal === 'rename' && modalTarget && (
        <Modal
          title="Rename"
          description={`Rename ${modalTarget.path}.`}
          onClose={() => setModal(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={busy}
                onClick={() =>
                  void performAction(
                    () =>
                      filesApi.rename(
                        modalTarget.path,
                        joinPath(parentPath(modalTarget.path), inputValue),
                      ),
                    'File renamed.',
                  )
                }
              >
                Rename
              </Button>
            </>
          }
        >
          {modalError && <InlineError>{modalError}</InlineError>}
          <Field label="New name" htmlFor="rename-name" required>
            <input
              id="rename-name"
              className="input"
              value={inputValue}
              onChange={(event) => setInputValue(event.target.value)}
              autoFocus
            />
          </Field>
        </Modal>
      )}

      {modal === 'move' && modalTarget && (
        <Modal
          title="Move"
          description="Provide the destination path relative to the server root."
          onClose={() => setModal(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={busy}
                onClick={() =>
                  void performAction(
                    () => filesApi.move(modalTarget.path, inputValue),
                    'File moved.',
                  )
                }
              >
                Move
              </Button>
            </>
          }
        >
          {modalError && <InlineError>{modalError}</InlineError>}
          <Field label="Destination path" htmlFor="move-path" required>
            <input
              id="move-path"
              className="input mono"
              value={inputValue}
              onChange={(event) => setInputValue(event.target.value)}
              autoFocus
            />
          </Field>
        </Modal>
      )}

      {modal === 'delete' && modalTarget && (
        <Modal
          title="Delete"
          description={`Permanently delete ${modalTarget.path}? This cannot be undone.`}
          onClose={() => setModal(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={busy}
                onClick={() =>
                  void performAction(
                    () => filesApi.remove(modalTarget.path),
                    'Deleted.',
                  )
                }
              >
                <IconTrash size={14} />
                Delete
              </Button>
            </>
          }
        >
          {modalError && <InlineError>{modalError}</InlineError>}
          <p className="text-sm text-muted">
            {modalTarget.type === 'directory'
              ? 'Only empty directories can be deleted.'
              : 'A backup of the server directory is not created for deletions.'}
          </p>
        </Modal>
      )}

      {modal === 'extract' && (
        <Modal
          title="Extract ZIP archive"
          description="Extracts a ZIP archive inside the server directory."
          onClose={() => setModal(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={busy}
                onClick={() =>
                  void performAction(
                    () => filesApi.extract(inputValue, secondValue),
                    'Archive extracted.',
                  )
                }
              >
                Extract
              </Button>
            </>
          }
        >
          {modalError && <InlineError>{modalError}</InlineError>}
          <Field label="Archive path" htmlFor="extract-archive" required>
            <input
              id="extract-archive"
              className="input mono"
              placeholder="backups/archive.zip"
              value={inputValue}
              onChange={(event) => setInputValue(event.target.value)}
            />
          </Field>
          <Field
            label="Target directory"
            htmlFor="extract-target"
            hint="Leave empty to extract next to the archive."
          >
            <input
              id="extract-target"
              className="input mono"
              value={secondValue}
              onChange={(event) => setSecondValue(event.target.value)}
            />
          </Field>
        </Modal>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Editor                                                              */
/* ------------------------------------------------------------------ */

const KEYWORDS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off']);

function tokenize(line: string, language: FileContent['language']): { text: string; cls: string }[] {
  const tokens: { text: string; cls: string }[] = [];
  if (language === 'json') {
    const pattern = /("(?:\\.|[^"\\])*"\s*:)|("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?)|(\btrue\b|\bfalse\b|\bnull\b)|([{}[\],:])/g;
    let last = 0;
    let match = pattern.exec(line);
    while (match) {
      if (match.index > last) tokens.push({ text: line.slice(last, match.index), cls: '' });
      const [raw, key, str, num, bool, punct] = match;
      if (key) tokens.push({ text: raw, cls: 'tok-key' });
      else if (str) tokens.push({ text: raw, cls: 'tok-string' });
      else if (num) tokens.push({ text: raw, cls: 'tok-number' });
      else if (bool) tokens.push({ text: raw, cls: 'tok-bool' });
      else if (punct) tokens.push({ text: raw, cls: 'tok-punct' });
      last = match.index + raw.length;
      match = pattern.exec(line);
    }
    if (last < line.length) tokens.push({ text: line.slice(last), cls: '' });
    return tokens;
  }

  if (language === 'properties') {
    const commentIndex = line.indexOf('#') !== -1 ? line.indexOf('#') : line.indexOf('!');
    const body = commentIndex >= 0 ? line.slice(0, commentIndex) : line;
    const comment = commentIndex >= 0 ? line.slice(commentIndex) : '';
    const equals = body.indexOf('=');
    if (equals >= 0) {
      tokens.push({ text: body.slice(0, equals), cls: 'tok-key' });
      tokens.push({ text: '=', cls: 'tok-punct' });
      tokens.push({ text: body.slice(equals + 1), cls: 'tok-string' });
    } else {
      tokens.push({ text: body, cls: '' });
    }
    if (comment) tokens.push({ text: comment, cls: 'tok-comment' });
    return tokens;
  }

  if (language === 'yaml') {
    const comment = line.indexOf('#');
    const body = comment >= 0 ? line.slice(0, comment) : line;
    const commentText = comment >= 0 ? line.slice(comment) : '';
    const colon = body.indexOf(':');
    if (colon >= 0 && !/^\s/.test(body)) {
      tokens.push({ text: body.slice(0, colon), cls: 'tok-key' });
      tokens.push({ text: ':', cls: 'tok-punct' });
      const value = body.slice(colon + 1).trim();
      const cls = KEYWORDS.has(value.toLowerCase()) ? 'tok-bool' : 'tok-string';
      tokens.push({ text: body.slice(colon + 1), cls });
    } else {
      const value = body.trim();
      const cls = KEYWORDS.has(value.toLowerCase()) ? 'tok-bool' : value ? 'tok-string' : '';
      tokens.push({ text: body, cls });
    }
    if (commentText) tokens.push({ text: commentText, cls: 'tok-comment' });
    return tokens;
  }

  return [{ text: line, cls: '' }];
}

export function CodeEditor({
  value,
  language,
  onChange,
  readOnly = false,
}: {
  value: string;
  language: FileContent['language'];
  onChange: (value: string) => void;
  readOnly?: boolean;
}) {
  const [mode, setMode] = useState<'preview' | 'edit'>(readOnly ? 'preview' : 'edit');
  const lines = useMemo(() => value.split('\n'), [value]);

  useEffect(() => {
    if (readOnly) setMode('preview');
  }, [readOnly]);

  return (
    <div className="stack gap-3">
      <div className="row between gap-2">
        <div className="chip-row">
          <button
            type="button"
            className={`chip${mode === 'edit' ? ' active' : ''}`}
            onClick={() => setMode('edit')}
            aria-pressed={mode === 'edit'}
          >
            Edit
          </button>
          <button
            type="button"
            className={`chip${mode === 'preview' ? ' active' : ''}`}
            onClick={() => setMode('preview')}
            aria-pressed={mode === 'preview'}
          >
            Highlighted view
          </button>
        </div>
        <span className="text-xs text-muted">
          {lines.length} lines · {formatBytes(new Blob([value]).size)}
        </span>
      </div>

      {mode === 'edit' ? (
        <textarea
          className="textarea"
          style={{ minHeight: 420 }}
          value={value}
          readOnly={readOnly}
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          aria-label="File contents"
        />
      ) : (
        <div className="editor" style={{ maxHeight: 480, overflow: 'auto' }}>
          <div className="editor-code">
            {lines.map((line, index) => (
              <div className="editor-line" key={index}>
                <span className="editor-gutter">{index + 1}</span>
                <span className="editor-text">
                  {tokenize(line, language).map((token, tokenIndex) => (
                    <span key={tokenIndex} className={token.cls}>
                      {token.text}
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
