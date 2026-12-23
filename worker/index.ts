// Serves the large guest images (Debian EROFS and the Blood toolchain ext4)
// by proxying HTTP Range requests to the public GitHub Release that stores them.
// Everything else is served directly by Workers Static Assets.
//
// The images are ~75 MiB and ~350 MiB, above the 25 MiB per-file limit of
// Workers Static Assets, and Workers Static Assets do not answer Range requests.
// GitHub Release assets support Range but do not send CORS headers, so this
// same-origin proxy gives unkernel's lazy HTTP disk what it needs.

const UPSTREAM_BASE =
	'https://github.com/39sho/blood-playground/releases/download/guest-assets-v1/';
const GUEST_FILES = new Set(['debian.erofs', 'blood-toolchain.ext4']);

interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname.startsWith('/guest/')) {
			return serveGuest(request, env, url.pathname.slice('/guest/'.length));
		}
		return env.ASSETS.fetch(request);
	},
};

async function serveGuest(request: Request, _env: Env, rawName: string): Promise<Response> {
	const name = decodeURIComponent(rawName);
	if (!GUEST_FILES.has(name)) {
		return new Response('Not found', { status: 404 });
	}
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
	}

	let upstream: Response;
	try {
		upstream = await fetch(`${UPSTREAM_BASE}${name}`, {
			method: request.method,
			headers: request.headers.has('range') ? { Range: request.headers.get('range')! } : undefined,
			redirect: 'follow',
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return new Response(`Failed to fetch guest asset: ${message}`, { status: 502 });
	}

	if (upstream.status !== 200 && upstream.status !== 206 && upstream.status !== 416) {
		return new Response(`Guest asset upstream returned ${upstream.status}`, { status: 502 });
	}

	const headers = new Headers();
	headers.set('Content-Type', 'application/octet-stream');
	headers.set('Accept-Ranges', 'bytes');
	headers.set('Cache-Control', 'public, max-age=86400');
	for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
		const value = upstream.headers.get(name);
		if (value) headers.set(name, value);
	}

	return new Response(request.method === 'HEAD' ? null : upstream.body, {
		status: upstream.status,
		headers,
	});
}
