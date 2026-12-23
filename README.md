# Blood Playground

ブラウザの中で **Debian Linux と本物の Blood 0.0.19 コンパイラ** を動かす、単体のプレイグラウンドです。`unkernel`（Linux カーネルを WebAssembly にした実行環境）を使い、公式の `linux-arm64` ビルドをそのままゲスト内で実行します。

- コードはサーバーに送信されません（静的ファイルの配信のみで動作）
- `blood check` の診断と `blood test --engine vm`（純粋テスト）を実行できます
- ネイティブ実行や LLVM を使うビルドは対象外です

## 構成

| パス | 内容 |
| --- | --- |
| `src/main.ts` | UI、unkernel の起動、ゲスト内での `blood` 実行 |
| `src/examples.ts` | サンプルコード（書籍 `examples/` から抜粋） |
| `src/style.css` | 書籍と揃えた紙面テーマ |
| `vite.config.ts` | Range リクエスト対応の静的アセット配信（開発・プレビュー用） |
| `scripts/prepare-assets.mjs` | Debian イメージと Blood ツールチェーン ext4 の準備 |

## 必要なもの

- Node.js 24.20 以上（ブラウザ側は JSPI 対応: Chrome / Edge 137+、Firefox 153+、Safari 27+）
- `tar`、`mke2fs`（e2fsprogs）

## セットアップ

```sh
npm install
npm run prepare-assets   # .cache/assets に Debian と Blood ツールチェーンを用意（初回のみ）
npm run dev              # http://127.0.0.1:5179/
```

`npm run prepare-assets` は以下を行います。

1. unkernel の Debian 13（aarch64）EROFS イメージを取得
2. Blood 0.0.19 の `linux-arm64` リリースを取得して展開
3. `blood` / `std-store` / `share` を ext4 イメージ（`blood-toolchain.ext4`）にまとめる

## 動きの流れ

1. 「エンジンを起動」を押すと、`unkernel` がブラウザ内で Debian を起動
2. ツールチェーンの ext4 イメージを `/dev/wdb` として読み込み、`/opt/blood` に読み取り専用マウント
3. ゲスト内の `/home/user/pg` に `package.blood` と `main.blood` を書き込み、`/opt/blood/blood` を実行
4. `--json` の結果を解析して、診断やテスト結果を表示

初回は約 190MB の通信が発生します（カーネル wasm・Debian イメージ・ツールチェーンの遅延読み込み）。2 回目以降はブラウザキャッシュが効きます。

## ビルドとデプロイ

```sh
npm run build     # dist/ に静的ファイルを生成
npm run preview   # ローカルの Range 対応サーバーで確認
```

大きなゲストイメージ（`debian.erofs` / `blood-toolchain.ext4`）はリポジトリにも `dist/` にも含めません。デプロイ先では次の 2 点が必要です。

- `dist/` を静的配信する
- 2 つのイメージを **HTTP Range リクエスト対応** のストレージに置く
  - 例: Cloudflare R2 + カスタムドメイン（Workers の Static Assets は 1 ファイル 25MiB の上限があるため、大きなイメージは R2 などに置く）
  - URL はビルド時に `VITE_ASSET_BASE=https://assets.example.com/blood npm run build` で指定（既定は `/assets`）

### 書籍への埋め込み

独立したページとしてデプロイし、書籍側からは iframe で埋め込みます。

```html
<iframe
  src="https://playground.example.com/"
  title="Blood Playground"
  style="width: 100%; height: 720px; border: 1px solid #e2d6c5; border-radius: 4px"
  loading="lazy"
></iframe>
```

## 制限

- 実行できるのは `blood check` と `blood test --engine vm` のみ
- VM はホストエフェクト（`Stdio` やファイルなど）を使うテストを拒否します
- コンパイラは公式の `linux-arm64` リリース（ビルド `#834b4810`）で、書籍の検証環境（`#5e13f0cd`）とビルドがわずかに異なります
- unkernel はまだ若いプロジェクト（v0.3 系）です
