import './style.css';
import { basicSetup } from 'codemirror';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { examples } from './examples';

type UnkernelModule = typeof import('unkernel');
type KernelHandle = Awaited<ReturnType<UnkernelModule['createKernel']>>;

const ASSET_BASE = (import.meta.env.VITE_ASSET_BASE ?? `${import.meta.env.BASE_URL}guest`).replace(
	/\/$/,
	'',
);
const assetUrl = (name: string) => `${ASSET_BASE}/${name}`;
const PROJECT_DIR = '/home/user/pg';
const BLOOD_BIN = '/opt/blood/blood';
const PACKAGE_TOML = `Package {
    name: "playground"
    version: "0.1.0"
    entry: "pg.main"
}
`;
// PATH with the mounted Clang toolchain first, for `blood run` / `blood build`.
const BLOOD_ENV = {
	PATH: '/opt/clang/usr/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
};
const TOOLCHAIN_MOUNT = `
set -e
mkdir -p /opt/blood /opt/pg-cache
mount -o ro /dev/wdb /opt/blood
mount -o ro /dev/wde /opt/pg-cache
`;
// Mounts the Clang disks (wdc, wdd) and exposes their headers and libraries at
// the paths Clang expects. Runs lazily on the first "実行".
const COMPILER_MOUNT = `
set -e
mkdir -p /opt/clang/usr/lib/aarch64-linux-gnu
mount -o ro /dev/wdc /opt/clang
mount -o ro /dev/wdd /opt/clang/usr/lib/aarch64-linux-gnu
if [ ! -e /usr/lib/gcc ]; then ln -s /opt/clang/usr/lib/gcc /usr/lib/gcc; fi
for f in /opt/clang/usr/lib/aarch64-linux-gnu/*; do
  b=\${f##*/}
  if [ ! -e "/usr/lib/aarch64-linux-gnu/\$b" ] && [ ! -L "/usr/lib/aarch64-linux-gnu/\$b" ]; then
    ln -s "\$f" "/usr/lib/aarch64-linux-gnu/\$b"
  fi
done
`;

// ---------- CodeMirror: Blood syntax (lightweight) ----------

const KEYWORDS = new Set([
	'fn',
	'pub',
	'priv',
	'let',
	'mut',
	'move',
	'if',
	'else',
	'match',
	'for',
	'in',
	'while',
	'loop',
	'break',
	'continue',
	'return',
	'struct',
	'enum',
	'trait',
	'impl',
	'type',
	'test',
	'assert',
	'needs',
	'fails',
	'provide',
	'defer',
	'errdefer',
	'try',
	'catch',
	'true',
	'false',
	'is',
	'where',
	'namespace',
	'const',
	'use',
	'as',
	'extern',
]);

const PRIMITIVES = new Set([
	'u8',
	'u16',
	'u32',
	'u64',
	'i8',
	'i16',
	'i32',
	'i64',
	'f32',
	'f64',
	'bool',
	'str',
	'usize',
	'isize',
	'Self',
	'Vec',
	'Option',
	'Result',
]);

const bloodLanguage = StreamLanguage.define({
	token(stream) {
		if (stream.eatSpace()) return null;
		if (stream.match('//')) {
			stream.skipToEnd();
			return 'comment';
		}
		if (stream.match(/^(?:b)?r?(\#{1,3})?"(?:[^"\\\n]|\\.)*"/)) return 'string';
		if (stream.match(/^\d[\d_]*(?:u8|u16|u32|u64|i8|i16|i32|i64|f32|f64)?/)) return 'number';
		if (stream.match(/^@[A-Za-z_]\w*/)) return 'meta';
		const word = stream.match(/^[A-Za-z_]\w*/) as RegExpMatchArray | false;
		if (word) {
			const w = word[0];
			if (KEYWORDS.has(w)) return 'keyword';
			if (PRIMITIVES.has(w)) return 'typeName';
			if (/^[A-Z]/.test(w)) return 'typeName';
			return 'variableName';
		}
		stream.next();
		return null;
	},
});

const bloodHighlight = HighlightStyle.define([
	{ tag: t.keyword, color: '#a31621', fontWeight: '600' },
	{ tag: t.comment, color: '#8c7b70', fontStyle: 'italic' },
	{ tag: t.string, color: '#1e6a4b' },
	{ tag: t.number, color: '#92500f' },
	{ tag: t.typeName, color: '#7a4414' },
	{ tag: [t.meta, t.annotation], color: '#8a2a5a' },
	{ tag: t.variableName, color: '#2a211d' },
]);

// ---------- DOM ----------

const $id = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const statusEl = $id<HTMLDivElement>('status');
const statusTextEl = $id<HTMLSpanElement>('status-text');
const selectEl = $id<HTMLSelectElement>('example-select');
const blurbEl = $id<HTMLParagraphElement>('example-blurb');
const checkBtn = $id<HTMLButtonElement>('check-btn');
const testBtn = $id<HTMLButtonElement>('test-btn');
const runBtn = $id<HTMLButtonElement>('run-btn');
const bootBtn = $id<HTMLButtonElement>('boot-btn');
const bootPanel = $id<HTMLDivElement>('boot-panel');
const bootProgressEl = $id<HTMLParagraphElement>('boot-progress');
const resultEl = $id<HTMLDivElement>('result');

// ---------- Editor ----------

let currentExample = examples[0];

const editor = new EditorView({
	parent: $id('editor'),
	doc: currentExample.code,
	extensions: [
		basicSetup,
		bloodLanguage,
		syntaxHighlighting(bloodHighlight),
		EditorView.lineWrapping,
		EditorView.theme({
			'&': { backgroundColor: 'transparent' },
			'.cm-content': { padding: '0.35rem 0' },
			'.cm-gutters': { backgroundColor: 'transparent', border: 'none', paddingRight: '0.35rem' },
		}),
	],
});

for (const example of examples) {
	const option = document.createElement('option');
	option.value = example.id;
	option.textContent = example.label;
	selectEl.append(option);
}
selectEl.value = currentExample.id;
blurbEl.textContent = currentExample.blurb;

selectEl.addEventListener('change', () => {
	const next = examples.find((e) => e.id === selectEl.value) ?? examples[0];
	currentExample = next;
	editor.dispatch({
		changes: { from: 0, to: editor.state.doc.length, insert: next.code },
		selection: { anchor: 0 },
	});
	blurbEl.textContent = next.blurb;
});

const currentCode = () => editor.state.doc.toString();

// ---------- Engine state ----------

let unkernel: UnkernelModule | null = null;
let vm: KernelHandle | null = null;
let bootMs = 0;
let busy = false;
let compilerReady = false;

async function writeGuestFile(path: string, content: string) {
	// exec's input closes stdin, so `cat` writes exactly the editor contents.
	await vm!.exec('sh', ['-c', `cat > ${path}`], { user: 'user', input: content, timeout: 30000 });
}

async function ensureCompiler() {
	if (compilerReady) return;
	const setup = await vm!.exec('sh', ['-c', COMPILER_MOUNT], { user: 'root', timeout: 120000 });
	if (setup.exitCode !== 0) {
		throw new Error(
			`Clang ツールチェーンを準備できませんでした: ${(setup.stderr || setup.stdout).trim()}`,
		);
	}
	compilerReady = true;
}

function setStatus(state: 'idle' | 'loading' | 'ready' | 'running' | 'error', text: string) {
	statusEl.dataset.state = state;
	statusTextEl.textContent = text;
}

function syncButtons() {
	const ready = vm !== null;
	checkBtn.disabled = busy;
	testBtn.disabled = busy;
	runBtn.disabled = busy;
	bootBtn.disabled = busy || ready;
	selectEl.disabled = busy;
	checkBtn.title = ready ? '' : 'エンジンを起動してから実行します';
	testBtn.title = ready ? '' : 'エンジンを起動してから実行します';
	runBtn.title = ready ? '' : 'エンジンを起動してから実行します';
}

function setBootProgress(text: string) {
	if (!text) {
		bootProgressEl.hidden = true;
		bootProgressEl.textContent = '';
		return;
	}
	bootProgressEl.hidden = false;
	bootProgressEl.textContent = text;
}

function describeProgress(p: unknown): string {
	const progress = p as Record<string, unknown> | null;
	switch (progress?.stage) {
		case 'worker':
			return 'ワーカーを準備中…';
		case 'download': {
			const loaded = Number(progress.loaded ?? 0);
			const total = Number(progress.total ?? 0);
			const mb = `${(loaded / 1048576).toFixed(1)} MB`;
			return total > 0
				? `カーネルをダウンロード中… ${Math.round((loaded / total) * 100)}% (${mb})`
				: `カーネルをダウンロード中… (${mb})`;
		}
		case 'compile':
			return 'カーネルをコンパイル中…';
		case 'compiled':
			return 'カーネルの準備ができました';
		case 'memory':
			return 'ゲストのメモリを確保中…';
		case 'instantiate':
			return 'カーネルを起動中…';
		case 'start':
			return 'Linux を起動中…';
		default:
			return '起動中…';
	}
}

async function bootEngine(): Promise<void> {
	if (vm) return;
	if (!unkernel) {
		setBootProgress('unkernel を読み込み中…');
		unkernel = await import('unkernel');
	}
	const mod = unkernel;
	const support = await mod.checkSupport();
	if (!support.ok) {
		throw new Error(
			`このブラウザでは実行環境を起動できません（${support.problems.join(' / ')}）。JSPI 対応の Chrome / Edge 137+、Firefox 153+、Safari 27+ でお試しください。`,
		);
	}

	setBootProgress('カーネルを読み込み中…');

	const t0 = performance.now();
	const kernel = await mod.createKernel({
		distro: assetUrl('debian.erofs'),
		memoryMiB: 1024,
		memoryFallbackMiB: [768],
		disks: [
			{ kind: 'http', url: assetUrl('blood-toolchain.ext4'), readOnly: true },
			{ kind: 'http', url: assetUrl('clang.ext4'), readOnly: true },
			{ kind: 'http', url: assetUrl('clang-libs.ext4'), readOnly: true },
			{ kind: 'http', url: assetUrl('warm-cache.ext4'), readOnly: true },
		],
		onProgress: (p) => setBootProgress(describeProgress(p)),
		log: (msg) => console.debug('[unkernel]', msg),
	});

	setBootProgress('Blood ツールチェーンを読み込み中…（初回は 20 秒ほどかかることがあります）');
	const mounted = await kernel.exec('sh', ['-c', TOOLCHAIN_MOUNT], {
		user: 'root',
		timeout: 60000,
	});
	if (mounted.exitCode !== 0) {
		throw new Error(
			`Blood ツールチェーンをマウントできませんでした: ${(mounted.stderr || mounted.stdout).trim()}`,
		);
	}
	vm = kernel;
	await kernel.exec(
		'sh',
		['-c', `mkdir -p ${PROJECT_DIR} && cat > ${PROJECT_DIR}/package.blood`],
		{ user: 'user', input: PACKAGE_TOML, timeout: 30000 },
	);
	await writeGuestFile(`${PROJECT_DIR}/main.blood`, currentCode());
	// Reuse the prewarmed store (compiled std / object cache) so the first run
	// takes seconds instead of rebuilding everything from scratch.
	setBootProgress('ウォームキャッシュを展開中…');
	const copied = await kernel.exec(
		'sh',
		[
			'-c',
			`if [ ! -d ${PROJECT_DIR}/.blood ] && [ -d /opt/pg-cache/.blood ]; then cp -a /opt/pg-cache/.blood ${PROJECT_DIR}/.blood; fi`,
		],
		{ user: 'user', timeout: 120000 },
	);
	if (copied.exitCode !== 0) {
		console.warn('[blood-playground] warm cache copy failed, continuing cold:', copied.stderr);
	}
	// Warm the workspace store so the first visible run is not the slowest one.
	await kernel.exec(BLOOD_BIN, ['check', '--json'], {
		user: 'user',
		cwd: PROJECT_DIR,
		timeout: 120000,
		env: BLOOD_ENV,
	});

	bootMs = performance.now() - t0;
	setBootProgress('');
	bootPanel.hidden = true;
	resultEl.hidden = false;
	setStatus('ready', `準備完了 ${(bootMs / 1000).toFixed(1)}s`);
}

// ---------- Rendering helpers ----------

function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props: Record<string, unknown> = {},
	...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (value === undefined || value === null) continue;
		if (key === 'class') node.className = String(value);
		else if (key === 'text') node.textContent = String(value);
		else if (key.startsWith('on') && typeof value === 'function') {
			node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
		} else node.setAttribute(key, String(value));
	}
	for (const child of children) node.append(child);
	return node;
}

function runHead(title: string, meta: string) {
	return h(
		'div',
		{ class: 'pg-run-head' },
		h('h2', { class: 'pg-run-title', text: title }),
		h('span', { class: 'pg-run-meta', text: meta }),
	);
}

function verdict(kind: 'ok' | 'err' | 'busy', text: string) {
	return h('p', { class: `pg-verdict pg-verdict-${kind}`, text });
}

function statList(items: [string, string | number][]) {
	const ul = h('ul', { class: 'pg-stats' });
	for (const [label, value] of items) {
		ul.append(h('li', {}, h('strong', { text: String(value) }), ` ${label}`));
	}
	return ul;
}

function rawBlock(text: string, label = '出力') {
	return h('pre', { class: 'pg-raw', 'aria-label': label, text });
}

function footnote(text: string) {
	return h('p', { class: 'pg-footnote', text });
}

function parseJson(stdout: string): Record<string, unknown> | null {
	const text = stdout.trim();
	if (!text) return null;
	try {
		return JSON.parse(text) as Record<string, unknown>;
	} catch {
		// fall through: compiler may print log lines before the JSON object
	}
	const lines = text.split('\n').map((l) => l.trim());
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i];
		if (line.startsWith('{') && line.endsWith('}')) {
			try {
				return JSON.parse(line) as Record<string, unknown>;
			} catch {
				// try the previous line
			}
		}
	}
	return null;
}

function showBusy(kind: 'check' | 'test' | 'run') {
	const title = kind === 'check' ? 'チェック' : kind === 'test' ? 'テスト' : '実行';
	const meta =
		kind === 'check' ? 'blood check' : kind === 'test' ? 'blood test --engine vm' : 'blood run --dev';
	const text =
		kind === 'check'
			? 'チェックしています…'
			: kind === 'test'
				? 'テストを実行しています…'
				: 'コンパイルして実行しています…（初回は時間がかかります）';
	resultEl.replaceChildren(runHead(title, meta), verdict('busy', text));
}

function showBootError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	setStatus('error', '起動に失敗しました');
	bootPanel.hidden = false;
	resultEl.hidden = true;
	setBootProgress(`起動に失敗しました: ${message}`);
}

// ---------- Result rendering ----------

interface ExecResult {
	stdout: string;
	stderr: string;
	exitCode: number;
}

function renderCheck(res: ExecResult, elapsedMs: number) {
	const data = parseJson(res.stdout);
	const children: Node[] = [
		runHead('チェック', `blood check --json · ${Math.round(elapsedMs)} ms`),
	];

	if (!data) {
		children.push(verdict('err', 'チェック結果を読み取れませんでした'));
		if (res.stdout.trim()) children.push(rawBlock(res.stdout.trim(), '標準出力'));
		if (res.stderr.trim()) children.push(rawBlock(res.stderr.trim(), '標準エラー'));
		resultEl.replaceChildren(...children);
		return;
	}

	const diagnostics = Array.isArray(data.diagnostics) ? (data.diagnostics as string[]) : [];
	const ok = data.ok === true && diagnostics.length === 0;

	if (ok) {
		children.push(verdict('ok', 'チェック成功 — 問題は見つかりませんでした'));
		const defs = Number(data.defs ?? 0);
		if (defs > 0) children.push(statList([['定義', defs]]));
	} else if (diagnostics.length > 0) {
		children.push(
			verdict(
				'err',
				`${diagnostics.length} 件の診断が出ました — メッセージと hint を読んで直してみましょう`,
			),
		);
		for (const diagnostic of diagnostics) {
			children.push(h('pre', { class: 'pg-diagnostic', text: diagnostic }));
		}
	} else {
		const message =
			typeof data.message === 'string'
				? data.message
				: typeof data.error === 'string'
					? data.error
					: 'チェックに失敗しました';
		children.push(verdict('err', message));
		if (res.stderr.trim()) children.push(rawBlock(res.stderr.trim(), '標準エラー'));
	}

	children.push(footnote('check は型・所有権・エフェクトの整合性を確認します。ネイティブ実行は行いません。'));
	resultEl.replaceChildren(...children);
}

function renderTests(res: ExecResult, elapsedMs: number) {
	const data = parseJson(res.stdout);
	const children: Node[] = [
		runHead('テスト', `blood test --engine vm --json · ${Math.round(elapsedMs)} ms`),
	];

	if (!data) {
		children.push(verdict('err', 'テスト結果を読み取れませんでした'));
		if (res.stdout.trim()) children.push(rawBlock(res.stdout.trim(), '標準出力'));
		if (res.stderr.trim()) children.push(rawBlock(res.stderr.trim(), '標準エラー'));
		resultEl.replaceChildren(...children);
		return;
	}

	const passed = Number(data.passed ?? 0);
	const failed = Number(data.failed ?? 0);
	const refused = Number(data.refused ?? 0);
	const picked = Number(data.picked ?? 0);

	if (picked === 0 && failed === 0 && refused === 0) {
		children.push(verdict('busy', 'テストが見つかりませんでした'));
		children.push(
			footnote('test "名前" { assert ... } のブロックを書くと、ここに結果が表示されます。'),
		);
		resultEl.replaceChildren(...children);
		return;
	}

	let summary: string;
	let kind: 'ok' | 'err' | 'busy';
	if (failed > 0) {
		kind = 'err';
		summary = `${failed} 件のテストが失敗しました`;
	} else if (passed > 0 && refused === 0) {
		kind = 'ok';
		summary = `すべてのテストが成功しました（${passed} 件）`;
	} else if (passed > 0) {
		kind = 'busy';
		summary = `${passed} 件成功、${refused} 件は実行対象外でした`;
	} else {
		kind = 'busy';
		summary = '実行できたテストはありませんでした';
	}
	children.push(verdict(kind, summary));
	children.push(
		statList([
			['passed', passed],
			['failed', failed],
			['refused', refused],
		]),
	);

	const choices = Array.isArray(data.choices) ? (data.choices as Record<string, unknown>[]) : [];
	const refusals = Array.isArray(data.refusals) ? (data.refusals as Record<string, unknown>[]) : [];
	const list = h('ul', { class: 'pg-test-list' });

	if (choices.length > 0) {
		for (const choice of choices) {
			const rawName = String(choice.name ?? 'test');
			const name = rawName.replace(/^pg\./, '');
			const refusal = typeof choice.refusal === 'string' ? choice.refusal.trim() : '';
			const observation = (choice.observation ?? null) as Record<string, unknown> | null;

			let state: 'pass' | 'fail' | 'refused';
			let statusText: string;
			let detail = '';

			if (refusal) {
				state = 'refused';
				statusText = 'refused';
				detail = refusal;
			} else if (observation) {
				const stop = String(observation.stop ?? '');
				const ran = Number(observation.ran ?? choice.cases ?? 1);
				const engine = String(observation.engine ?? 'vm');
				if (stop === 'Complete') {
					state = 'pass';
					statusText = `${engine} · ${ran} case${ran === 1 ? '' : 's'}`;
				} else if (stop === 'Failed') {
					state = 'fail';
					statusText = `${engine} · 失敗`;
					detail = String(observation.detail ?? '').trim();
				} else {
					state = 'refused';
					statusText = stop || '停止';
					detail = String(observation.detail ?? '').trim();
				}
				const out = [observation.stdout, observation.stderr]
					.map((v) => (typeof v === 'string' ? v.trim() : ''))
					.filter(Boolean)
					.join('\n');
				if (out) detail = detail ? `${detail}\n${out}` : out;
			} else {
				state = 'refused';
				statusText = 'refused';
				detail = refusal || '実行できませんでした';
			}

			const mark = state === 'pass' ? '✓' : state === 'fail' ? '✗' : '!';
			const item = h(
				'li',
				{ class: `pg-test pg-test-${state}` },
				h('span', { class: 'pg-test-mark', 'aria-hidden': 'true', text: mark }),
				h(
					'div',
					{},
					h(
						'div',
						{ class: 'pg-test-name' },
						name,
						h('span', { class: 'pg-test-status', text: statusText }),
					),
					detail ? h('p', { class: 'pg-test-detail', text: detail }) : '',
				),
			);
			list.append(item);
		}
	} else {
		for (const refusal of refusals) {
			const name = String(refusal.name ?? 'test').replace(/^pg\./, '');
			const why = String(refusal.why ?? '').trim();
			list.append(
				h(
					'li',
					{ class: 'pg-test pg-test-refused' },
					h('span', { class: 'pg-test-mark', 'aria-hidden': 'true', text: '!' }),
					h(
						'div',
						{},
						h(
							'div',
							{ class: 'pg-test-name' },
							name,
							h('span', { class: 'pg-test-status', text: 'refused' }),
						),
						why ? h('p', { class: 'pg-test-detail', text: why }) : '',
					),
				),
			);
		}
	}
	if (list.childNodes.length > 0) children.push(list);

	children.push(
		footnote(
			'VM エンジンは純粋なテストだけを実行します。Stdio やファイルなどのホストエフェクトを使うテストは refused になります。',
		),
	);
	resultEl.replaceChildren(...children);
}

function renderRun(res: ExecResult, elapsedMs: number) {
	const children: Node[] = [runHead('実行', `blood run --dev · ${Math.round(elapsedMs)} ms`)];
	if (res.exitCode === 0) {
		children.push(verdict('ok', '実行が完了しました（終了コード 0）'));
	} else if (`${res.stderr}\n${res.stdout}`.includes('expected exactly one build entry')) {
		children.push(
			verdict(
				'err',
				'実行するには main 関数が必要です — namespace pg に pub fn main() を定義してください',
			),
		);
	} else {
		children.push(verdict('err', `実行に失敗しました（終了コード ${res.exitCode}）`));
	}
	const stdout = res.stdout.trimEnd();
	if (stdout) {
		children.push(h('pre', { class: 'pg-run-output', text: stdout }));
	} else if (res.exitCode === 0) {
		children.push(
			h('pre', { class: 'pg-run-output pg-run-output-empty', text: '（標準出力はありません）' }),
		);
	}
	if (res.stderr.trim()) {
		children.push(rawBlock(res.stderr.trim(), '標準エラー'));
	}
	children.push(
		footnote(
			'main 関数（namespace pg）を定義すると実行できます。初回は Clang の読み込みとビルドで時間がかかり、2回目以降はキャッシュが効きます。',
		),
	);
	resultEl.replaceChildren(...children);
}

// ---------- Actions ----------

async function run(kind: 'check' | 'test' | 'run') {
	if (busy) return;
	busy = true;
	syncButtons();

	try {
		if (!vm) {
			setStatus('loading', '起動中…');
			await bootEngine();
		}
		const started = performance.now();
		setStatus(
			'running',
			kind === 'check' ? 'チェック中…' : kind === 'test' ? 'テスト中…' : '実行中…',
		);
		bootPanel.hidden = true;
		resultEl.hidden = false;
		showBusy(kind);

		await writeGuestFile(`${PROJECT_DIR}/main.blood`, currentCode());
		let res: ExecResult;
		if (kind === 'run') {
			if (!compilerReady) {
				resultEl.replaceChildren(
					runHead('実行', 'Clang ツールチェーンを準備中'),
					verdict(
						'busy',
						'初回は Clang ツールチェーンを読み込みます（追加で約 200MB）。しばらくお待ちください…',
					),
				);
			}
			await ensureCompiler();
			showBusy('run');
			res = (await vm!.exec(BLOOD_BIN, ['run', '--dev'], {
				user: 'user',
				cwd: PROJECT_DIR,
				timeout: 300000,
				env: BLOOD_ENV,
				maxBuffer: 16 * 1024 * 1024,
			})) as ExecResult;
		} else {
			const args = kind === 'check' ? ['check', '--json'] : ['test', '--engine', 'vm', '--json'];
			res = (await vm!.exec(BLOOD_BIN, args, {
				user: 'user',
				cwd: PROJECT_DIR,
				timeout: 120000,
				env: BLOOD_ENV,
			})) as ExecResult;
		}
		const elapsed = performance.now() - started;

		if (kind === 'check') renderCheck(res, elapsed);
		else if (kind === 'test') renderTests(res, elapsed);
		else renderRun(res, elapsed);
		setStatus('ready', `準備完了 ${(bootMs / 1000).toFixed(1)}s`);
	} catch (error) {
		console.error(error);
		if (!vm) {
			showBootError(error);
		} else {
			const message = error instanceof Error ? error.message : String(error);
			const title = kind === 'check' ? 'チェック' : kind === 'test' ? 'テスト' : '実行';
			resultEl.replaceChildren(
				runHead(title, 'エラー'),
				verdict('err', `実行中にエラーが起きました: ${message}`),
			);
			setStatus('error', '実行エラー');
		}
	} finally {
		busy = false;
		syncButtons();
	}
}

bootBtn.addEventListener('click', () => void run('check'));
checkBtn.addEventListener('click', () => void run('check'));
testBtn.addEventListener('click', () => void run('test'));
runBtn.addEventListener('click', () => void run('run'));

syncButtons();
setStatus('idle', '未起動');

// For local debugging / automated smoke tests.
declare global {
	interface Window {
		__bloodPlayground?: {
			run: (kind: 'check' | 'test' | 'run') => Promise<void>;
			setCode: (code: string) => void;
			state: () => { ready: boolean; busy: boolean; bootMs: number };
		};
	}
}
window.__bloodPlayground = {
	run,
	setCode: (code: string) => {
		editor.dispatch({
			changes: { from: 0, to: editor.state.doc.length, insert: code },
			selection: { anchor: 0 },
		});
	},
	state: () => ({ ready: vm !== null, busy, bootMs }),
};
