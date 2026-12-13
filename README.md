# IchigoJam AI Studio

Gemini API（`gemini-4-hydrogen`）を使い、**IchigoJam BASIC 1.6.1 / RP2040Zero** のプログラム生成、構文検証、ブラウザでの実行、Web Serialによる実機転送を行える統合開発スタジオです。

**GitHubリポジトリ:** [tomos2027/Ichigijam-gemin](https://github.com/tomos2027/Ichigijam-gemin)

---

## 主な機能

- **AIコード生成・対話的修正**：日本語の指示から、ASCII文字のみの行番号付き（`1`〜`32767`）のIchigoJam BASICコードを生成し、会話履歴を保ったまま改良を依頼できます。
- **コード検証・4KBメモリ表示**：ASCII以外の文字、行番号の漏れや重複、200文字を超える行、4096バイトを超えるプログラムをリアルタイムに検証します。
- **32×24 ブラウザシミュレータ**：実機が手元になくても、`CLS` / `LOCATE` / `PRINT` / `FOR..NEXT` / `GOTO` / `GOSUB` / `WAIT` / `LED` / `WS.LED` / `BEEP` / `PLAY` / `INKEY()` / `BTN()` の動作を画面上で確認できます。
- **Web Serial実機接続（115200 bps）**：`NEW` の送信 → コード転送 → `LIST` の表示までを1ボタンで行えます。自動的に `RUN` は実行されません。

---

## 利用方法

AI機能を利用するには、利用者自身のGemini APIキーが必要です。APIキーはサーバー側（`server.ts`）でのみ使用され、ブラウザには公開されません。API利用料とクォータは、各利用者のアカウントで管理されます。

### Google AI Studio Buildで使う（推奨）

Googleアカウントでログインすれば、Node.jsをインストールせず、ブラウザだけで利用できます。

#### 1. GitHubリポジトリをインポートする

1. [Google AI Studio Build](https://aistudio.google.com/apps)を開き、Googleアカウントでログインします。
2. プロンプト入力欄の**Add files（＋アイコン）**から、**Import from GitHub**を選択します。
3. GitHubとの連携を求められた場合は、画面の指示に従ってGitHubアカウントを認可します。
4. インポートするリポジトリとして、**[tomos2027/Ichigijam-gemin](https://github.com/tomos2027/Ichigijam-gemin)**を選択します。
5. インポートが完了したら、プロジェクトを開きます。

#### 2. Gemini APIキーを確認・設定する

1. プロジェクトの**Settings > Secrets**を開き、`GEMINI_API_KEY`が登録されているか確認します。Gemini APIを使用するWebアプリでは、AI StudioがAPIキーを自動的に設定する場合があります。
2. 登録されていない場合は、次の内容でSecretを追加します。
   - **名前**：`GEMINI_API_KEY`（大文字・小文字も含めて完全一致させます）
   - **値**：利用者自身のGemini APIキー
3. APIキーをまだ取得していない場合は、[Google AI StudioのAPI Keysページ](https://aistudio.google.com/apikey)で作成・確認できます。
4. Secretを保存し、プレビューを起動します。すでに起動している場合は、設定を反映するために再起動します。

> **重要：** APIキーは、チャット欄やソースコードには入力せず、必ず**Secrets**に設定してください。

#### 3. 動作を確認する

1. アプリのプレビューが表示されたら、プロンプト入力欄に「LEDを1秒ごとに点滅させるプログラムを作って」などと入力します。
2. **「AIで生成」**をクリックし、IchigoJam BASICコードが生成されることを確認します。
3. **「ブラウザでRUN」**をクリックすると、実機がなくても生成したプログラムの動作を確認できます。
4. 実機へ転送する場合は、下記の実機接続に関する注意事項も確認してください。

APIキーのエラーが表示される場合は、Secretの名前が`GEMINI_API_KEY`と完全一致しているか、APIキーが正しいかを確認し、Secretsを保存してからプレビューを再起動してください。

### ローカルPC / サーバーで使う

動作要件：**Node.js 22以上**

1. リポジトリを取得し、依存パッケージをインストールします。
   ```bash
   git clone https://github.com/tomos2027/Ichigijam-gemin.git
   cd Ichigijam-gemin
   npm install
   ```
2. `.env.example`をコピーして`.env`を作成します。
   ```bash
   cp .env.example .env
   ```
   作成した`.env`に、自分のGemini APIキーを設定します。
   ```env
   GEMINI_API_KEY="あなたのGemini APIキー"
   ```

   > **セキュリティ上の注意：** APIキーを記載した`.env`は、GitHubなどで公開しないでください。このリポジトリでは、`.gitignore`によりGitの管理対象から除外されています。

3. 開発モードまたは本番モードで起動します。
   ```bash
   # 開発モード
   npm run dev

   # 本番モード
   npm run build
   NODE_ENV=production npm start
   ```
   起動後、ブラウザで http://localhost:3000 にアクセスします。

---

## 実機（IchigoJam / RP2040Zero）接続の注意事項

- Web Serial APIを使用するため、PC版の **Google Chrome / Microsoft Edge / Opera** でアクセスしてください。
- AI Studioの埋め込みプレビュー（iframe）では、ブラウザの仕様によりシリアルポート選択ダイアログを開けない場合があります。実機へ転送する場合は、アプリ右上の共有URLを**新しいブラウザタブで直接開いて**ください。
- 接続設定は`115200 bps`固定です。**「NEWして送信してLIST表示」**を実行すると、実機内の現在のプログラムが消去されるため、必要なプログラムは事前にバックアップしてください。
