import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  BookOpen,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Eraser,
  FileText,
  Loader2,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { IchigoTerminal, IchigoTerminalHandle } from "./components/IchigoTerminal";
import {
  normalizeCodeText,
  PROGRAM_SIZE_WARNING,
  PROMPT_PRESETS,
  PromptPreset,
  validateBasicCode,
} from "./lib/ichigojamValidator";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface AiFeedback {
  title: string;
  summary: string;
  tips: string[];
}

type StatusTone = "idle" | "busy" | "success" | "warning" | "error";

const MAX_CHAT_MESSAGES = 20;

export default function App() {
  const terminalRef = useRef<IchigoTerminalHandle | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  const [prompt, setPrompt] = useState<string>("");
  const [code, setCode] = useState<string>("");
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [generating, setGenerating] = useState<boolean>(false);
  const [explaining, setExplaining] = useState<boolean>(false);

  const [aiStatus, setAiStatus] = useState<{ text: string; tone: StatusTone }>({
    text: "作りたいプログラムを日本語で入力してください。",
    tone: "idle",
  });
  const [aiFeedback, setAiFeedback] = useState<AiFeedback | null>(null);

  const [serialConnected, setSerialConnected] = useState<boolean>(false);
  const [serialBusy, setSerialBusy] = useState<boolean>(false);
  const [confirmClearCode, setConfirmClearCode] = useState<boolean>(false);
  const [confirmUploadSend, setConfirmUploadSend] = useState<boolean>(false);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [downloadingZip, setDownloadingZip] = useState<boolean>(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [showReadme, setShowReadme] = useState<boolean>(false);
  const [readmeText, setReadmeText] = useState<string>("");

  const validation = useMemo(() => validateBasicCode(code), [code]);
  const historyTurns = Math.floor(chatHistory.length / 2);

  const handleConnectionChange = useCallback((connected: boolean, busy: boolean) => {
    setSerialConnected(connected);
    setSerialBusy(busy);
  }, []);

  const handleGenerate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (generating) return;

    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      setAiStatus({
        text: "作りたいプログラムの内容を入力してください。",
        tone: "error",
      });
      promptRef.current?.focus();
      return;
    }

    const currentCode = normalizeCodeText(code);
    const userContent = currentCode
      ? `${trimmedPrompt}\n\n現在のIchigoJam BASICコード:\n${currentCode}`
      : trimmedPrompt;

    if (userContent.length > 16000) {
      setAiStatus({
        text: "指示とコードが長すぎます。内容を短くしてから再度お試しください。",
        tone: "error",
      });
      return;
    }

    const nextMessages: ChatMessage[] = [
      ...chatHistory,
      { role: "user" as const, content: userContent },
    ].slice(-MAX_CHAT_MESSAGES);

    setGenerating(true);
    setConfirmClearCode(false);
    setConfirmUploadSend(false);
    setAiStatus({
      text: "GeminiがIchigoJam BASICコードを生成しています...",
      tone: "busy",
    });

    try {
      const response = await fetch("/api/ai/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: nextMessages }),
      });

      const rawText = await response.text();
      let data: {
        content?: string;
        title?: string;
        summary?: string;
        tips?: string[];
        error?: string;
        finish_reason?: string;
      };
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`サーバーから予期しない応答が返されました（HTTP ${response.status}）。`);
      }

      if (!response.ok) {
        throw new Error(data.error || `生成に失敗しました（HTTP ${response.status}）。`);
      }
      if (!data.content) {
        throw new Error("Geminiからコードを受け取れませんでした。");
      }

      const clean = normalizeCodeText(data.content);
      setCode(`${clean}\n`);
      setChatHistory(
        [...nextMessages, { role: "assistant" as const, content: clean }].slice(-MAX_CHAT_MESSAGES)
      );
      setAiFeedback({
        title: data.title || "生成されたプログラム",
        summary: data.summary || "",
        tips: Array.isArray(data.tips) ? data.tips : [],
      });

      const check = validateBasicCode(clean);
      if (check.errors.length > 0) {
        setAiStatus({
          text: "コードを生成しました。転送・実行前に右側のエラー表示を確認してください。",
          tone: "warning",
        });
      } else {
        setAiStatus({
          text: "コードを生成しました。「ブラウザでRUN」で動作確認するか、実機へ送信してください。",
          tone: "success",
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "生成中にエラーが発生しました。";
      setAiStatus({
        text: `AI生成エラー: ${msg}`,
        tone: "error",
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleExplainCode = async () => {
    const clean = normalizeCodeText(code);
    if (!clean || explaining) return;
    setExplaining(true);
    setAiStatus({
      text: "Geminiが現在のコードを解析・解説しています...",
      tone: "busy",
    });
    try {
      const res = await fetch("/api/ai/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: clean }),
      });
      const data = (await res.json()) as {
        title?: string;
        summary?: string;
        tips?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "解説の取得に失敗しました。");
      setAiFeedback({
        title: data.title || "コード解説",
        summary: data.summary || "",
        tips: Array.isArray(data.tips) ? data.tips : [],
      });
      setAiStatus({
        text: "コードの解説を更新しました。",
        tone: "success",
      });
    } catch (err) {
      setAiStatus({
        text: err instanceof Error ? err.message : "解説エラーが発生しました。",
        tone: "error",
      });
    } finally {
      setExplaining(false);
    }
  };

  const handleClearPrompt = () => {
    setPrompt("");
    promptRef.current?.focus();
    setAiStatus({
      text: "入力をクリアしました。会話履歴とコードは保持されています。",
      tone: "idle",
    });
  };

  const handleResetHistory = () => {
    setChatHistory([]);
    setAiStatus({
      text: "会話履歴をリセットしました。コードは保持されています。",
      tone: "success",
    });
  };

  const handleCopyCode = async () => {
    if (!validation.code) return;
    try {
      await navigator.clipboard.writeText(`${validation.code}\n`);
      setCopyFeedback("コピーしました");
      setTimeout(() => setCopyFeedback(null), 1800);
    } catch {
      setAiStatus({ text: "クリップボードへのコピーに失敗しました。", tone: "error" });
    }
  };

  const handleDownloadBas = () => {
    if (!validation.code) return;
    const blob = new Blob([`${validation.code}\n`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ichigojam_ai.bas";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setAiStatus({
      text: "ichigojam_ai.bas を保存しました。",
      tone: "success",
    });
  };

  const handleApplyPresetPrompt = (preset: PromptPreset) => {
    setPrompt(preset.prompt);
    promptRef.current?.focus();
  };

  const handleLoadAndRunSample = async (preset: PromptPreset) => {
    setCode(`${preset.sampleCode}\n`);
    setPrompt(preset.prompt);
    setAiFeedback({
      title: preset.label,
      summary: preset.summary,
      tips: ["プロンプト欄に追加の要望を入力すると、Geminiがこのコードをベースに改造できます。"],
    });
    setAiStatus({
      text: `サンプル「${preset.label}」を読み込みました。`,
      tone: "success",
    });
    document.getElementById("term-section")?.scrollIntoView({ behavior: "smooth" });
    await terminalRef.current?.runInSimulator(preset.sampleCode);
  };

  const handleRunSimulator = async () => {
    if (validation.errors.length > 0 || !validation.code) {
      setAiStatus({
        text: "実行できる有効なIchigoJam BASICコードがありません。",
        tone: "error",
      });
      return;
    }
    document.getElementById("term-section")?.scrollIntoView({ behavior: "smooth" });
    await terminalRef.current?.runInSimulator(validation.code);
  };

  const handleSendToSerial = async () => {
    if (!terminalRef.current?.isConnected()) {
      setAiStatus({
        text: "先に右上の「実機に接続」またはTERMの「実機接続」からIchigoJamを接続してください。",
        tone: "error",
      });
      return;
    }
    if (validation.errors.length > 0 || !validation.code) {
      setAiStatus({
        text: "コード形式のエラーを修正してから送信してください。",
        tone: "error",
      });
      return;
    }
    setConfirmUploadSend(false);
    setAiStatus({
      text: "NEW送信後にコードを転送してLIST表示しています...",
      tone: "busy",
    });
    const ok = await terminalRef.current.uploadProgramToSerial(
      `${validation.code}\n`,
      "AI生成コード",
      { newFirst: true, listAfter: true }
    );
    if (ok) {
      setAiStatus({
        text: "送信とLIST表示を完了しました。TERMのLISTを確認し、問題なければF5でRUNしてください。",
        tone: "success",
      });
    } else {
      setAiStatus({
        text: "送信を完了できませんでした。TERMの状態を確認してください。",
        tone: "warning",
      });
    }
  };

  const handleDownloadGithubZip = async () => {
    if (downloadingZip) return;
    setDownloadingZip(true);
    setExportMessage("GitHubアップロード用ZIPを作成しています...");
    try {
      const res = await fetch("/api/export/github-zip");
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `ZIP生成に失敗しました（HTTP ${res.status}）`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "ichigojam-ai-studio-github.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setExportMessage(
        "ichigojam-ai-studio-github.zip をダウンロードしました（.envやnode_modulesは除外済みです）。"
      );
    } catch (err) {
      setExportMessage(err instanceof Error ? err.message : "ダウンロードに失敗しました。");
    } finally {
      setDownloadingZip(false);
    }
  };

  const fetchReadmeContent = async (): Promise<string> => {
    if (readmeText) return readmeText;
    const res = await fetch("/api/export/readme");
    if (!res.ok) throw new Error("README.md の取得に失敗しました。");
    const data = (await res.json()) as { content?: string };
    const text = data.content || "";
    setReadmeText(text);
    return text;
  };

  const handleToggleReadme = async () => {
    if (showReadme) {
      setShowReadme(false);
      return;
    }
    try {
      await fetchReadmeContent();
      setShowReadme(true);
    } catch (err) {
      setExportMessage(err instanceof Error ? err.message : "README.md の表示に失敗しました。");
    }
  };

  const handleDownloadReadme = async () => {
    try {
      const content = await fetchReadmeContent();
      const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "README.md";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportMessage("README.md をダウンロードしました。");
    } catch (err) {
      setExportMessage(err instanceof Error ? err.message : "README.md の保存に失敗しました。");
    }
  };

  const memoryPct = Math.min(100, Math.round((validation.byteCount / PROGRAM_SIZE_WARNING) * 100));

  return (
    <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-[#212936] bg-[#0d1117]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-[#f0f6fc] whitespace-nowrap shrink-0"
          >
            IchigoJam AI Studio
          </a>

          {/* Zone 2: 4 single-line text links */}
          <nav
            aria-label="メインナビゲーション"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-[#8b949e]"
          >
            <a
              href="#ai-input"
              className="hover:text-[#f0f6fc] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              AI生成
            </a>
            <a
              href="#code-editor-section"
              className="hover:text-[#f0f6fc] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              コード編集
            </a>
            <a
              href="#term-section"
              className="hover:text-[#f0f6fc] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              TERM端末
            </a>
            <a
              href="#samples-section"
              className="hover:text-[#f0f6fc] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              サンプル集
            </a>
            <a
              href="#github-guide-section"
              className="hover:text-[#f0f6fc] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              配布ガイド
            </a>
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="shrink-0">
            {!serialConnected ? (
              <button
                type="button"
                onClick={() => terminalRef.current?.openSerial()}
                className="rounded-lg bg-[#e11d48] px-4 py-2 text-xs font-semibold text-white hover:bg-[#be123c] transition-colors whitespace-nowrap shrink-0"
              >
                実機に接続
              </button>
            ) : (
              <button
                type="button"
                onClick={() => terminalRef.current?.closeSerial()}
                className="rounded-lg border border-[#be123c] bg-[#e11d48]/15 px-4 py-2 text-xs font-semibold text-[#fda4af] hover:bg-[#e11d48]/25 transition-colors whitespace-nowrap shrink-0"
              >
                接続解除
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="top" className="mx-auto max-w-[1280px] space-y-8 px-4 py-8 sm:px-6">
        {/* Compact Hero Header */}
        <section className="space-y-2">
          <h1 className="max-w-3xl text-2xl font-bold tracking-tight text-[#f0f6fc] sm:text-3xl [text-wrap:balance]">
            GeminiでIchigoJam BASICコードを自動生成・検証・実行
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-[#8b949e]">
            RP2040Zero / IchigoJam BASIC 1.6.1 に対応。自然言語から行番号付きBASICを生成し、そのままブラウザ内の32×24画面で試運転したり、Web Serialで実機へNEW送信・LIST確認できます。
          </p>
        </section>

        {/* Primary 2-Column AI Workbench */}
        <section
          aria-label="AIプログラミングワークベンチ"
          className="rounded-xl border border-[#26303d] bg-[#141a22] p-4 sm:p-6"
        >
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-stretch">
            {/* Left Column: Prompt & Gemini Controls */}
            <div
              id="ai-input"
              className="flex flex-col justify-between rounded-lg border border-[#26303d] bg-[#0d1117] p-4 sm:p-5"
            >
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[#f0f6fc]">
                    1. 作りたいものを伝える
                  </h2>
                  <span className="text-xs text-[#8b949e] tabular-nums">
                    会話履歴: {historyTurns}回 · BASIC 1.6.1
                  </span>
                </div>

                {/* Quick Prompt Presets */}
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-[#8b949e]">
                    よく使うテーマをワンクリック入力
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {PROMPT_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleApplyPresetPrompt(preset)}
                        className="rounded-md border border-[#303a48] bg-[#161c24] px-2.5 py-1.5 text-xs font-medium text-[#c9d1d9] hover:border-[#4b586b] hover:text-white transition-colors whitespace-nowrap shrink-0"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <form onSubmit={handleGenerate} className="space-y-3">
                  <div>
                    <label
                      htmlFor="aiPrompt"
                      className="mb-1.5 block text-xs font-medium text-[#c9d1d9]"
                    >
                      プログラムの内容や修正したい点
                    </label>
                    <textarea
                      ref={promptRef}
                      id="aiPrompt"
                      maxLength={4000}
                      rows={6}
                      value={prompt}
                      onChange={(e) => setPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                          e.preventDefault();
                          handleGenerate();
                        }
                      }}
                      placeholder="例：内蔵WS2812を1秒ごとに赤、緑、青へ切り替えるプログラム / もっと速く点滅させて"
                      className="w-full resize-y rounded-lg border border-[#303a48] bg-[#141a22] p-3 text-sm leading-relaxed text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#e11d48] focus:outline-none focus:ring-1 focus:ring-[#e11d48]"
                    />
                    <p className="mt-1.5 text-xs text-[#8b949e]">
                      Ctrl+Enter（MacはCommand+Enter）で生成。修正依頼では会話履歴と右側の編集コードを参照します。
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={generating}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#e11d48] px-4 py-2 text-xs font-semibold text-white hover:bg-[#be123c] disabled:cursor-not-allowed disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      {generating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {generating ? "Geminiで生成中..." : "AIで生成"}
                    </button>

                    <button
                      type="button"
                      onClick={handleClearPrompt}
                      disabled={generating}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#161c24] px-3 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#1f2732] disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                      入力をクリア
                    </button>

                    <button
                      type="button"
                      onClick={handleResetHistory}
                      disabled={generating || chatHistory.length === 0}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#161c24] px-3 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#1f2732] disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      履歴リセット
                    </button>
                  </div>
                </form>
              </div>

              {/* Status & AI Summary */}
              <div className="mt-4 space-y-3">
                <div
                  role="status"
                  aria-live="polite"
                  className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs leading-relaxed ${
                    aiStatus.tone === "error"
                      ? "border-[#7f1d1d] bg-[#450a0a]/40 text-[#fca5a5]"
                      : aiStatus.tone === "warning"
                        ? "border-[#713f12] bg-[#422006]/40 text-[#fde047]"
                        : aiStatus.tone === "success"
                          ? "border-[#14532d] bg-[#052e16]/40 text-[#86efac]"
                          : aiStatus.tone === "busy"
                            ? "border-[#881337] bg-[#4c0519]/30 text-[#fda4af]"
                            : "border-[#26303d] bg-[#141a22] text-[#8b949e]"
                  }`}
                >
                  {aiStatus.tone === "error" && (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  {aiStatus.tone === "warning" && (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  {aiStatus.tone === "success" && (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  {aiStatus.tone === "busy" && (
                    <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                  )}
                  <span>{aiStatus.text}</span>
                </div>

                {aiFeedback && (
                  <div className="rounded-lg border border-[#26303d] bg-[#141a22] p-3 text-xs space-y-1.5">
                    <div className="font-semibold text-[#f0f6fc]">{aiFeedback.title}</div>
                    {aiFeedback.summary && (
                      <p className="leading-relaxed text-[#c9d1d9]">{aiFeedback.summary}</p>
                    )}
                    {aiFeedback.tips.length > 0 && (
                      <ul className="list-disc space-y-1 pl-4 text-[#8b949e]">
                        {aiFeedback.tips.map((tip, i) => (
                          <li key={i}>{tip}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Code Editor & Validation */}
            <div
              id="code-editor-section"
              className="flex flex-col justify-between rounded-lg border border-[#26303d] bg-[#0d1117] p-4 sm:p-5"
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[#f0f6fc]">
                    2. コードを確認・編集
                  </h2>
                  <div className="flex items-center gap-2 text-xs text-[#8b949e] tabular-nums">
                    <span>
                      {validation.lineCount}行 · {validation.byteCount} / {PROGRAM_SIZE_WARNING} B
                    </span>
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[#212936]">
                      <div
                        className={`h-full transition-all ${
                          memoryPct > 95
                            ? "bg-[#ef4444]"
                            : memoryPct > 75
                              ? "bg-[#eab308]"
                              : "bg-[#22c55e]"
                        }`}
                        style={{ width: `${memoryPct}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="codeEditor"
                    className="mb-1.5 block text-xs font-medium text-[#c9d1d9]"
                  >
                    IchigoJam BASIC（純ASCII・行番号付き）
                  </label>
                  <textarea
                    ref={editorRef}
                    id="codeEditor"
                    rows={12}
                    spellCheck={false}
                    value={code}
                    onChange={(e) => {
                      setCode(e.target.value);
                      setConfirmClearCode(false);
                    }}
                    placeholder="AIが生成した行番号付きBASICコードがここに表示されます。直接手編集も可能です。"
                    className="w-full resize-y rounded-lg border border-[#303a48] bg-[#080c12] p-3 font-mono text-xs leading-relaxed text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#e11d48] focus:outline-none focus:ring-1 focus:ring-[#e11d48]"
                  />
                </div>

                {/* Validation Result */}
                <div
                  role="status"
                  aria-live="polite"
                  className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                    !validation.code
                      ? "border-[#26303d] bg-[#141a22] text-[#8b949e]"
                      : validation.errors.length > 0
                        ? "border-[#7f1d1d] bg-[#450a0a]/40 text-[#fca5a5]"
                        : validation.warnings.length > 0
                          ? "border-[#713f12] bg-[#422006]/40 text-[#fde047]"
                          : "border-[#14532d] bg-[#052e16]/40 text-[#86efac]"
                  }`}
                >
                  {!validation.code ? (
                    <span>コードはまだありません。</span>
                  ) : validation.errors.length > 0 ? (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>エラー（実機送信前に修正してください）</span>
                      </div>
                      <ul className="list-disc pl-4 space-y-0.5">
                        {validation.errors.map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    </div>
                  ) : validation.warnings.length > 0 ? (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>注意事項あり（転送可能）</span>
                      </div>
                      <ul className="list-disc pl-4 space-y-0.5">
                        {validation.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {validation.lineCount}行 / {validation.byteCount}文字 · 実機へ転送可能な形式です
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Editor Utility Buttons */}
              <div className="mt-4 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    disabled={!validation.code}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#161c24] px-3 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#1f2732] disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                    {copyFeedback || "コードをコピー"}
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadBas}
                    disabled={!validation.code}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#161c24] px-3 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#1f2732] disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    BASを保存
                  </button>

                  <button
                    type="button"
                    onClick={handleExplainCode}
                    disabled={!validation.code || explaining}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#161c24] px-3 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#1f2732] disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                  >
                    {explaining ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    コードをAI解説
                  </button>

                  {!confirmClearCode ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearCode(true)}
                      disabled={!code}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#161c24] px-3 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#1f2732] disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      コードをクリア
                    </button>
                  ) : (
                    <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#7f1d1d] bg-[#450a0a]/40 px-2.5 py-1 text-xs">
                      <span className="text-[#fca5a5]">消去しますか？</span>
                      <button
                        type="button"
                        onClick={() => {
                          setCode("");
                          setConfirmClearCode(false);
                          editorRef.current?.focus();
                        }}
                        className="rounded bg-[#dc2626] px-2 py-0.5 font-medium text-white hover:bg-[#b91c1c]"
                      >
                        はい
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearCode(false)}
                        className="rounded border border-[#303a48] px-2 py-0.5 text-[#c9d1d9] hover:bg-[#1f2732]"
                      >
                        戻す
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Transfer & Simulation Action Bar */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#26303d] bg-[#0d1117] p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleRunSimulator}
                disabled={!validation.code || validation.errors.length > 0}
                className="inline-flex items-center gap-2 rounded-lg bg-[#e11d48] px-4 py-2 text-xs font-semibold text-white hover:bg-[#be123c] disabled:cursor-not-allowed disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                ブラウザでRUN
              </button>

              {!confirmUploadSend ? (
                <button
                  type="button"
                  onClick={() => setConfirmUploadSend(true)}
                  disabled={
                    !serialConnected ||
                    serialBusy ||
                    generating ||
                    !validation.code ||
                    validation.errors.length > 0
                  }
                  className="inline-flex items-center gap-2 rounded-lg border border-[#3a4656] bg-[#1c2430] px-4 py-2 text-xs font-semibold text-[#f0f6fc] hover:bg-[#273242] disabled:cursor-not-allowed disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  NEWして送信してLIST表示
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#713f12] bg-[#422006]/40 px-3 py-1.5 text-xs">
                  <span className="text-[#fde047]">
                    実機内の現在のプログラムをNEWで消去して送信しますか？（自動RUNはしません）
                  </span>
                  <button
                    type="button"
                    onClick={handleSendToSerial}
                    className="rounded bg-[#e11d48] px-2.5 py-1 font-semibold text-white hover:bg-[#be123c]"
                  >
                    送信を実行
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmUploadSend(false)}
                    className="rounded border border-[#303a48] bg-[#161c24] px-2.5 py-1 text-[#c9d1d9] hover:bg-[#1f2732]"
                  >
                    キャンセル
                  </button>
                </div>
              )}
            </div>

            <p className="text-xs text-[#8b949e]">
              {serialConnected
                ? "実機接続中：NEW後に送信し、LISTを表示します（F5キーまたはRUNボタンで手動実行）。"
                : "実機未接続時は「ブラウザでRUN」で32×24画面・LED・サウンドを即座にテストできます。"}
            </p>
          </div>
        </section>

        {/* 32x24 IchigoJam Terminal & Simulator */}
        <IchigoTerminal
          ref={terminalRef}
          editorCode={code}
          onConnectionChange={handleConnectionChange}
        />

        {/* Sample Library Section */}
        <section
          id="samples-section"
          aria-labelledby="samples-heading"
          className="rounded-xl border border-[#26303d] bg-[#141a22] p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-end justify-between gap-2 border-b border-[#26303d] pb-3">
            <div>
              <h2 id="samples-heading" className="text-base font-semibold text-[#f0f6fc]">
                すぐ試せる IchigoJam BASIC サンプル集
              </h2>
              <p className="text-xs text-[#8b949e]">
                読み込んでブラウザで動かした後、プロンプト欄からGeminiに「もっと難しくして」などと改造を依頼できます。
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {PROMPT_PRESETS.map((preset) => (
              <article
                key={preset.id}
                className="flex flex-col justify-between rounded-lg border border-[#26303d] bg-[#0d1117] p-4"
              >
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-[#f0f6fc]">{preset.label}</h3>
                  <p className="text-xs leading-relaxed text-[#8b949e]">{preset.summary}</p>
                  <pre className="max-h-32 overflow-auto rounded border border-[#212936] bg-[#080c12] p-2.5 font-mono text-[11px] leading-relaxed text-[#c9d1d9]">
                    {preset.sampleCode}
                  </pre>
                </div>
                <div className="mt-3 flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleLoadAndRunSample(preset)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#1f2732] px-3 py-1.5 text-xs font-medium text-[#f0f6fc] hover:bg-[#e11d48] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3 w-3" aria-hidden="true" />
                    読み込んでRUN
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCode(`${preset.sampleCode}\n`);
                      setPrompt(`${preset.prompt} をアレンジして`);
                      promptRef.current?.focus();
                      document.getElementById("ai-input")?.scrollIntoView({ behavior: "smooth" });
                    }}
                    className="rounded-md border border-[#303a48] px-3 py-1.5 text-xs font-medium text-[#8b949e] hover:text-[#f0f6fc] transition-colors whitespace-nowrap shrink-0"
                  >
                    AIで改造する
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* GitHub Export & Method 2 Documentation Section */}
        <section
          id="github-guide-section"
          aria-labelledby="github-guide-heading"
          className="rounded-xl border border-[#26303d] bg-[#141a22] p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#26303d] pb-4">
            <div className="space-y-1">
              <h2 id="github-guide-heading" className="text-base font-semibold text-[#f0f6fc]">
                GitHub公開・他の人のAI Studioで使う手順（方法2）
              </h2>
              <p className="text-xs leading-relaxed text-[#8b949e]">
                利用者が各自の GEMINI_API_KEY で動かせるように、GitHubアップロード用のソース一式（.env・node_modules除外済み）と手順書（README.md）をそのままダウンロードできます。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDownloadGithubZip}
                disabled={downloadingZip}
                className="inline-flex items-center gap-2 rounded-lg bg-[#e11d48] px-4 py-2 text-xs font-semibold text-white hover:bg-[#be123c] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {downloadingZip ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {downloadingZip ? "ZIP作成中..." : "GitHub用ZIPをダウンロード"}
              </button>

              <button
                type="button"
                onClick={handleDownloadReadme}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#161c24] px-3 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#1f2732] transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                README.md を保存
              </button>

              <button
                type="button"
                onClick={handleToggleReadme}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#161c24] px-3 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#1f2732] transition-colors whitespace-nowrap shrink-0"
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                {showReadme ? "手順書を閉じる" : "手順書 (README.md) を表示"}
              </button>
            </div>
          </div>

          {exportMessage && (
            <div
              role="status"
              aria-live="polite"
              className="mt-3 rounded-lg border border-[#26303d] bg-[#0d1117] px-3 py-2 text-xs text-[#c9d1d9]"
            >
              {exportMessage}
            </div>
          )}

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-lg border border-[#26303d] bg-[#0d1117] p-4 space-y-2">
              <h3 className="text-sm font-semibold text-[#f0f6fc]">
                01. 配布者：GitHubにアップロードする
              </h3>
              <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-[#8b949e]">
                <li>上の「GitHub用ZIPをダウンロード」から一式を保存して解凍します。</li>
                <li>GitHubで新しいリポジトリを作成し、解凍したファイル一式をアップロード（Upload files または git push）します。</li>
                <li>APIキーは除外されており、.gitignore と .env.example が同梱されています。</li>
              </ol>
            </div>

            <div className="rounded-lg border border-[#26303d] bg-[#0d1117] p-4 space-y-2">
              <h3 className="text-sm font-semibold text-[#f0f6fc]">
                02. 利用者：自分のAI Studioで起動する
              </h3>
              <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-[#8b949e]">
                <li>利用者は自分の Google AI Studio からGitHubリポジトリをインポートします。</li>
                <li>AI Studio の「Settings &gt; Secrets」で自分の GEMINI_API_KEY を設定します。</li>
                <li>プレビューを起動すると、利用者自身のAPIキーでそのまま動作します（実機接続は通常タブのChrome/Edge推奨）。</li>
              </ol>
            </div>
          </div>

          {showReadme && (
            <div className="mt-4 rounded-lg border border-[#26303d] bg-[#080c12] p-4">
              <div className="mb-2 text-xs font-semibold text-[#c9d1d9]">README.md プレビュー</div>
              <pre className="max-h-96 overflow-auto font-mono text-xs leading-relaxed text-[#c9d1d9] whitespace-pre-wrap">
                {readmeText}
              </pre>
            </div>
          )}
        </section>
      </main>

      <footer className="border-t border-[#212936] py-6 text-center text-xs text-[#6e7681]">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6">
          IchigoJam AI Studio · IchigoJam BASIC 1.6.1 / RP2040Zero 対応 · Web Serial API (Chrome / Edge / Opera)
        </div>
      </footer>
    </div>
  );
}
