// Serves the large guest images (Debian EROFS and the Blood toolchain ext4)
// from R2, with HTTP Range support. Everything else is served directly by
// Workers Static Assets.
//
// The images are ~75 MiB and ~256 MiB, above the 25 MiB per-file limit of
// Workers Static Assets, and Workers Static Assets do not answer Range
// requests. R2 stores them; this Worker answers `/guest/*` with 200/206.

const GUEST_FILES = new Set([
	'debian.erofs',
	'blood-toolchain.ext4',
	'clang.ext4',
	'clang-libs.ext4',
	'warm-cache.ext4',
]);

interface R2RangeLike {
	offset?: number;
	length?: number;
}

interface R2ObjectLike {
	size: number;
	httpEtag: string;
	writeHttpMetadata(headers: Headers): void;
}

interface R2ObjectBodyLike extends R2ObjectLike {
	body: ReadableStream;
	range?: R2RangeLike;
}

interface R2BucketLike {
	get(key: string, options?: { range?: Headers }): Promise<R2ObjectBodyLike | null>;
	head(key: string): Promise<R2ObjectLike | null>;
}

interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
	GUEST: R2BucketLike;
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

async function serveGuest(request: Request, env: Env, rawName: string): Promise<Response> {
	const name = decodeURIComponent(rawName);
	if (!GUEST_FILES.has(name)) {
		return new Response('Not found', { status: 404 });
	}
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
	}

	const headers = new Headers();
	headers.set('Accept-Ranges', 'bytes');
	headers.set('Cache-Control', 'public, max-age=86400');

	if (request.method === 'HEAD') {
		const object = await env.GUEST.head(name);
		if (!object) return new Response('Not found', { status: 404 });
		headers.set('Content-Type', 'application/octet-stream');
		headers.set('Content-Length', String(object.size));
		headers.set('ETag', object.httpEtag);
		return new Response(null, { headers });
	}

	// Let R2 parse a single HTTP byte range; ignore Range with If-Range.
	const rangeHeaders = request.headers.has('If-Range') ? undefined : request.headers;
	let object: R2ObjectBodyLike | null;
	try {
		object = await env.GUEST.get(name, { range: rangeHeaders });
	} catch (error) {
		if (error instanceof Error && error.message.endsWith('(10039)')) {
			const head = await env.GUEST.head(name);
			if (!head) return new Response('Not found', { status: 404 });
			return new Response('Range Not Satisfiable', {
				status: 416,
				headers: { 'Content-Range': `bytes */${head.size}` },
			});
		}
		throw error;
	}
	if (!object) return new Response('Not found', { status: 404 });

	headers.set('Content-Type', 'application/octet-stream');
	headers.set('ETag', object.httpEtag);

	const range = object.range;
	if (
		range &&
		typeof range.offset === 'number' &&
		typeof range.length === 'number' &&
		range.length > 0 &&
		range.length < object.size
	) {
		const end = range.offset + range.length - 1;
		headers.set('Content-Range', `bytes ${range.offset}-${end}/${object.size}`);
		headers.set('Content-Length', String(range.length));
		return new Response(object.body, { status: 206, headers });
	}

	headers.set('Content-Length', String(object.size));
	return new Response(object.body, { headers });
}
