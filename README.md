# Blood Playground

ブラウザの中で **Debian Linux と本物の Blood 0.0.19 コンパイラ** を動かす、単体のプレイグラウンドです。`unkernel`（Linux カーネルを WebAssembly にした実行環境）を使い、公式の `linux-arm64` ビルドをそのままゲスト内で実行します。

- コードはサーバーに送信されません（静的ファイルの配信のみで動作）
- `blood check` の診断、`blood test --engine vm`（純粋テスト）、`blood run`（`main` のコンパイル・実行）ができます
- `blood run` 用に Clang 19 + lld（aarch64）をゲストへ同梱しています

## 構成

| パス | 内容 |
| --- | --- |
| `src/main.ts` | UI、unkernel の起動、ゲスト内での `blood` 実行 |
| `src/examples.ts` | サンプルコード（書籍 `examples/` から抜粋） |
| `src/style.css` | 書籍と揃えた紙面テーマ |
| `vite.config.ts` | Range リクエスト対応の静的アセット配信（開発・プレビュー用） |
| `scripts/prepare-assets.mjs` | Debian イメージと Blood ツールチェーン ext4 の準備 |
| `scripts/prepare-clang-assets.mjs` | `blood run` 用の Clang 19 + lld イメージ（2枚）の準備 |
| `scripts/prepare-warm-cache.mjs` | 初回実行を速くするウォームキャッシュ（`.blood`）イメージの準備 |

## 必要なもの

- Node.js 24.20 以上（ブラウザ側は JSPI 対応: Chrome / Edge 137+、Firefox 153+、Safari 27+）
- `tar`、`mke2fs`（e2fsprogs）

## セットアップ

```sh
npm install
npm run prepare-assets         # Debian と Blood ツールチェーンを用意（初回のみ）
npm run prepare-clang-assets   # Clang 19 + lld のイメージを用意（初回のみ・実行機能用）
npm run prepare-warm-cache     # ウォームキャッシュ（.blood）イメージを用意（初回のみ）
npm run dev                    # http://127.0.0.1:5179/
```

`npm run prepare-assets` は以下を行います。

1. unkernel の Debian 13（aarch64）EROFS イメージを取得
2. Blood 0.0.19 の `linux-arm64` リリースを取得して展開
3. `blood` / `std-store` / `share` を ext4 イメージ（`blood-toolchain.ext4`）にまとめる

`npm run prepare-clang-assets` は unkernel のゲストを一時的にネットワーク接続で起動し、Debian の `clang` と `lld`（`--no-install-recommends`）を導入して、不要なもの（libclang-19・サニタイザ・binutils）を除いた 2 枚の ext4 イメージを作ります。

- `clang.ext4`（128MiB）: clang / lld / ヘッダ / LLVM / GCC ファイル
- `clang-libs.ext4`（280MiB）: aarch64 の共有ライブラリと CRT オブジェクト

`npm run prepare-warm-cache` は、プレイグラウンドと同じ `playground` パッケージを一度ビルドして `.blood`（コンパイル済み std・オブジェクトキャッシュ）を作り、`warm-cache.ext4`（112MiB）にまとめます。初回の `実行` 時にこの `.blood` をプロジェクトへコピーすることで、ビルドを差分だけにして実行を大幅に短縮します。

## 動きの流れ

1. 「エンジンを起動」を押すと、`unkernel` がブラウザ内で Debian を起動
2. ツールチェーンの ext4 イメージを `/dev/wdb` として読み込み、`/opt/blood` に読み取り専用マウント
3. ゲスト内の `/home/user/pg` に `package.blood` と `main.blood` を書き込み、`/opt/blood/blood` を実行
   - チェック: `blood check --json`
   - テスト: `blood test --engine vm --json`
   - 実行: 初回のみ `/dev/wdc`・`/dev/wdd`・`/dev/wde` を `/opt/clang`・`/opt/pg-cache` にマウントし、ライブラリを `/usr/lib/aarch64-linux-gnu` へシンボリックリンク、ウォームキャッシュの `.blood` に置き換えてから `blood run --dev`
4. 結果を解析して、診断・テスト結果・プログラムの標準出力を表示

起動〜チェックまでは約 190MB、初回の「実行」ではウォームキャッシュと Clang の必要なページを追加で約 100MB 読み込みます（2 回目以降はブラウザキャッシュが効きます）。ウォームキャッシュにより、`blood run` の初回は Clang の読み込みとビルドを含めて 10 秒前後、編集後の再実行は数秒かかります。

## ビルドとデプロイ

構成は「Cloudflare Workers（静的アプリ＋R2 の Range 配信）」です。

- `dist/`（約 17MB、最大ファイルは unkernel.wasm の 13.3MB）は Workers Static Assets が配信
- `debian.erofs`（約 74MiB）、`blood-toolchain.ext4`（208MiB）、`clang.ext4`（128MiB）、`clang-libs.ext4`（280MiB）、`warm-cache.ext4`（112MiB）は R2 バケット `blood-playground-guest` に置き、Worker の `/guest/*` が HTTP Range リクエストに 200 / 206 で応答
  - Workers Static Assets には 25MiB/ファイルの上限があり、Range リクエストにも対応していないため
- 公開 URL: https://blood-playground.39sho.workers.dev/

### Cloudflare Workers Builds（GitHub 連携）

`39sho/blood-playground` は Cloudflare Workers Builds に接続済みです。

- Worker name: `blood-playground`（`wrangler.jsonc` の `name` と一致）
- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`（デフォルト）
- `main` に push するたびに自動デプロイ

`wrangler.jsonc` の `assets.binding` が `ASSETS`、`assets.run_worker_first` が `/guest/*` だけを Worker に流し、`r2_buckets` の `GUEST` が R2 バケットに束縛されます。

### ゲストイメージを更新するとき

R2 の 5 オブジェクトを差し替えます（`cf r2 objects put` の API 上限が 300MB なので、ext4 イメージは 280MiB 以下に抑えています）。

```sh
npm run prepare-assets
npm run prepare-clang-assets
npm run prepare-warm-cache
cf r2 buckets create --name blood-playground-guest   # 初回のみ
for f in debian.erofs blood-toolchain.ext4 clang.ext4 clang-libs.ext4 warm-cache.ext4; do
  cf r2 objects put "$f" --bucket-name blood-playground-guest \
    --file ".cache/assets/$f" --content-type application/octet-stream
done
```

### ローカルで確認するとき

```sh
npm run dev                  # Vite dev（.cache/assets から直接 Range 配信）
```

`npm run build && npx wrangler dev` はローカルの R2 シミュレーションを使うため、`--remote` を付けるか事前にローカルへオブジェクトを投入しない限り `/guest/*` は 404 になります。

### 書籍への埋め込み

独立したページとしてデプロイし、書籍側からは iframe で埋め込みます。

```html
<iframe
  src="https://blood-playground.39sho.workers.dev/"
  title="Blood Playground"
  style="width: 100%; height: 720px; border: 1px solid #e2d6c5; border-radius: 4px"
  loading="lazy"
></iframe>
```

## 制限

- 実行（`blood run --dev`）は `namespace pg` の `pub fn main` をエントリとしてコンパイル・実行します。例にはすべて `main` があるので、左上のサンプルを選んでそのまま実行できます
- 実行は aarch64 エミュレーション上の Clang + lld なので、ネイティブ環境より遅いです（ウォームキャッシュ後は初回 10 秒前後、編集後は数秒〜）
- VM テストはホストエフェクト（`Stdio` やファイルなど）を使うテストを拒否します
- コンパイラは公式の `linux-arm64` リリース（ビルド `#834b4810`）で、書籍の検証環境（`#5e13f0cd`）とビルドがわずかに異なります
- unkernel はまだ若いプロジェクト（v0.3 系）です
