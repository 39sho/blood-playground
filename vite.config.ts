import { defineConfig, type Plugin } from 'vite';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, basename } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const root = fileURLToPath(new URL('.', import.meta.url));
const ASSET_DIR = resolve(root, '.cache/assets');
const ASSET_FILES = new Set([
	'debian.erofs',
	'blood-toolchain.ext4',
	'clang.ext4',
	'clang-libs.ext4',
	'warm-cache.ext4',
]);

/**
 * Serves the large guest images from .cache/assets with HTTP Range support.
 * unkernel reads the distro and toolchain lazily over range requests; they
 * never belong in git or in the built bundle.
 */
function guestAssets(): Plugin {
	const middleware = (
		req: IncomingMessage,
		res: ServerResponse,
		next: (err?: unknown) => void,
	) => {
		const rawUrl = req.url ?? '';
		if (!rawUrl.startsWith('/guest/')) return next();
		const name = basename(new URL(rawUrl, 'http://localhost').pathname);
		if (!ASSET_FILES.has(name)) return next();
		const file = resolve(ASSET_DIR, name);
		if (!existsSync(file)) return next();

		const st = statSync(file);
		const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
		res.setHeader('Accept-Ranges', 'bytes');
		res.setHeader('Content-Type', 'application/octet-stream');
		res.setHeader('Cache-Control', 'public, max-age=3600');
		res.setHeader('ETag', etag);
		res.setHeader('Last-Modified', st.mtime.toUTCString());

		if (req.headers['if-none-match'] === etag) {
			res.statusCode = 304;
			res.end();
			return;
		}

		const range = req.headers.range;
		if (range) {
			const match = /^bytes=(\d*)-(\d*)$/.exec(range);
			if (!match || (!match[1] && !match[2])) {
				res.statusCode = 416;
				res.setHeader('Content-Range', `bytes */${st.size}`);
				res.end();
				return;
			}
			let start: number;
			let end: number;
			if (match[1] === '') {
				const suffix = Number(match[2]);
				start = Math.max(0, st.size - suffix);
				end = st.size - 1;
			} else {
				start = Number(match[1]);
				end = match[2] ? Math.min(Number(match[2]), st.size - 1) : st.size - 1;
			}
			if (!Number.isFinite(start) || start > end || start >= st.size) {
				res.statusCode = 416;
				res.setHeader('Content-Range', `bytes */${st.size}`);
				res.end();
				return;
			}
			res.statusCode = 206;
			res.setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`);
			res.setHeader('Content-Length', String(end - start + 1));
			if (req.method === 'HEAD') {
				res.end();
				return;
			}
			createReadStream(file, { start, end }).pipe(res);
			return;
		}

		res.statusCode = 200;
		res.setHeader('Content-Length', String(st.size));
		if (req.method === 'HEAD') {
			res.end();
			return;
		}
		createReadStream(file).pipe(res);
	};

	return {
		name: 'blood-guest-assets',
		configureServer(server) {
			server.middlewares.use(middleware);
		},
		configurePreviewServer(server) {
			server.middlewares.use(middleware);
		},
	};
}

export default defineConfig({
	base: process.env.VITE_BASE ?? '/',
	plugins: [guestAssets()],
	optimizeDeps: {
		// unkernel resolves its wasm next to its entry with import.meta.url;
		// pre-bundling would move the entry away from the wasm file.
		exclude: ['unkernel'],
	},
	build: {
		target: 'es2022',
	},
	server: {
		host: '127.0.0.1',
		port: 5179,
	},
	preview: {
		host: '127.0.0.1',
		port: 5179,
	},
});
