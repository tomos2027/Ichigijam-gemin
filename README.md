# IchigoJam AI Studio

Gemini API（`gemini-4-hydrogen`）を使って **IchigoJam BASIC 1.6.1 / RP2040Zero** のプログラムを生成・構文検証・ブラウザ実行・Web Serial実機転送できる統合開発スタジオです。

**GitHubリポジトリ:** https://github.com/tomos2027/Ichigijam-gemin

---

## 主な機能

- **AIコード生成・対話的修正**: 日本語の指示から純ASCII・行番号付き（`1`〜`32767`）のIchigoJam BASICコードを生成し、会話履歴を保ったまま改良を依頼できます。
- **コード検証・4KBメモリ表示**: 非ASCII文字、行番号漏れ、重複、1行200文字超、4096バイト上限をリアルタイムに検証します。
- **32×24 ブラウザシミュレータ**: 実機が手元になくても、`CLS` / `LOCATE` / `PRINT` / `FOR..NEXT` / `GOTO` / `GOSUB` / `WAIT` / `LED` / `WS.LED` / `BEEP` / `PLAY` / `INKEY()` / `BTN()` を画面上で動作確認できます。
- **Web Serial 実機接続（115200 bps）**: `NEW` 送信 → コード転送 → `LIST` 表示までを1ボタンで行えます（自動RUNはしない安全設計）。

---

## 方法2：GitHub経由で他の人が自分のAI Studio／環境で使う手順

この構成では、利用者各自が自分の `GEMINI_API_KEY` を設定して動かします（API利用料やクォータが作成者1人に集中しません）。

### ステップ1（配布者側）：GitHubにアップロードする

1. アプリ画面内の **「GitHub用ZIPをダウンロード」** ボタンから `ichigojam-ai-studio-github.zip` をダウンロードし、解凍します。
   - `.gitignore`、`package.json`、`server.ts`、`src/`、`README.md` など必要なソース一式が含まれています（`node_modules` や `.env` などの機密ファイルは含まれません）。
2. GitHubで新しいリポジトリ（Public または Private）を作成します。
3. 解凍したフォルダの中身をGitHubにアップロードします。
   - **ブラウザだけで上げる場合**: リポジトリ画面の **Add file → Upload files** から解凍したフォルダ内のファイル・フォルダ一式をドラッグ＆ドロップし、**Commit changes** を押します（隠しファイル `.gitignore`・`.env.example` も含めてください）。
   - **Gitコマンドで上げる場合**:
     ```bash
     git init
     git add .
     git commit -m "Initial commit: IchigoJam AI Studio"
     git branch -M main
     git remote add origin https://github.com/<あなたのユーザー名>/<リポジトリ名>.git
     git push -u origin main
     ```

> **注意**: APIキーを書いた `.env` ファイルは絶対にGitHubへアップロードしないでください（`.gitignore` で除外されています）。

---

### ステップ2（利用者側）：自分の環境で動かす

利用者は以下の **パターンA（Google AI Studio）** または **パターンB（ローカルPC / サーバー）** のどちらかで起動できます。

#### パターンA：Google AI Studio Build にインポートして使う（推奨）

1. Google AI Studio の Build 画面から、共有された **GitHub リポジトリをインポート** します。
2. プロジェクトを開いたら、AI Studio の **Settings > Secrets** パネルを開きます。
3. `GEMINI_API_KEY` に **利用者自身の Gemini API キー** を設定します。
   - APIキーはサーバー側（`server.ts`）の `process.env.GEMINI_API_KEY` として読み込まれ、ブラウザ側には露出しません。
4. プレビューが起動したらそのまま利用できます。

#### パターンB：ローカルPCや独自サーバー（Node.js）で動かす

動作要件：**Node.js 22 以上**

1. リポジトリを取得して依存パッケージをインストールします。
   ```bash
    git clone https://github.com/tomos2027/Ichigijam-gemin.git
    cd Ichigijam-gemin
    npm install
   ```
2. `.env.example` をコピーして `.env` を作成し、自分の Gemini API キーを設定します。
   ```bash
   cp .env.example .env
   ```
   `.env` の内容：
   ```env
   GEMINI_API_KEY="あなたのGemini APIキー"
   ```
3. 開発モードまたは本番ビルドで起動します。
   ```bash
   # 開発サーバー起動 (http://localhost:3000)
   npm run dev

   # 本番ビルドして起動する場合
   npm run build
   NODE_ENV=production npm start
   ```

---

## 実機（IchigoJam / RP2040Zero）接続の注意事項

- Web Serial API を使用するため、PC版の **Google Chrome / Microsoft Edge / Opera** でアクセスしてください。
- AI Studio の埋め込みプレビュー（iframe）内ではブラウザの仕様によりシリアルポート選択ダイアログが開けない場合があります。実機へ転送する場合は、アプリ右上の共有URLを **新しいブラウザタブで直接開いて** ご利用ください。
- 接続設定は `115200 bps` 固定です。転送前にバックアップが必要な場合は、TERMの「LIST 保存」等をご利用ください。
