/**
 * Cloudflare Worker port of infra/stacks/web-app/appRouteLambda/index.mjs.
 *
 * Serves /app/<block>/<documentId> with the document title injected into the
 * SPA shell (/app/index.html). Other requests go to the static assets binding.
 * Unknown GET paths under /app fall back to the shell (the assets binding is
 * configured with not_found_handling "none", so the 404 reaches this code).
 *
 * Bindings expected (see the wrangler snippet in the report):
 * - ASSETS: the static assets binding (assets.binding = "ASSETS").
 * - PREVIEW_URL: the document preview service endpoint. Never hard-coded.
 */

export interface AssetsBinding {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export interface TitleWorkerEnv {
  ASSETS: AssetsBinding;
  PREVIEW_URL?: string;
}

export interface AppRoute {
  block: string;
  documentId: string;
}

const DEFAULT_TITLE = 'AI Workspace';
// The build is served under /app (vite base), so the SPA shell lives there.
const SHELL_PATH = '/app/index.html';
const PREVIEW_TIMEOUT_MS = 3000;
// Blocks that always serve the bare shell, without a preview lookup.
const SHELL_ONLY_BLOCKS = new Set(['chat', 'channel']);
const APP_ROUTE = /^\/app\/([^/]+)\/([^/]+)\/?$/;
const HEAD_OPEN_TAG = /<head\b[^>]*>/i;

/** Matches /app/<block>/<uuid>. Returns null for anything else. */
export function parseAppRoute(pathname: string): AppRoute | null {
  const match = APP_ROUTE.exec(pathname);
  if (!match) return null;
  const [, block, documentId] = match;
  // A last segment with a dot is a file request: let the assets binding answer it.
  if (documentId.includes('.')) return null;
  return { block, documentId };
}

/** Same escaping as the Lambda: text content only (&, <, >). */
export function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Replaces the first <head> opening tag with a <head> carrying the title.
 * The replacer is a function so that "$&", "$'" and similar sequences in a
 * document name are inserted literally (a string replacement would expand them).
 */
export function injectTitle(template: string, title: string): string {
  const headWithTitle = `<head><title data-sm="">Macro - ${escapeHtmlText(title)}</title>`;
  return template.replace(HEAD_OPEN_TAG, () => headWithTitle);
}

async function fetchDocumentName(env: TitleWorkerEnv, documentId: string): Promise<string | null> {
  if (!env.PREVIEW_URL) {
    throw new Error('PREVIEW_URL is not configured');
  }
  const preview = await fetch(env.PREVIEW_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ document_ids: [documentId] }),
    signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
  });
  const result = (await preview.json()) as {
    previews: Array<{ document_name?: string | null }>;
  };
  // Throws when previews is missing or empty, which falls back to the bare shell.
  return result.previews[0].document_name ?? null;
}

function htmlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function fetchShell(request: Request, env: TitleWorkerEnv): Promise<Response> {
  return env.ASSETS.fetch(new Request(new URL(SHELL_PATH, request.url), { method: 'GET' }));
}

/**
 * Serves a GET under /app that the assets binding cannot find as the SPA shell,
 * so client routes like /app/x/y/z load the app instead of a 404.
 * Requests for missing files (last segment with a dot) keep their 404.
 */
async function serveAsset(request: Request, env: TitleWorkerEnv): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  if (response.status !== 404 || request.method !== 'GET') {
    return response;
  }
  const { pathname } = new URL(request.url);
  const lastSegment = pathname.split('/').pop() ?? '';
  if (!pathname.startsWith('/app/') || lastSegment.includes('.')) {
    return response;
  }
  const shell = await fetchShell(request, env);
  if (!shell.ok) {
    return response;
  }
  return htmlResponse(await shell.text());
}

async function renderAppShell(request: Request, env: TitleWorkerEnv, route: AppRoute): Promise<Response> {
  const shellResponse = await fetchShell(request, env);
  if (!shellResponse.ok) {
    return shellResponse;
  }
  const template = await shellResponse.text();

  if (SHELL_ONLY_BLOCKS.has(route.block)) {
    return htmlResponse(template);
  }

  try {
    const documentName = await fetchDocumentName(env, route.documentId);
    return htmlResponse(injectTitle(template, documentName ?? DEFAULT_TITLE));
  } catch (error) {
    console.error('Error building response:', error);
    return htmlResponse(template);
  }
}

export default {
  async fetch(request: Request, env: TitleWorkerEnv): Promise<Response> {
    if (request.method !== 'GET') {
      return env.ASSETS.fetch(request);
    }
    const route = parseAppRoute(new URL(request.url).pathname);
    if (!route) {
      return serveAsset(request, env);
    }
    return renderAppShell(request, env, route);
  },
};
