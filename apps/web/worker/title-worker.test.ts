import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { escapeHtmlText, injectTitle, parseAppRoute, type TitleWorkerEnv } from './title-worker';

const DOCUMENT_ID = '3f2b8c1e-7a4d-4e9b-9c2a-1d2e3f4a5b6c';
const PREVIEW_URL = 'https://preview.service.test.invalid/previews';
const SHELL =
  '<!doctype html><html lang="fr"><head><meta charset="utf-8" /><title>Macro</title></head>' +
  '<body><div id="root"></div></body></html>';

function makeEnv(overrides: Partial<TitleWorkerEnv> = {}) {
  const assetsFetch = vi.fn(async () => new Response(SHELL, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  const env: TitleWorkerEnv = {
    ASSETS: { fetch: assetsFetch },
    PREVIEW_URL,
    ...overrides,
  };
  return { env, assetsFetch };
}

function appRequest(path: string, init?: RequestInit): Request {
  return new Request(`https://app.example.test${path}`, init);
}

function stubPreview(body: unknown, status = 200) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('parseAppRoute', () => {
  it('matches /app/<block>/<uuid> with and without a trailing slash', () => {
    expect(parseAppRoute(`/app/md/${DOCUMENT_ID}`)).toEqual({ block: 'md', documentId: DOCUMENT_ID });
    expect(parseAppRoute(`/app/md/${DOCUMENT_ID}/`)).toEqual({ block: 'md', documentId: DOCUMENT_ID });
  });

  it('rejects other shapes and file requests', () => {
    expect(parseAppRoute('/')).toBeNull();
    expect(parseAppRoute('/app')).toBeNull();
    expect(parseAppRoute('/app/md')).toBeNull();
    expect(parseAppRoute('/app/md/a/b')).toBeNull();
    expect(parseAppRoute(`/app/md/${DOCUMENT_ID}.png`)).toBeNull();
    expect(parseAppRoute('/assets/index-abc.js')).toBeNull();
  });
});

describe('escapeHtmlText and injectTitle', () => {
  it('escapes &, < and > in the title text', () => {
    expect(escapeHtmlText('a & <b>c</b>')).toBe('a &amp; &lt;b&gt;c&lt;/b&gt;');
  });

  it('replaces only the first head tag, keeping the rest of the shell', () => {
    const out = injectTitle(SHELL, 'Note');
    expect(out).toContain('<head><title data-sm="">Macro - Note</title><meta charset="utf-8" />');
    expect(out.match(/<head/g)).toHaveLength(1);
    expect(out.match(/<body>/g)).toHaveLength(1);
  });

  it('does not treat <header> as <head>', () => {
    const template = '<html><header>x</header><head></head></html>';
    expect(injectTitle(template, 'T')).toBe(
      '<html><header>x</header><head><title data-sm="">Macro - T</title></head></html>'
    );
  });
});

describe('worker fetch', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('returns the bare shell without a preview lookup for /app/chat/<uuid>', async () => {
    const fetchMock = stubPreview({ previews: [] });
    const { env } = makeEnv();

    const res = await worker.fetch(appRequest(`/app/chat/${DOCUMENT_ID}`), env);

    expect(await res.text()).toBe(SHELL);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the bare shell without a preview lookup for /app/channel/<uuid>', async () => {
    const fetchMock = stubPreview({ previews: [] });
    const { env } = makeEnv();

    const res = await worker.fetch(appRequest(`/app/channel/${DOCUMENT_ID}`), env);

    expect(await res.text()).toBe(SHELL);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('injects the document name as the title when the preview is found', async () => {
    const fetchMock = stubPreview({ previews: [{ document_name: 'Plan Q3' }] });
    const { env } = makeEnv();

    const res = await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env);

    expect(await res.text()).toContain('<head><title data-sm="">Macro - Plan Q3</title><meta charset="utf-8" />');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(PREVIEW_URL);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body as string)).toEqual({ document_ids: [DOCUMENT_ID] });
  });

  it('uses the default title when the document has no name', async () => {
    stubPreview({ previews: [{ document_name: null }] });
    const { env } = makeEnv();

    const res = await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env);

    expect(await res.text()).toContain('<title data-sm="">Macro - AI Workspace</title>');
  });

  it('falls back to the bare shell when the preview request fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('network down');
    }));
    const { env } = makeEnv();

    const res = await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SHELL);
    expect(console.error).toHaveBeenCalled();
  });

  it('falls back to the bare shell when the preview has no matching entry', async () => {
    stubPreview({ previews: [] });
    const { env } = makeEnv();

    const res = await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env);

    expect(await res.text()).toBe(SHELL);
  });

  it('falls back to the bare shell when the preview body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>oops</html>', { status: 502 })));
    const { env } = makeEnv();

    const res = await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env);

    expect(await res.text()).toBe(SHELL);
  });

  it('escapes HTML in the document name', async () => {
    stubPreview({ previews: [{ document_name: '<img src=x onerror="alert(1)"> & Tom' }] });
    const { env } = makeEnv();

    const body = await (await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env)).text();

    expect(body).toContain(
      '<title data-sm="">Macro - &lt;img src=x onerror="alert(1)"&gt; &amp; Tom</title>'
    );
    expect(body).not.toContain('<img src=x');
  });

  it('inserts "$" replacement patterns in the name literally', async () => {
    stubPreview({ previews: [{ document_name: "Budget $& $' $1" }] });
    const { env } = makeEnv();

    const body = await (await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env)).text();

    expect(body).toContain("<title data-sm=\"\">Macro - Budget $&amp; $' $1</title>");
    expect(body.match(/<body>/g)).toHaveLength(1);
  });

  it('returns the bare shell and logs when PREVIEW_URL is not configured', async () => {
    const fetchMock = stubPreview({ previews: [{ document_name: 'Plan' }] });
    const { env } = makeEnv({ PREVIEW_URL: undefined });

    const res = await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env);

    expect(await res.text()).toBe(SHELL);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it('passes other paths to the assets binding unchanged', async () => {
    const fetchMock = stubPreview({ previews: [{ document_name: 'Plan' }] });
    const { env, assetsFetch } = makeEnv();
    const request = appRequest('/assets/index-abc.js');

    const res = await worker.fetch(request, env);

    expect(assetsFetch).toHaveBeenCalledWith(request);
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes file requests under /app to the assets binding', async () => {
    const { env, assetsFetch } = makeEnv();
    const request = appRequest(`/app/md/${DOCUMENT_ID}.png`);

    await worker.fetch(request, env);

    expect(assetsFetch).toHaveBeenCalledWith(request);
  });

  it('passes non-GET requests on app routes to the assets binding', async () => {
    const { env, assetsFetch } = makeEnv();
    const request = appRequest(`/app/md/${DOCUMENT_ID}`, { method: 'POST' });

    await worker.fetch(request, env);

    expect(assetsFetch).toHaveBeenCalledWith(request);
  });

  it('reads the shell from /app/index.html in the assets binding', async () => {
    stubPreview({ previews: [{ document_name: 'Plan' }] });
    const { env, assetsFetch } = makeEnv();

    await worker.fetch(appRequest(`/app/md/${DOCUMENT_ID}`), env);

    const shellRequest = (assetsFetch.mock.calls as unknown as Array<[Request]>)[0][0];
    expect(shellRequest.url).toBe('https://app.example.test/app/index.html');
  });

  it('serves the shell for an unknown client route under /app', async () => {
    const assetsFetch = vi.fn(async (input: Request | string | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === '/app/index.html') {
        return new Response(SHELL, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      return new Response('Not Found', { status: 404 });
    });
    const env: TitleWorkerEnv = { ASSETS: { fetch: assetsFetch } };

    const res = await worker.fetch(appRequest('/app/some/client/route'), env);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toBe(SHELL);
  });

  it('keeps the 404 for a missing file under /app', async () => {
    const assetsFetch = vi.fn(async () => new Response('Not Found', { status: 404 }));
    const env: TitleWorkerEnv = { ASSETS: { fetch: assetsFetch } };

    const res = await worker.fetch(appRequest('/app/assets/missing-abc.js'), env);

    expect(res.status).toBe(404);
    expect(assetsFetch).toHaveBeenCalledTimes(1);
  });
});
