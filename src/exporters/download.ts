// Hand an export to the browser as a file download.
//
//   downloadText('take.csv', exportCSV(path), 'text/csv');
//   downloadText('take.py', exportBlender(path));
//   downloadText('take.jsx', exportAfterEffects(path));
//
// Browser-only by nature; outside one it throws rather than failing
// silently, so a Node caller finds out at the call site.

export function downloadText(
  filename: string,
  text: string,
  mimeType = 'text/plain;charset=utf-8',
): void {
  if (filename.trim() === '') {
    throw new RangeError('downloadText: filename must not be empty');
  }

  // Structural types instead of the DOM lib, so this file type-checks
  // in a Node-flavoured tsconfig too -- only the runtime needs a DOM.
  interface AnchorLike {
    href: string;
    download: string;
    click(): void;
    remove(): void;
  }
  interface DocumentLike {
    createElement(tag: 'a'): AnchorLike;
    body: { appendChild(node: AnchorLike): void } | null;
  }
  interface UrlLike {
    createObjectURL(blob: unknown): string;
    revokeObjectURL(url: string): void;
  }
  type BlobConstructor = new (parts: string[], options: { type: string }) => unknown;

  const globals = globalThis as {
    document?: DocumentLike;
    URL?: UrlLike;
    Blob?: BlobConstructor;
  };
  const { document, URL: urlApi, Blob: blobConstructor } = globals;
  if (!document || !urlApi || !blobConstructor || !document.body) {
    throw new Error('downloadText: no DOM available -- this only works in a browser');
  }

  const blob = new blobConstructor([text], { type: mimeType });
  const url = urlApi.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke on the next tick: revoking synchronously can cancel the
  // download in some browsers before it has read the blob.
  setTimeout(() => urlApi.revokeObjectURL(url), 0);
}
