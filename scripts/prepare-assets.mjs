#!/usr/bin/env node
// Prepares the large guest images used by the playground:
//   .cache/assets/debian.erofs           unmodified Debian 13 aarch64 rootfs (unkernel)
//   .cache/assets/blood-toolchain.ext4   official Blood 0.0.19 linux-arm64 toolchain in ext4
//
// Needs: Node 24.20+, tar, mke2fs (e2fsprogs). Run once before `npm run dev`.
import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { cp, copyFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASSETS = resolve(ROOT, '.cache/assets');
const BUILD = resolve(ROOT, '.cache/build');

const BLOOD_VERSION = '0.0.19';
const BLOOD_URL = `https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-arm64.tar.gz`;
const TOOLCHAIN_TAR = resolve(BUILD, `blood-${BLOOD_VERSION}-linux-arm64.tar.gz`);
const TOOLCHAIN_DIR = resolve(BUILD, 'toolchain');
const DEBIAN_IMAGE = resolve(ASSETS, 'debian.erofs');
const TOOLCHAIN_IMAGE = resolve(ASSETS, 'blood-toolchain.ext4');

mkdirSync(ASSETS, { recursive: true });
mkdirSync(BUILD, { recursive: true });

async function download(url, dest) {
	if (existsSync(dest) && statSync(dest).size > 0) {
		console.log(`✓ ${dest} (cached)`);
		return;
	}
	console.log(`↓ ${url}`);
	const res = await fetch(url, { redirect: 'follow' });
	if (!res.ok || !res.body) throw new Error(`GET ${url} failed: ${res.status}`);
	const tmp = `${dest}.part`;
	await finished(Readable.fromWeb(res.body).pipe(createWriteStream(tmp)));
	spawnSync('mv', [tmp, dest], { stdio: 'inherit' });
}

function run(cmd, args) {
	console.log(`$ ${cmd} ${args.join(' ')}`);
	const res = spawnSync(cmd, args, { stdio: 'inherit' });
	if (res.status !== 0) throw new Error(`${cmd} exited with ${res.status}`);
}

// 1. Debian distro image (via unkernel's own fetcher + cache)
if (!existsSync(DEBIAN_IMAGE)) {
	const { fetchDistro } = await import('unkernel');
	const cached = await fetchDistro('debian');
	console.log(`✓ Debian image: ${cached}`);
	await copyFile(cached, DEBIAN_IMAGE);
} else {
	console.log(`✓ ${DEBIAN_IMAGE} (cached)`);
}

// 2. Blood linux-arm64 toolchain
await download(BLOOD_URL, TOOLCHAIN_TAR);
if (!existsSync(resolve(TOOLCHAIN_DIR, 'blood'))) {
	rmSync(TOOLCHAIN_DIR, { recursive: true, force: true });
	mkdirSync(TOOLCHAIN_DIR, { recursive: true });
	run('tar', ['-xzf', TOOLCHAIN_TAR, '-C', TOOLCHAIN_DIR]);
}

// 3. ext4 image with the toolchain, mounted read-only as /dev/wdb in the guest
if (!existsSync(TOOLCHAIN_IMAGE)) {
	const staging = resolve(BUILD, 'ext4-root');
	rmSync(staging, { recursive: true, force: true });
	mkdirSync(staging, { recursive: true });
	// `std-archive` is not used by `blood check` / `test` / `run` with the
	// fresh std store, and `share` is documentation only; dropping them trims
	// ~28 MiB that the browser would otherwise fetch.
	for (const name of ['blood', 'std-store']) {
		await cp(resolve(TOOLCHAIN_DIR, name), resolve(staging, name), { recursive: true });
	}
	const k2Std = resolve(staging, 'std-store/k2-std');
	if (existsSync(k2Std)) {
		for (const hash of readdirSync(k2Std)) {
			rmSync(resolve(k2Std, hash, 'std-archive'), { recursive: true, force: true });
		}
	}
	// 208 MiB keeps the image under the 300 MB Cloudflare API upload limit
	// for `cf r2 objects put` / `wrangler r2 object put`.
	run('mke2fs', ['-q', '-t', 'ext4', '-d', staging, '-L', 'blood-toolchain', '-F', TOOLCHAIN_IMAGE, '208M']);
	rmSync(staging, { recursive: true, force: true });
} else {
	console.log(`✓ ${TOOLCHAIN_IMAGE} (cached)`);
}

console.log('\nAssets are ready in .cache/assets:');
for (const file of [DEBIAN_IMAGE, TOOLCHAIN_IMAGE]) {
	console.log(`  ${file}  ${(statSync(file).size / 1048576).toFixed(1)} MiB`);
}
