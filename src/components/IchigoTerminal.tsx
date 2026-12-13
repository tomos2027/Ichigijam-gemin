import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  Copy,
  Download,
  Play,
  Plug,
  PlugZap,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react";
import { HardwareState, IchigoJamSimulator, TermColor } from "../lib/ichigojamSimulator";

interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
}

interface NavigatorWithSerial extends Navigator {
  serial?: {
    requestPort: () => Promise<SerialPortLike>;
    addEventListener?: (type: string, listener: (e: { target?: unknown }) => void) => void;
  };
}

export interface IchigoTerminalHandle {
  isConnected: () => boolean;
  isBusy: () => boolean;
  openSerial: () => Promise<void>;
  closeSerial: () => Promise<void>;
  uploadProgramToSerial: (
    text: string,
    fileName: string,
    options?: { newFirst?: boolean; listAfter?: boolean }
  ) => Promise<boolean>;
  runInSimulator: (code: string) => Promise<void>;
  stopSimulator: () => void;
}

interface IchigoTerminalProps {
  editorCode: string;
  onConnectionChange?: (connected: boolean, busy: boolean) => void;
  onStatusMessage?: (msg: string) => void;
}

type SpeedMode = "normal" | "fast" | "fastest";
type TermMode = "sim" | "serial";

const COLOR_HEX: Record<TermColor, string> = {
  red: "#f87171",
  green: "#4ade80",
  yellow: "#facc15",
  blue: "#60a5fa",
  magenta: "#e879f9",
  cyan: "#22d3ee",
  white: "#f8fafc",
};

function createEmptyGrid(cols: number, rows: number): string[][] {
  return Array.from({ length: rows }, () => Array(cols).fill(" "));
}

export const IchigoTerminal = forwardRef<IchigoTerminalHandle, IchigoTerminalProps>(
  function IchigoTerminal({ editorCode, onConnectionChange, onStatusMessage }, ref) {
    const [termMode, setTermMode] = useState<TermMode>("sim");
    const [serialSupported, setSerialSupported] = useState<boolean>(false);
    const [isOpen, setIsOpen] = useState<boolean>(false);
    const [uploadBusy, setUploadBusy] = useState<boolean>(false);
    const [simRunning, setSimRunning] = useState<boolean>(false);

    const [cols, setCols] = useState<number>(32);
    const [rows, setRows] = useState<number>(24);
    const [grid, setGrid] = useState<string[][]>(() => createEmptyGrid(32, 24));
    const [cursorX, setCursorX] = useState<number>(0);
    const [cursorY, setCursorY] = useState<number>(0);

    const [upperCase, setUpperCase] = useState<boolean>(true);
    const [crlf, setCrlf] = useState<boolean>(true);
    const [localEcho, setLocalEcho] = useState<boolean>(true);
    const [fontFamily, setFontFamily] = useState<string>("'JetBrains Mono', monospace");
    const [cellSize, setCellSize] = useState<number>(15);
    const [termColor, setTermColor] = useState<TermColor>("yellow");
    const [bigMode, setBigMode] = useState<boolean>(false);
    const [invertMode, setInvertMode] = useState<boolean>(false);
    const [speedMode, setSpeedMode] = useState<SpeedMode>("normal");

    const [hwState, setHwState] = useState<HardwareState>({
      led: false,
      wsLeds: [[0, 0, 0]],
    });

    const [rxLogging, setRxLogging] = useState<boolean>(true);
    const [rxLog, setRxLog] = useState<string>("");
    const [uploadFileObj, setUploadFileObj] = useState<File | null>(null);
    const [uploadData, setUploadData] = useState<string | null>(null);
    const [encoding, setEncoding] = useState<"utf-8" | "shift_jis">("utf-8");
    const [termStatus, setTermStatus] = useState<string>(
      "ブラウザシミュレータ待機中（実機接続はChrome/Edgeの「接続」から利用できます）"
    );

    const simRef = useRef<IchigoJamSimulator | null>(null);
    const portRef = useRef<SerialPortLike | null>(null);
    const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
    const uploadCancelRef = useRef<boolean>(false);
    const isOpenRef = useRef<boolean>(false);
    const uploadBusyRef = useRef<boolean>(false);
    const serialGridRef = useRef<string[][]>(createEmptyGrid(32, 24));
    const serialCursorRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
    const serialDimsRef = useRef<{ cols: number; rows: number }>({ cols: 32, rows: 24 });
    const escBufRef = useRef<string>("");
    const inEscRef = useRef<boolean>(false);
    const terminalElRef = useRef<HTMLDivElement | null>(null);

    const updateStatus = useCallback(
      (msg: string) => {
        setTermStatus(msg);
        onStatusMessage?.(msg);
      },
      [onStatusMessage]
    );

    useEffect(() => {
      const nav = navigator as NavigatorWithSerial;
      setSerialSupported(Boolean(nav.serial));
    }, []);

    useEffect(() => {
      isOpenRef.current = isOpen;
      uploadBusyRef.current = uploadBusy;
      onConnectionChange?.(isOpen, uploadBusy);
    }, [isOpen, uploadBusy, onConnectionChange]);

    // Initialize Simulator
    useEffect(() => {
      const sim = new IchigoJamSimulator({
        onScreenChange: (newGrid, cx, cy, c, r, inv) => {
          setGrid(newGrid);
          setCursorX(cx);
          setCursorY(cy);
          setCols(c);
          setRows(r);
          setBigMode(c === 16);
          setInvertMode(inv);
        },
        onHardwareChange: (hw) => {
          setHwState(hw);
        },
        onRunningChange: (running) => {
          setSimRunning(running);
        },
      });
      simRef.current = sim;
      return () => {
        sim.stop();
      };
    }, []);

    const syncSerialGridToState = useCallback(() => {
      setGrid(serialGridRef.current.map((row) => [...row]));
      setCursorX(serialCursorRef.current.x);
      setCursorY(serialCursorRef.current.y);
    }, []);

    const clearSerialScreen = useCallback(() => {
      const { cols: c, rows: r } = serialDimsRef.current;
      serialGridRef.current = createEmptyGrid(c, r);
      serialCursorRef.current = { x: 0, y: 0 };
      syncSerialGridToState();
    }, [syncSerialGridToState]);

    const putSerialChar = useCallback((chCode: number) => {
      const { cols: c, rows: r } = serialDimsRef.current;
      const g = serialGridRef.current;
      const cur = serialCursorRef.current;

      const scrollUp = () => {
        g.shift();
        g.push(Array(c).fill(" "));
      };

      if (chCode === 0x0c) {
        // FF = CLS
        serialGridRef.current = createEmptyGrid(c, r);
        serialCursorRef.current = { x: 0, y: 0 };
        return;
      }
      if (chCode === 0x0d) {
        cur.x = 0;
        return;
      }
      if (chCode === 0x0a) {
        cur.x = 0;
        if (cur.y >= r - 1) scrollUp();
        else cur.y++;
        return;
      }
      if (chCode === 0x08) {
        if (cur.x > 0) {
          cur.x--;
          g[cur.y][cur.x] = " ";
        }
        return;
      }
      if (chCode >= 0x20 && chCode <= 0x7e) {
        if (cur.x >= c) {
          cur.x = 0;
          if (cur.y >= r - 1) scrollUp();
          else cur.y++;
        }
        g[cur.y][cur.x] = String.fromCharCode(chCode);
        cur.x++;
      }
    }, []);

    const processSerialBytes = useCallback(
      (bytes: Uint8Array) => {
        if (rxLogging) {
          const hex = Array.from(bytes)
            .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
            .join(" ");
          setRxLog((prev) => (prev + hex + " ").slice(-6000));
        }

        for (let i = 0; i < bytes.length; i++) {
          const b = bytes[i];
          if (inEscRef.current) {
            escBufRef.current += String.fromCharCode(b);
            if (b >= 0x40 && b <= 0x7e && escBufRef.current !== "[") {
              const seq = escBufRef.current;
              inEscRef.current = false;
              escBufRef.current = "";
              if (seq === "[2J") {
                clearSerialScreen();
              } else if (seq.endsWith("H")) {
                const m = seq.match(/^\[(\d+);(\d+)H$/);
                if (m) {
                  serialCursorRef.current.y = Math.max(
                    0,
                    Math.min(serialDimsRef.current.rows - 1, parseInt(m[1], 10) - 1)
                  );
                  serialCursorRef.current.x = Math.max(
                    0,
                    Math.min(serialDimsRef.current.cols - 1, parseInt(m[2], 10) - 1)
                  );
                } else {
                  serialCursorRef.current = { x: 0, y: 0 };
                }
              }
            } else if (escBufRef.current.length > 16) {
              inEscRef.current = false;
              escBufRef.current = "";
            }
            continue;
          }
          if (b === 0x1b) {
            inEscRef.current = true;
            escBufRef.current = "";
            continue;
          }
          putSerialChar(b);
        }
        syncSerialGridToState();
      },
      [clearSerialScreen, putSerialChar, rxLogging, syncSerialGridToState]
    );

    const writeToPort = useCallback(
      async (text: string): Promise<boolean> => {
        const port = portRef.current;
        if (!port || !port.writable) return false;
        const writer = port.writable.getWriter();
        try {
          const encoded = new TextEncoder().encode(text);
          await writer.write(encoded);
          if (localEcho && !text.startsWith("\x18") && text !== "\x1b") {
            processSerialBytes(encoded);
          }
          return true;
        } catch (err) {
          console.error("writeToPort error:", err);
          return false;
        } finally {
          writer.releaseLock();
        }
      },
      [localEcho, processSerialBytes]
    );

    const closeSerial = useCallback(async () => {
      uploadCancelRef.current = true;
      try {
        if (readerRef.current) {
          await readerRef.current.cancel().catch(() => {});
          readerRef.current.releaseLock();
          readerRef.current = null;
        }
        if (portRef.current) {
          await portRef.current.close().catch(() => {});
          portRef.current = null;
        }
      } finally {
        setIsOpen(false);
        setUploadBusy(false);
        updateStatus("実機とのシリアル接続を切断しました。");
      }
    }, [updateStatus]);

    const openSerial = useCallback(async () => {
      const nav = navigator as NavigatorWithSerial;
      if (!nav.serial) {
        updateStatus("このブラウザはWeb Serial APIに未対応です（Chrome / Edge / Operaで動作します）。");
        return;
      }
      if (isOpenRef.current) return;
      try {
        const port = await nav.serial.requestPort();
        await port.open({ baudRate: 115200 });
        portRef.current = port;
        setIsOpen(true);
        setTermMode("serial");
        clearSerialScreen();
        updateStatus("IchigoJam実機に接続しました (115200 bps)。");

        const reader = port.readable?.getReader();
        if (reader) {
          readerRef.current = reader;
          (async () => {
            try {
              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value) processSerialBytes(value);
              }
            } catch (err) {
              console.error("Serial read loop ended:", err);
            } finally {
              if (isOpenRef.current) {
                await closeSerial();
              }
            }
          })();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        updateStatus(`接続をキャンセル、または失敗しました: ${msg}`);
      }
    }, [clearSerialScreen, closeSerial, processSerialBytes, updateStatus]);

    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const uploadProgramToSerial = useCallback(
      async (
        text: string,
        fileName: string,
        options?: { newFirst?: boolean; listAfter?: boolean }
      ): Promise<boolean> => {
        if (!isOpenRef.current || uploadBusyRef.current) return false;
        uploadCancelRef.current = false;
        setUploadBusy(true);
        uploadBusyRef.current = true;
        updateStatus(`${fileName} を実機へアップロード中...`);

        try {
          if (options?.newFirst) {
            if (!(await writeToPort("\x1b"))) {
              updateStatus("ESCの送信に失敗しました。");
              return false;
            }
            await sleep(150);
            if (uploadCancelRef.current) return false;
            if (!(await writeToPort("\x18NEW\r\n"))) {
              updateStatus("NEWの送信に失敗しました。");
              return false;
            }
            await sleep(500);
          }

          const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
          const lineDelay = speedMode === "fastest" ? 25 : speedMode === "fast" ? 70 : 140;
          const charDelay = speedMode === "fastest" ? 0 : speedMode === "fast" ? 2 : 5;

          for (const line of lines) {
            if (uploadCancelRef.current) {
              updateStatus("アップロードを中止しました。");
              return false;
            }
            const trimmed = line.trim();
            if (!trimmed) continue;

            if (charDelay === 0) {
              const ok = await writeToPort(trimmed + (crlf ? "\r\n" : "\n"));
              if (!ok) return false;
            } else {
              for (const ch of trimmed) {
                if (uploadCancelRef.current) return false;
                const ok = await writeToPort(ch);
                if (!ok) return false;
                await sleep(charDelay);
              }
              const ok = await writeToPort(crlf ? "\r\n" : "\n");
              if (!ok) return false;
            }
            await sleep(lineDelay);
          }

          if (options?.listAfter && !uploadCancelRef.current) {
            await sleep(300);
            if (!(await writeToPort("\x18LIST\r\n"))) {
              updateStatus(`${fileName} のアップロード後にLISTの送信に失敗しました。`);
              return false;
            }
            updateStatus(`${fileName} を送信しました。LISTを確認してF5で手動RUNしてください。`);
          } else {
            updateStatus(`${fileName} を送信しました。`);
          }
          return true;
        } finally {
          setUploadBusy(false);
          uploadBusyRef.current = false;
          terminalElRef.current?.focus();
        }
      },
      [crlf, speedMode, updateStatus, writeToPort]
    );

    const runInSimulator = useCallback(
      async (code: string) => {
        setTermMode("sim");
        const sim = simRef.current;
        if (!sim) return;
        updateStatus("ブラウザシミュレータで実行しています（ESCキーで停止）。");
        terminalElRef.current?.focus();
        await sim.runProgram(code);
      },
      [updateStatus]
    );

    const stopSimulator = useCallback(() => {
      simRef.current?.stop();
      updateStatus("シミュレータを停止しました。");
    }, [updateStatus]);

    useImperativeHandle(
      ref,
      () => ({
        isConnected: () => isOpenRef.current,
        isBusy: () => uploadBusyRef.current,
        openSerial,
        closeSerial,
        uploadProgramToSerial,
        runInSimulator,
        stopSimulator,
      }),
      [closeSerial, openSerial, runInSimulator, stopSimulator, uploadProgramToSerial]
    );

    const sendCommand = async (cmd: string) => {
      if (termMode === "serial" && isOpen) {
        if (cmd === "ESC") {
          await writeToPort("\x1b");
        } else if (cmd === "RESET") {
          await writeToPort("\x18RESET\r\n");
        } else {
          await writeToPort(`\x18${cmd}\r\n`);
        }
        terminalElRef.current?.focus();
        return;
      }

      const sim = simRef.current;
      if (!sim) return;
      if (cmd === "ESC") {
        sim.stop();
        updateStatus("プログラムを停止しました。");
      } else if (cmd === "CLS") {
        sim.pushKey(13);
        sim.loadProgram(editorCode);
        await sim.runProgram("10 CLS");
      } else if (cmd === "LIST") {
        sim.loadProgram(editorCode);
        sim.listProgram();
      } else if (cmd === "RUN") {
        await runInSimulator(editorCode);
      } else if (cmd === "RESET") {
        sim.stop();
        sim.setVideoMode(1);
        updateStatus("シミュレータをリセットしました。");
      }
      terminalElRef.current?.focus();
    };

    const handleVideoToggle = (nextBig: boolean, nextInvert: boolean) => {
      const mode = (nextBig ? 3 : 1) + (nextInvert ? 1 : 0);
      setBigMode(nextBig);
      setInvertMode(nextInvert);
      const nextCols = nextBig ? 16 : 32;
      const nextRows = nextBig ? 12 : 24;
      setCols(nextCols);
      setRows(nextRows);

      if (termMode === "serial" && isOpen) {
        serialDimsRef.current = { cols: nextCols, rows: nextRows };
        clearSerialScreen();
        writeToPort(`\x18VIDEO ${mode}\r\n`);
      } else {
        simRef.current?.setVideoMode(mode);
      }
    };

    const handleTerminalKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      const key = e.key;
      if (key === "Tab" || key === "F5") return;
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " ", "Backspace", "Enter", "Escape"].includes(key)) {
        e.preventDefault();
      }

      let code = 0;
      if (key === "Escape") code = 27;
      else if (key === "Enter") code = 13;
      else if (key === "Backspace") code = 8;
      else if (key === "ArrowLeft") code = 28;
      else if (key === "ArrowRight") code = 29;
      else if (key === "ArrowUp") code = 30;
      else if (key === "ArrowDown") code = 31;
      else if (key.length === 1) {
        const ch = upperCase ? key.toUpperCase() : key;
        code = ch.charCodeAt(0);
      }

      if (termMode === "serial" && isOpen) {
        if (code === 13) writeToPort(crlf ? "\r\n" : "\r");
        else if (code > 0 && code <= 127) writeToPort(String.fromCharCode(code));
      } else if (code > 0) {
        simRef.current?.pushKey(code, key, true);
      }
    };

    const handleTerminalKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (termMode === "sim") {
        simRef.current?.pushKey(0, e.key, false);
      }
    };

    const copyScreen = async () => {
      const text = grid.map((r) => r.join("").trimEnd()).join("\n").trimEnd();
      try {
        await navigator.clipboard.writeText(text);
        updateStatus("画面テキストをクリップボードにコピーしました。");
      } catch {
        updateStatus("画面のコピーに失敗しました。");
      }
    };

    const downloadScreenList = () => {
      const text = grid.map((r) => r.join("").trimEnd()).join("\n").trimEnd();
      const blob = new Blob([text + "\n"], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "ichigojam_screen.txt";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      updateStatus("画面内容を ichigojam_screen.txt として保存しました。");
    };

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0] || null;
      setUploadFileObj(file);
      setUploadData(null);
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const decoded = new TextDecoder(encoding).decode(reader.result as ArrayBuffer);
          setUploadData(decoded);
          updateStatus(`${file.name} を読み込みました（${decoded.length}文字）。`);
        } catch (err) {
          updateStatus(`ファイル読み込みエラー: ${err instanceof Error ? err.message : String(err)}`);
        }
      };
      reader.readAsArrayBuffer(file);
    };

    const effectiveCell = cellSize * (bigMode ? 2 : 1);
    const fgHex = COLOR_HEX[termColor];

    return (
      <section
        id="term-section"
        aria-labelledby="term-heading"
        className="rounded-xl border border-[#26303d] bg-[#141a22] p-4 sm:p-6"
      >
        {/* Terminal Header & Mode Switch */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#26303d] pb-4">
          <div className="flex items-center gap-3">
            <Terminal className="h-5 w-5 text-[#e11d48]" aria-hidden="true" />
            <div>
              <h2 id="term-heading" className="text-base font-semibold text-[#f0f6fc]">
                32×24 IchigoJam TERM &amp; ブラウザ実行
              </h2>
              <p className="text-xs text-[#8b949e]">
                画面サイズ {cols}×{rows}（4:3比率）· 実機シリアル転送とブラウザ内シミュレーションを切り替え可能
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-lg border border-[#26303d] bg-[#0d1117] p-1"
              role="tablist"
              aria-label="端末動作モード"
            >
              <button
                type="button"
                role="tab"
                aria-selected={termMode === "sim"}
                onClick={() => setTermMode("sim")}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  termMode === "sim"
                    ? "bg-[#212936] text-[#f0f6fc]"
                    : "text-[#8b949e] hover:text-[#f0f6fc]"
                }`}
              >
                ブラウザ実行
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={termMode === "serial"}
                onClick={() => setTermMode("serial")}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  termMode === "serial"
                    ? "bg-[#212936] text-[#f0f6fc]"
                    : "text-[#8b949e] hover:text-[#f0f6fc]"
                }`}
              >
                実機シリアル
              </button>
            </div>

            {!isOpen ? (
              <button
                type="button"
                onClick={openSerial}
                disabled={!serialSupported}
                title={
                  serialSupported
                    ? "Web Serial APIでIchigoJamに接続"
                    : "Chrome / Edge / Operaで接続できます"
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#303a48] bg-[#1c2430] px-3 py-1.5 text-xs font-medium text-[#e6edf3] hover:bg-[#263040] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0 transition-colors"
              >
                <Plug className="h-3.5 w-3.5" aria-hidden="true" />
                実機接続
              </button>
            ) : (
              <button
                type="button"
                onClick={closeSerial}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#be123c] bg-[#e11d48]/20 px-3 py-1.5 text-xs font-medium text-[#fda4af] hover:bg-[#e11d48]/30 whitespace-nowrap shrink-0 transition-colors"
              >
                <PlugZap className="h-3.5 w-3.5" aria-hidden="true" />
                接続解除
              </button>
            )}
          </div>
        </div>

        {/* Display & Serial Options Bar */}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[#26303d] bg-[#0d1117] px-3 py-2.5 text-xs text-[#c9d1d9]">
          <div className="flex items-center gap-1.5">
            <label htmlFor="fontSEL" className="text-[#8b949e]">
              フォント
            </label>
            <select
              id="fontSEL"
              value={fontFamily}
              onChange={(e) => setFontFamily(e.target.value)}
              className="rounded border border-[#303a48] bg-[#161c24] px-2 py-1 text-xs text-[#e6edf3] focus:outline-none focus:ring-1 focus:ring-[#e11d48]"
            >
              <option value="'JetBrains Mono', monospace">JetBrains Mono</option>
              <option value="'Lucida Console', monospace">Lucida Console</option>
              <option value="Consolas, monospace">Consolas</option>
              <option value="monospace">Monospace</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <label htmlFor="sizeSEL" className="text-[#8b949e]">
              サイズ
            </label>
            <select
              id="sizeSEL"
              value={cellSize}
              onChange={(e) => setCellSize(Number(e.target.value))}
              className="rounded border border-[#303a48] bg-[#161c24] px-2 py-1 text-xs text-[#e6edf3] tabular-nums focus:outline-none focus:ring-1 focus:ring-[#e11d48]"
            >
              <option value={12}>12</option>
              <option value={14}>14</option>
              <option value={15}>15</option>
              <option value={16}>16</option>
              <option value={18}>18</option>
              <option value={20}>20</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <label htmlFor="colorSEL" className="text-[#8b949e]">
              表示色
            </label>
            <select
              id="colorSEL"
              value={termColor}
              onChange={(e) => setTermColor(e.target.value as TermColor)}
              className="rounded border border-[#303a48] bg-[#161c24] px-2 py-1 text-xs text-[#e6edf3] focus:outline-none focus:ring-1 focus:ring-[#e11d48]"
            >
              <option value="yellow">yellow</option>
              <option value="green">green</option>
              <option value="cyan">cyan</option>
              <option value="white">white</option>
              <option value="red">red</option>
              <option value="blue">blue</option>
              <option value="magenta">magenta</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <label htmlFor="speedSEL" className="text-[#8b949e]">
              送信速度
            </label>
            <select
              id="speedSEL"
              value={speedMode}
              onChange={(e) => setSpeedMode(e.target.value as SpeedMode)}
              className="rounded border border-[#303a48] bg-[#161c24] px-2 py-1 text-xs text-[#e6edf3] focus:outline-none focus:ring-1 focus:ring-[#e11d48]"
            >
              <option value="normal">標準</option>
              <option value="fast">高速</option>
              <option value="fastest">最速</option>
            </select>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={bigMode}
              onChange={(e) => handleVideoToggle(e.target.checked, invertMode)}
              className="accent-[#e11d48]"
            />
            <span>拡大 (VIDEO3)</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={invertMode}
              onChange={(e) => handleVideoToggle(bigMode, e.target.checked)}
              className="accent-[#e11d48]"
            />
            <span>反転 (VIDEO2)</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={upperCase}
              onChange={(e) => setUpperCase(e.target.checked)}
              className="accent-[#e11d48]"
            />
            <span>大文字変換</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={crlf}
              onChange={(e) => setCrlf(e.target.checked)}
              className="accent-[#e11d48]"
            />
            <span>CR+LF</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={localEcho}
              onChange={(e) => setLocalEcho(e.target.checked)}
              className="accent-[#e11d48]"
            />
            <span>ローカルエコー</span>
          </label>
        </div>

        {/* Virtual Hardware Strip (LED, WS2812 RGB, Physical BTN) + Quick Run Controls */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#26303d] bg-[#0d1117] px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="text-[#8b949e]">ONBOARD LED:</span>
              <span
                className="inline-block h-3.5 w-3.5 rounded-sm border border-[#303a48] transition-colors"
                style={{
                  backgroundColor: hwState.led ? "#ef4444" : "#1f2937",
                  boxShadow: hwState.led ? "0 0 10px rgba(239,68,68,0.85)" : "none",
                }}
                aria-label={hwState.led ? "LED 点灯" : "LED 消灯"}
              />
              <span className="font-mono text-[11px] text-[#c9d1d9] tabular-nums">
                {hwState.led ? "ON" : "OFF"}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[#8b949e]">WS2812 RGB:</span>
              <div className="flex items-center gap-1.5">
                {hwState.wsLeds.map(([r, g, b], idx) => {
                  const active = r > 0 || g > 0 || b > 0;
                  const displayR = active ? Math.min(255, Math.max(40, r * 4)) : 24;
                  const displayG = active ? Math.min(255, Math.max(40, g * 4)) : 31;
                  const displayB = active ? Math.min(255, Math.max(40, b * 4)) : 43;
                  return (
                    <span
                      key={idx}
                      title={`WS2812 #${idx}: G=${g}, R=${r}, B=${b}`}
                      className="inline-block h-4 w-4 rounded-sm border border-[#303a48] transition-colors"
                      style={{
                        backgroundColor: active
                          ? `rgb(${displayR}, ${displayG}, ${displayB})`
                          : "#18202b",
                        boxShadow: active
                          ? `0 0 12px rgba(${displayR}, ${displayG}, ${displayB}, 0.75)`
                          : "none",
                      }}
                    />
                  );
                })}
              </div>
              <span className="font-mono text-[11px] text-[#8b949e] tabular-nums">
                ({hwState.wsLeds[0]?.[0] ?? 0},{hwState.wsLeds[0]?.[1] ?? 0},
                {hwState.wsLeds[0]?.[2] ?? 0})
              </span>
            </div>

            <button
              type="button"
              onMouseDown={() => simRef.current?.setVirtualBtn(true)}
              onMouseUp={() => simRef.current?.setVirtualBtn(false)}
              onMouseLeave={() => simRef.current?.setVirtualBtn(false)}
              onTouchStart={() => simRef.current?.setVirtualBtn(true)}
              onTouchEnd={() => simRef.current?.setVirtualBtn(false)}
              className="rounded border border-[#3a4656] bg-[#1d2530] px-2.5 py-1 text-[11px] font-medium text-[#e6edf3] active:bg-[#e11d48] active:text-white whitespace-nowrap shrink-0"
            >
              BTN 押下
            </button>
          </div>

          <div className="flex items-center gap-2">
            {termMode === "sim" && (
              <>
                <button
                  type="button"
                  onClick={() => runInSimulator(editorCode)}
                  disabled={!editorCode.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#e11d48] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#be123c] disabled:opacity-45 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  エディタのコードを実行 (RUN)
                </button>
                {simRunning && (
                  <button
                    type="button"
                    onClick={stopSimulator}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#3a4656] bg-[#1d2530] px-2.5 py-1.5 text-xs font-medium text-[#fda4af] hover:bg-[#2a3342] whitespace-nowrap shrink-0"
                  >
                    <Square className="h-3 w-3" aria-hidden="true" />
                    ESC 停止
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* 32x24 CRT Terminal Viewport */}
        <div className="mt-4 flex justify-center overflow-x-auto">
          <div
            className="inline-block rounded-lg border-2 border-[#303a48] bg-[#060404] p-2"
            style={{
              filter: invertMode ? "invert(1)" : undefined,
            }}
          >
            <div
              ref={terminalElRef}
              id="terminal"
              tabIndex={0}
              onKeyDown={handleTerminalKeyDown}
              onKeyUp={handleTerminalKeyUp}
              aria-label="IchigoJam 32x24 ターミナル画面"
              className="cursor-text select-none outline-none focus-visible:ring-2 focus-visible:ring-[#e11d48]"
              style={{
                width: effectiveCell * cols,
                height: effectiveCell * rows,
                backgroundColor: "#060404",
                color: fgHex,
                fontFamily,
                fontSize: Math.round(effectiveCell * 0.78),
                lineHeight: `${effectiveCell}px`,
              }}
            >
              {grid.map((row, y) => (
                <div
                  key={y}
                  className="flex"
                  style={{ width: effectiveCell * cols, height: effectiveCell }}
                >
                  {row.map((ch, x) => {
                    const isCursor = x === cursorX && y === cursorY;
                    return (
                      <span
                        key={x}
                        className="inline-flex items-center justify-center whitespace-pre overflow-hidden"
                        style={{
                          width: effectiveCell,
                          height: effectiveCell,
                          backgroundColor: isCursor ? fgHex : "transparent",
                          color: isCursor ? "#060404" : fgHex,
                        }}
                      >
                        {ch}
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Function Key Bar */}
        <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-5 lg:grid-cols-10">
          {[
            { label: "ESC", sub: "中止", cmd: "ESC", serialOnly: false },
            { label: "F1", sub: "CLS", cmd: "CLS", serialOnly: false },
            { label: "F2", sub: "LOAD", cmd: "LOAD", serialOnly: true },
            { label: "F3", sub: "SAVE", cmd: "SAVE", serialOnly: true },
            { label: "F4", sub: "LIST", cmd: "LIST", serialOnly: false },
            { label: "F5", sub: "RUN", cmd: "RUN", serialOnly: false },
            { label: "F6", sub: "FILES", cmd: "FILES", serialOnly: true },
            { label: "F7", sub: "RESET", cmd: "RESET", serialOnly: false },
          ].map((btn) => {
            const disabled =
              termMode === "serial" ? !isOpen : btn.serialOnly;
            return (
              <button
                key={btn.label}
                type="button"
                disabled={disabled}
                onClick={() => sendCommand(btn.cmd)}
                className="flex flex-col items-center justify-center rounded-md border border-[#303a48] bg-[#1a222d] px-2 py-2 text-xs text-[#e6edf3] hover:bg-[#242e3c] disabled:cursor-not-allowed disabled:opacity-40 transition-colors"
              >
                <span className="font-mono text-[11px] font-semibold text-[#f0f6fc]">
                  {btn.label}
                </span>
                <span className="text-[10px] text-[#8b949e]">{btn.sub}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={copyScreen}
            className="flex flex-col items-center justify-center rounded-md border border-[#303a48] bg-[#1a222d] px-2 py-2 text-xs text-[#e6edf3] hover:bg-[#242e3c] transition-colors"
          >
            <Copy className="h-3.5 w-3.5 text-[#f0f6fc]" aria-hidden="true" />
            <span className="mt-0.5 text-[10px] text-[#8b949e]">画面複製</span>
          </button>

          <button
            type="button"
            onClick={downloadScreenList}
            className="flex flex-col items-center justify-center rounded-md border border-[#303a48] bg-[#1a222d] px-2 py-2 text-xs text-[#e6edf3] hover:bg-[#242e3c] transition-colors"
          >
            <Download className="h-3.5 w-3.5 text-[#f0f6fc]" aria-hidden="true" />
            <span className="mt-0.5 text-[10px] text-[#8b949e]">画面保存</span>
          </button>
        </div>

        {/* File Upload to Real IchigoJam + Status */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#26303d] bg-[#0d1117] px-3 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="selfile" className="text-[#8b949e]">
              ファイル送信:
            </label>
            <input
              id="selfile"
              type="file"
              accept=".txt,.bas"
              disabled={!isOpen}
              onChange={handleFileSelect}
              className="max-w-[220px] rounded border border-[#303a48] bg-[#161c24] px-2 py-1 text-xs text-[#c9d1d9] disabled:opacity-45"
            />
            <select
              aria-label="文字コード"
              value={encoding}
              onChange={(e) => setEncoding(e.target.value as "utf-8" | "shift_jis")}
              className="rounded border border-[#303a48] bg-[#161c24] px-2 py-1 text-xs text-[#e6edf3]"
            >
              <option value="utf-8">UTF-8</option>
              <option value="shift_jis">Shift_JIS</option>
            </select>
            <button
              type="button"
              disabled={!isOpen || !uploadData}
              onClick={() => {
                if (uploadData) {
                  uploadProgramToSerial(uploadData, uploadFileObj?.name || "ファイル");
                }
              }}
              className="inline-flex items-center gap-1 rounded border border-[#303a48] bg-[#1c2430] px-2.5 py-1 text-xs text-[#e6edf3] hover:bg-[#263040] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {uploadBusy ? "送信停止" : "実機へ送信"}
            </button>
          </div>

          <span className="text-xs text-[#8b949e]" aria-live="polite">
            {termStatus}
          </span>
        </div>

        {/* Serial HEX RX Log */}
        <details className="mt-3 rounded-lg border border-[#26303d] bg-[#0d1117] px-3 py-2 text-xs text-[#8b949e]">
          <summary className="cursor-pointer select-none font-medium text-[#c9d1d9]">
            受信ログ (HEX)
          </summary>
          <div className="mt-2 flex items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={rxLogging}
                onChange={(e) => setRxLogging(e.target.checked)}
                className="accent-[#e11d48]"
              />
              <span>記録</span>
            </label>
            <button
              type="button"
              onClick={() => setRxLog("")}
              className="inline-flex items-center gap-1 rounded border border-[#303a48] bg-[#161c24] px-2 py-1 text-xs text-[#c9d1d9] hover:bg-[#222a36]"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              クリア
            </button>
            <button
              type="button"
              onClick={() => {
                clearSerialScreen();
                simRef.current?.setVideoMode(1);
              }}
              className="inline-flex items-center gap-1 rounded border border-[#303a48] bg-[#161c24] px-2 py-1 text-xs text-[#c9d1d9] hover:bg-[#222a36]"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              画面初期化
            </button>
          </div>
          <pre className="mt-2 max-h-40 overflow-auto rounded border border-[#26303d] bg-[#080b10] p-2 font-mono text-[11px] leading-relaxed text-[#4ade80] whitespace-pre-wrap">
            {rxLog || "（受信データはまだありません）"}
          </pre>
        </details>
      </section>
    );
  }
);
