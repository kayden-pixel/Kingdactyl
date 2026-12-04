import { ApiError } from './api';
export interface UploadItem { file: File; relative: string }
export function uploadFile(endpoint: string, file: File, directory: string, signal: AbortSignal, progress: (percent: number) => void, overwrite = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    if (signal.aborted) { reject(new Error('Upload cancelled.')); return; }
    xhr.open('POST', '/api/' + endpoint);
    xhr.withCredentials = true;
    signal.addEventListener('abort', abort, { once: true });
    const clean = () => signal.removeEventListener('abort', abort);
    xhr.upload.onprogress = event => { if (event.lengthComputable) progress(Math.round(event.loaded / event.total * 100)); };
    xhr.onerror = () => { clean(); reject(new Error('Upload connection failed.')); };
    xhr.onabort = () => { clean(); reject(new Error('Upload cancelled. Completed files remain on the server.')); };
    xhr.onload = () => {
      clean();
      if (xhr.status >= 200 && xhr.status < 300) { resolve(); return; }
      let message = 'Upload failed (' + xhr.status + ').';
      try { message = JSON.parse(xhr.responseText).message || message; } catch { /* non JSON response */ }
      reject(new ApiError(xhr.status, 'upload_error', message));
    };
    const form = new FormData();
    form.append('path', directory);
    form.append('overwrite', String(overwrite));
    form.append('file', file, file.name);
    xhr.send(form);
  });
}
// Read all batches: browsers may return only the first 100 directory entries per read.
export async function droppedFiles(transfer: DataTransfer): Promise<UploadItem[]> {
  type Entry = { isFile: boolean; isDirectory: boolean; name: string; file: (ok: (f: File) => void, fail: (e: unknown) => void) => void; createReader: () => { readEntries: (ok: (es: Entry[]) => void, fail: (e: unknown) => void) => void } };
  const roots = Array.from(transfer.items).map(item => (item as unknown as { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.());
  if (!roots.some(Boolean)) return Array.from(transfer.files).map(file => ({ file, relative: file.name }));
  const result: UploadItem[] = [];
  async function walk(entry: Entry, parent: string): Promise<void> {
    const relative = parent + entry.name;
    if (entry.isFile) { const file = await new Promise<File>((ok, fail) => entry.file(ok, fail)); result.push({ file, relative }); }
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) { const batch = await new Promise<Entry[]>((ok, fail) => reader.readEntries(ok, fail)); if (!batch.length) break; for (const child of batch) await walk(child, relative + '/'); }
    }
  }
  for (const root of roots) if (root) await walk(root, '');
  return result;
}
