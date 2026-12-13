export type TermColor = "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white";

export interface HardwareState {
  led: boolean;
  wsLeds: Array<[number, number, number]>; // [R, G, B] 0..255
}

export interface SimulatorCallbacks {
  onScreenChange: (grid: string[][], cursorX: number, cursorY: number, cols: number, rows: number, invert: boolean) => void;
  onHardwareChange: (hw: HardwareState) => void;
  onRunningChange: (running: boolean) => void;
  onLog?: (msg: string) => void;
}

function toInt16(n: number): number {
  const truncated = Math.trunc(n) | 0;
  const wrapped = ((truncated + 32768) % 65536 + 65536) % 65536 - 32768;
  return wrapped;
}

class SoundEngine {
  private ctx: AudioContext | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  beep(period = 10, lenTicks = 3) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const freq = Math.max(80, Math.min(4000, 440 * (10 / Math.max(1, period))));
    const duration = Math.max(0.03, Math.min(2.0, (lenTicks / 60)));
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  }

  async playMml(mml: string, shouldStop: () => boolean) {
    const noteSemis: Record<string, number> = {
      C: 0,
      D: 2,
      E: 4,
      F: 5,
      G: 7,
      A: 9,
      B: 11,
    };
    let octave = 4;
    let defaultLen = 4;
    let tempo = 120;
    const s = mml.toUpperCase();
    let i = 0;

    while (i < s.length && !shouldStop()) {
      const ch = s[i];
      if (ch === "O" && i + 1 < s.length) {
        const num = parseInt(s.slice(i + 1), 10);
        if (!Number.isNaN(num)) {
          octave = Math.max(1, Math.min(7, num));
          i += 1 + String(num).length;
          continue;
        }
      } else if (ch === "L" && i + 1 < s.length) {
        const num = parseInt(s.slice(i + 1), 10);
        if (!Number.isNaN(num) && num > 0) {
          defaultLen = num;
          i += 1 + String(num).length;
          continue;
        }
      } else if (ch === "T" && i + 1 < s.length) {
        const num = parseInt(s.slice(i + 1), 10);
        if (!Number.isNaN(num) && num >= 30) {
          tempo = num;
          i += 1 + String(num).length;
          continue;
        }
      } else if (ch === ">") {
        octave = Math.min(7, octave + 1);
      } else if (ch === "<") {
        octave = Math.max(1, octave - 1);
      } else if (ch === "R" || ch in noteSemis) {
        i++;
        let semi = ch === "R" ? -1 : noteSemis[ch];
        if (semi >= 0 && i < s.length && (s[i] === "+" || s[i] === "#" || s[i] === "-")) {
          semi += s[i] === "-" ? -1 : 1;
          i++;
        }
        let lenStr = "";
        while (i < s.length && /\d/.test(s[i])) {
          lenStr += s[i++];
        }
        const noteLen = lenStr ? Math.max(1, parseInt(lenStr, 10)) : defaultLen;
        let dot = false;
        if (i < s.length && s[i] === ".") {
          dot = true;
          i++;
        }
        const quarterMs = (60 / tempo) * 1000;
        const durMs = quarterMs * (4 / noteLen) * (dot ? 1.5 : 1);

        if (semi >= 0) {
          const midi = (octave + 1) * 12 + semi;
          const freq = 440 * Math.pow(2, (midi - 69) / 12);
          const ctx = this.ensureContext();
          if (ctx) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "square";
            osc.frequency.setValueAtTime(freq, ctx.currentTime);
            gain.gain.setValueAtTime(0.055, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (durMs * 0.88) / 1000);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + (durMs * 0.9) / 1000);
          }
        }
        await new Promise((r) => setTimeout(r, durMs));
        continue;
      }
      i++;
    }
  }
}

export class IchigoJamSimulator {
  private cols = 32;
  private rows = 24;
  private invert = false;
  private grid: string[][] = [];
  private cursorX = 0;
  private cursorY = 0;
  private vars: Record<string, number> = {};
  private arr: number[] = new Array(102).fill(0);
  private program = new Map<number, string>();
  private running = false;
  private stopFlag = false;
  private keyQueue: number[] = [];
  private heldKeys = new Set<string>();
  private virtualBtn = false;
  private tickStart = Date.now();
  private hw: HardwareState = { led: false, wsLeds: [[0, 0, 0]] };
  private sound = new SoundEngine();
  private callbacks: SimulatorCallbacks;
  private inputBuffer = "";
  private waitingInputResolve: ((val: string) => void) | null = null;

  constructor(callbacks: SimulatorCallbacks) {
    this.callbacks = callbacks;
    this.resetScreen(false);
    this.printBanner();
  }

  private resetScreen(emit = true) {
    this.grid = Array.from({ length: this.rows }, () => Array(this.cols).fill(" "));
    this.cursorX = 0;
    this.cursorY = 0;
    if (emit) this.emitScreen();
  }

  private emitScreen() {
    this.callbacks.onScreenChange(
      this.grid.map((row) => [...row]),
      this.cursorX,
      this.cursorY,
      this.cols,
      this.rows,
      this.invert
    );
  }

  private printBanner() {
    this.printLine("IchigoJam BASIC 1.6.1 Sim");
    this.printLine("OK");
  }

  public setVideoMode(mode: number) {
    const big = mode === 3 || mode === 4;
    this.invert = mode === 2 || mode === 4;
    this.cols = big ? 16 : 32;
    this.rows = big ? 12 : 24;
    this.resetScreen();
  }

  public isRunning(): boolean {
    return this.running;
  }

  public setVirtualBtn(pressed: boolean) {
    this.virtualBtn = pressed;
  }

  public pushKey(code: number, keyName?: string, isDown = true) {
    if (keyName) {
      if (isDown) this.heldKeys.add(keyName);
      else this.heldKeys.delete(keyName);
    }
    if (!isDown) return;

    if (code === 27) {
      // ESC stops program
      this.stop();
      return;
    }

    if (this.waitingInputResolve) {
      if (code === 13) {
        const res = this.inputBuffer;
        this.inputBuffer = "";
        this.newLine();
        const resolve = this.waitingInputResolve;
        this.waitingInputResolve = null;
        resolve(res);
      } else if (code === 8) {
        if (this.inputBuffer.length > 0) {
          this.inputBuffer = this.inputBuffer.slice(0, -1);
          if (this.cursorX > 0) {
            this.cursorX--;
            this.grid[this.cursorY][this.cursorX] = " ";
            this.emitScreen();
          }
        }
      } else if (code >= 32 && code <= 126) {
        const ch = String.fromCharCode(code);
        this.inputBuffer += ch;
        this.putChar(ch);
        this.emitScreen();
      }
      return;
    }

    if (this.running) {
      this.keyQueue.push(code);
      if (this.keyQueue.length > 16) this.keyQueue.shift();
      return;
    }

    // Immediate interactive shell mode
    if (code === 13) {
      const lineText = this.getCurrentInputLine().trim();
      this.newLine();
      this.executeImmediate(lineText);
    } else if (code === 8) {
      if (this.cursorX > 0) {
        this.cursorX--;
        this.grid[this.cursorY][this.cursorX] = " ";
        this.emitScreen();
      }
    } else if (code >= 32 && code <= 126) {
      this.putChar(String.fromCharCode(code).toUpperCase());
      this.emitScreen();
    }
  }

  private getCurrentInputLine(): string {
    return this.grid[this.cursorY].join("").trimEnd();
  }

  public loadProgram(codeText: string) {
    this.stop();
    this.program.clear();
    const lines = codeText.replace(/\r\n/g, "\n").split("\n");
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const m = trimmed.match(/^(\d+)\s+(.+)$/);
      if (m) {
        const num = parseInt(m[1], 10);
        if (num >= 1 && num <= 32767) {
          this.program.set(num, m[2]);
        }
      }
    }
  }

  public listProgram() {
    const sorted = [...this.program.keys()].sort((a, b) => a - b);
    for (const ln of sorted) {
      this.printLine(`${ln} ${this.program.get(ln)}`);
    }
    this.printLine("OK");
  }

  public stop() {
    this.stopFlag = true;
    if (this.waitingInputResolve) {
      const r = this.waitingInputResolve;
      this.waitingInputResolve = null;
      r("0");
    }
  }

  public clearProgram() {
    this.stop();
    this.program.clear();
    this.printLine("OK");
  }

  private scrollUp() {
    this.grid.shift();
    this.grid.push(Array(this.cols).fill(" "));
  }

  private scrollDir(dir: number) {
    if (dir === 0) {
      this.scrollUp();
    } else if (dir === 2) {
      this.grid.pop();
      this.grid.unshift(Array(this.cols).fill(" "));
    } else if (dir === 1) {
      for (let y = 0; y < this.rows; y++) {
        this.grid[y].pop();
        this.grid[y].unshift(" ");
      }
    } else if (dir === 3) {
      for (let y = 0; y < this.rows; y++) {
        this.grid[y].shift();
        this.grid[y].push(" ");
      }
    }
    this.emitScreen();
  }

  private putChar(ch: string) {
    if (ch === "\n") {
      this.newLine();
      return;
    }
    if (this.cursorX >= this.cols) {
      this.newLine();
    }
    this.grid[this.cursorY][this.cursorX] = ch;
    this.cursorX++;
  }

  private newLine() {
    this.cursorX = 0;
    if (this.cursorY >= this.rows - 1) {
      this.scrollUp();
    } else {
      this.cursorY++;
    }
    this.emitScreen();
  }

  private printText(text: string, newline = true) {
    for (const ch of text) {
      this.putChar(ch);
    }
    if (newline) {
      this.newLine();
    } else {
      this.emitScreen();
    }
  }

  private printLine(text: string) {
    this.printText(text, true);
  }

  private async executeImmediate(line: string) {
    if (!line) return;
    const lineMatch = line.match(/^(\d+)\s*(.*)$/);
    if (lineMatch) {
      const ln = parseInt(lineMatch[1], 10);
      const body = lineMatch[2].trim();
      if (!body) {
        this.program.delete(ln);
      } else {
        this.program.set(ln, body);
      }
      return;
    }
    const upper = line.toUpperCase();
    if (upper === "LIST") {
      this.listProgram();
    } else if (upper === "NEW") {
      this.clearProgram();
    } else if (upper === "RUN") {
      await this.runProgram();
    } else if (upper === "CLS") {
      this.resetScreen();
      this.printLine("OK");
    } else {
      await this.execStatements(line);
      if (!this.running) this.printLine("OK");
    }
  }

  public async runProgram(codeText?: string) {
    if (typeof codeText === "string") {
      this.loadProgram(codeText);
    }
    this.stop();
    await new Promise((r) => setTimeout(r, 10));

    this.stopFlag = false;
    this.running = true;
    this.callbacks.onRunningChange(true);
    this.vars = {};
    this.arr.fill(0);
    this.keyQueue = [];
    this.tickStart = Date.now();
    this.hw = { led: false, wsLeds: [[0, 0, 0]] };
    this.callbacks.onHardwareChange({ ...this.hw });

    const lineNumbers = [...this.program.keys()].sort((a, b) => a - b);
    const lineIndexMap = new Map<number, number>();
    lineNumbers.forEach((ln, idx) => lineIndexMap.set(ln, idx));

    interface ForFrame {
      varName: string;
      end: number;
      step: number;
      lineIdx: number;
      stmtIdx: number;
    }
    const gosubStack: Array<{ lineIdx: number; stmtIdx: number }> = [];
    const forStack: ForFrame[] = [];

    let pcLine = 0;
    let pcStmt = 0;
    let ops = 0;

    try {
      while (pcLine < lineNumbers.length && !this.stopFlag) {
        const ln = lineNumbers[pcLine];
        const rawLine = this.program.get(ln) || "";
        const stmts = this.splitStatements(rawLine);
        if (pcStmt >= stmts.length) {
          pcLine++;
          pcStmt = 0;
          continue;
        }

        const stmt = stmts[pcStmt].trim();
        let jumped = false;

        if (stmt && !stmt.startsWith("'") && !stmt.toUpperCase().startsWith("REM")) {
          const result = await this.execSingleStatement(stmt, {
            onGoto: (targetLn) => {
              const targetIdx = lineIndexMap.get(targetLn);
              if (targetIdx === undefined) {
                throw new Error(`Undefined line ${targetLn} in ${ln}`);
              }
              pcLine = targetIdx;
              pcStmt = 0;
              jumped = true;
            },
            onGosub: (targetLn) => {
              const targetIdx = lineIndexMap.get(targetLn);
              if (targetIdx === undefined) {
                throw new Error(`Undefined line ${targetLn} in ${ln}`);
              }
              gosubStack.push({ lineIdx: pcLine, stmtIdx: pcStmt + 1 });
              pcLine = targetIdx;
              pcStmt = 0;
              jumped = true;
            },
            onReturn: () => {
              const frame = gosubStack.pop();
              if (!frame) throw new Error(`RETURN without GOSUB in ${ln}`);
              pcLine = frame.lineIdx;
              pcStmt = frame.stmtIdx;
              jumped = true;
            },
            onEnd: () => {
              this.stopFlag = true;
              jumped = true;
            },
            onFor: (varName, start, end, step) => {
              this.vars[varName] = toInt16(start);
              forStack.push({
                varName,
                end: toInt16(end),
                step: toInt16(step),
                lineIdx: pcLine,
                stmtIdx: pcStmt + 1,
              });
            },
            onNext: (varName) => {
              const frame = forStack[forStack.length - 1];
              if (!frame) throw new Error(`NEXT without FOR in ${ln}`);
              if (varName && frame.varName !== varName) {
                throw new Error(`NEXT ${varName} mismatch in ${ln}`);
              }
              const nextVal = toInt16((this.vars[frame.varName] ?? 0) + frame.step);
              this.vars[frame.varName] = nextVal;
              const done = frame.step >= 0 ? nextVal > frame.end : nextVal < frame.end;
              if (!done) {
                pcLine = frame.lineIdx;
                pcStmt = frame.stmtIdx;
                jumped = true;
              } else {
                forStack.pop();
              }
            },
          });

          if (result === "stop") {
            this.stopFlag = true;
            break;
          }
        }

        if (!jumped) {
          pcStmt++;
        }

        ops++;
        if (ops % 120 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      if (!this.stopFlag) {
        this.printLine("OK");
      } else {
        this.printLine("Break");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Syntax error";
      this.printLine(message);
    } finally {
      this.running = false;
      this.callbacks.onRunningChange(false);
    }
  }

  private async execStatements(raw: string) {
    const stmts = this.splitStatements(raw);
    for (const s of stmts) {
      const trimmed = s.trim();
      if (!trimmed || trimmed.startsWith("'") || trimmed.toUpperCase().startsWith("REM")) continue;
      await this.execSingleStatement(trimmed, {
        onGoto: () => {},
        onGosub: () => {},
        onReturn: () => {},
        onEnd: () => { this.stopFlag = true; },
        onFor: () => {},
        onNext: () => {},
      });
    }
  }

  private splitStatements(line: string): string[] {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;
    let inIf = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuotes = !inQuotes;
      if (!inQuotes) {
        if (!inIf && line.slice(i).toUpperCase().startsWith("IF ")) {
          inIf = true;
        }
        if (ch === "'" && !inQuotes) {
          if (current.trim()) result.push(current);
          return result;
        }
        if (ch === ":" && !inIf) {
          result.push(current);
          current = "";
          continue;
        }
      }
      current += ch;
    }
    if (current.trim()) result.push(current);
    return result;
  }

  private async execSingleStatement(
    stmt: string,
    flow: {
      onGoto: (ln: number) => void;
      onGosub: (ln: number) => void;
      onReturn: () => void;
      onEnd: () => void;
      onFor: (v: string, start: number, end: number, step: number) => void;
      onNext: (v?: string) => void;
    }
  ): Promise<"ok" | "stop"> {
    const s = stmt.trim();
    if (!s) return "ok";
    const upper = s.toUpperCase();

    // IF statement
    if (upper.startsWith("IF ")) {
      const rest = s.slice(3).trim();
      const thenIdx = this.findKeywordOutsideQuotes(rest, "THEN");
      let condStr = "";
      let bodyStr = "";
      if (thenIdx >= 0) {
        condStr = rest.slice(0, thenIdx).trim();
        bodyStr = rest.slice(thenIdx + 4).trim();
      } else {
        // IchigoJam allows IF cond stmt without THEN (or GOTO n)
        const parts = this.splitConditionAndBody(rest);
        condStr = parts.cond;
        bodyStr = parts.body;
      }

      const elseIdx = this.findKeywordOutsideQuotes(bodyStr, "ELSE");
      const trueBranch = elseIdx >= 0 ? bodyStr.slice(0, elseIdx).trim() : bodyStr;
      const falseBranch = elseIdx >= 0 ? bodyStr.slice(elseIdx + 4).trim() : "";

      const condVal = this.evalExpr(condStr);
      const chosen = condVal !== 0 ? trueBranch : falseBranch;
      if (!chosen) return "ok";

      if (/^\d+$/.test(chosen)) {
        flow.onGoto(parseInt(chosen, 10));
        return "ok";
      }

      const subStmts = this.splitRawColons(chosen);
      for (const sub of subStmts) {
        const res = await this.execSingleStatement(sub, flow);
        if (res === "stop" || this.stopFlag) return "stop";
      }
      return "ok";
    }

    if (upper === "CLS") {
      this.resetScreen();
      return "ok";
    }
    if (upper === "END" || upper === "STOP") {
      flow.onEnd();
      return "stop";
    }
    if (upper === "RETURN") {
      flow.onReturn();
      return "ok";
    }
    if (upper === "CLT") {
      this.tickStart = Date.now();
      return "ok";
    }

    if (upper.startsWith("LOCATE ")) {
      const args = this.splitArgs(s.slice(7));
      const x = Math.max(0, Math.min(this.cols - 1, this.evalExpr(args[0] || "0")));
      const y = Math.max(0, Math.min(this.rows - 1, this.evalExpr(args[1] || "0")));
      this.cursorX = x;
      this.cursorY = y;
      this.emitScreen();
      return "ok";
    }

    if (upper.startsWith("SCROLL ")) {
      const dir = this.evalExpr(s.slice(7));
      this.scrollDir(dir);
      return "ok";
    }

    if (upper.startsWith("VIDEO ")) {
      const mode = this.evalExpr(s.slice(6));
      this.setVideoMode(mode);
      return "ok";
    }

    if (upper.startsWith("WAIT ")) {
      const ticks = Math.max(0, this.evalExpr(s.slice(5)));
      const ms = (ticks * 1000) / 60;
      const endAt = Date.now() + ms;
      while (Date.now() < endAt && !this.stopFlag) {
        await new Promise((r) => setTimeout(r, Math.min(16, Math.max(1, endAt - Date.now()))));
      }
      return this.stopFlag ? "stop" : "ok";
    }

    if (upper === "BEEP" || upper.startsWith("BEEP ")) {
      const argsStr = s.slice(4).trim();
      if (!argsStr) {
        this.sound.beep(10, 3);
      } else {
        const args = this.splitArgs(argsStr);
        const period = args[0] ? this.evalExpr(args[0]) : 10;
        const len = args[1] ? this.evalExpr(args[1]) : 3;
        this.sound.beep(period, len);
      }
      return "ok";
    }

    if (upper.startsWith("PLAY ")) {
      const arg = s.slice(5).trim();
      const strMatch = arg.match(/^"(.*)"$/);
      if (strMatch) {
        await this.sound.playMml(strMatch[1], () => this.stopFlag);
      }
      return "ok";
    }

    if (upper.startsWith("LED ")) {
      const val = this.evalExpr(s.slice(4));
      this.hw = { ...this.hw, led: val !== 0 };
      this.callbacks.onHardwareChange({ ...this.hw });
      return "ok";
    }

    if (upper.startsWith("WS.LED ")) {
      const args = this.splitArgs(s.slice(7));
      const count = Math.max(1, Math.min(16, this.evalExpr(args[0] || "1")));
      const leds: Array<[number, number, number]> = [];
      for (let i = 0; i < count; i++) {
        const g = Math.max(0, Math.min(255, this.arr[i * 3] || 0));
        const r = Math.max(0, Math.min(255, this.arr[i * 3 + 1] || 0));
        const b = Math.max(0, Math.min(255, this.arr[i * 3 + 2] || 0));
        leds.push([r, g, b]);
      }
      this.hw = { ...this.hw, wsLeds: leds };
      this.callbacks.onHardwareChange({ ...this.hw });
      return "ok";
    }

    if (upper.startsWith("GOTO ")) {
      const target = this.evalExpr(s.slice(5));
      flow.onGoto(target);
      return "ok";
    }

    if (upper.startsWith("GOSUB ")) {
      const target = this.evalExpr(s.slice(6));
      flow.onGosub(target);
      return "ok";
    }

    if (upper.startsWith("FOR ")) {
      const m = s.slice(4).match(/^([A-Z])\s*=\s*(.+?)\s+TO\s+(.+?)(?:\s+STEP\s+(.+))?$/i);
      if (!m) throw new Error(`Syntax error in FOR: ${s}`);
      const varName = m[1].toUpperCase();
      const start = this.evalExpr(m[2]);
      const end = this.evalExpr(m[3]);
      const step = m[4] ? this.evalExpr(m[4]) : 1;
      flow.onFor(varName, start, end, step);
      return "ok";
    }

    if (upper === "NEXT" || upper.startsWith("NEXT ")) {
      const v = s.slice(4).trim().toUpperCase();
      flow.onNext(v || undefined);
      return "ok";
    }

    if (upper.startsWith("PRINT") || s.startsWith("?")) {
      const body = s.startsWith("?") ? s.slice(1).trim() : s.slice(5).trim();
      this.execPrint(body);
      return "ok";
    }

    if (upper.startsWith("INPUT ")) {
      let rest = s.slice(6).trim();
      const promptMatch = rest.match(/^"([^"]*)"\s*[,;]\s*(.+)$/);
      if (promptMatch) {
        this.printText(promptMatch[1], false);
        rest = promptMatch[2].trim();
      } else {
        this.printText("?", false);
      }
      const rawInput = await new Promise<string>((resolve) => {
        this.inputBuffer = "";
        this.waitingInputResolve = resolve;
      });
      const num = parseInt(rawInput, 10);
      const val = Number.isNaN(num) ? 0 : toInt16(num);
      const varMatch = rest.match(/^([A-Z])$/i);
      if (varMatch) {
        this.vars[varMatch[1].toUpperCase()] = val;
      }
      return "ok";
    }

    // Assignment: LET A=1, A=1, or [idx]=val
    const assignStr = upper.startsWith("LET ") ? s.slice(4).trim() : s;
    const arrAssign = assignStr.match(/^\[(.+?)\]\s*=\s*(.+)$/);
    if (arrAssign) {
      const idx = this.evalExpr(arrAssign[1]);
      const val = this.evalExpr(arrAssign[2]);
      if (idx >= 0 && idx < this.arr.length) {
        this.arr[idx] = toInt16(val);
      }
      return "ok";
    }

    const varAssign = assignStr.match(/^([A-Z])\s*=\s*(.+)$/i);
    if (varAssign) {
      const v = varAssign[1].toUpperCase();
      this.vars[v] = toInt16(this.evalExpr(varAssign[2]));
      return "ok";
    }

    return "ok";
  }

  private splitRawColons(line: string): string[] {
    const out: string[] = [];
    let cur = "";
    let q = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') q = !q;
      if (line[i] === ":" && !q) {
        out.push(cur);
        cur = "";
      } else {
        cur += line[i];
      }
    }
    if (cur.trim()) out.push(cur);
    return out;
  }

  private findKeywordOutsideQuotes(text: string, kw: string): number {
    let q = false;
    const up = text.toUpperCase();
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '"') q = !q;
      if (!q && up.startsWith(kw, i)) {
        const beforeOk = i === 0 || /[\s)]/.test(text[i - 1]);
        const afterOk = i + kw.length >= text.length || /[\s:]/.test(text[i + kw.length]);
        if (beforeOk && afterOk) return i;
      }
    }
    return -1;
  }

  private splitConditionAndBody(rest: string): { cond: string; body: string } {
    let q = false;
    let paren = 0;
    for (let i = 0; i < rest.length; i++) {
      const ch = rest[i];
      if (ch === '"') q = !q;
      if (q) continue;
      if (ch === "(" || ch === "[") paren++;
      if (ch === ")" || ch === "]") paren--;
      if (paren === 0 && /\s/.test(ch)) {
        const after = rest.slice(i).trim();
        if (/^(GOTO|GOSUB|PRINT|\?|CLS|BEEP|LED|WS\.LED|WAIT|LOCATE|END|STOP|RETURN|[A-Z]\s*=|\[)/i.test(after)) {
          return { cond: rest.slice(0, i).trim(), body: after };
        }
      }
    }
    return { cond: rest, body: "" };
  }

  private execPrint(body: string) {
    if (!body) {
      this.newLine();
      return;
    }
    let output = "";
    let trailingSep = false;
    let i = 0;
    while (i < body.length) {
      while (i < body.length && body[i] === " ") i++;
      if (i >= body.length) break;

      if (body[i] === ";" || body[i] === ",") {
        trailingSep = true;
        if (body[i] === ",") output += " ";
        i++;
        continue;
      }
      trailingSep = false;

      if (body[i] === '"') {
        i++;
        let str = "";
        while (i < body.length && body[i] !== '"') {
          str += body[i++];
        }
        if (body[i] === '"') i++;
        output += str;
      } else {
        let expr = "";
        let paren = 0;
        let q = false;
        while (i < body.length) {
          const ch = body[i];
          if (ch === '"') q = !q;
          if (!q) {
            if (ch === "(" || ch === "[") paren++;
            if (ch === ")" || ch === "]") paren--;
            if (paren === 0 && (ch === ";" || ch === ",")) break;
          }
          expr += ch;
          i++;
        }
        const trimmed = expr.trim();
        if (trimmed) {
          if (/^CHR\$\((.+)\)$/i.test(trimmed)) {
            const code = this.evalExpr(trimmed.slice(5, -1));
            output += String.fromCharCode(Math.max(32, Math.min(126, code)));
          } else {
            output += String(this.evalExpr(trimmed));
          }
        }
      }
    }
    this.printText(output, !trailingSep);
  }

  private splitArgs(s: string): string[] {
    const out: string[] = [];
    let cur = "";
    let paren = 0;
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') q = !q;
      if (!q) {
        if (ch === "(" || ch === "[") paren++;
        if (ch === ")" || ch === "]") paren--;
        if (ch === "," && paren === 0) {
          out.push(cur.trim());
          cur = "";
          continue;
        }
      }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  private evalExpr(exprStr: string): number {
    const tokens = this.tokenize(exprStr);
    let pos = 0;

    const peek = () => tokens[pos] || "";
    const consume = () => tokens[pos++] || "";

    const parseOr = (): number => {
      let left = parseAnd();
      while (peek() === "OR") {
        consume();
        const right = parseAnd();
        left = left !== 0 || right !== 0 ? 1 : 0;
      }
      return left;
    };

    const parseAnd = (): number => {
      let left = parseBitOr();
      while (peek() === "AND") {
        consume();
        const right = parseBitOr();
        left = left !== 0 && right !== 0 ? 1 : 0;
      }
      return left;
    };

    const parseBitOr = (): number => {
      let left = parseBitXor();
      while (peek() === "|") {
        consume();
        left = toInt16(left | parseBitXor());
      }
      return left;
    };

    const parseBitXor = (): number => {
      let left = parseBitAnd();
      while (peek() === "^") {
        consume();
        left = toInt16(left ^ parseBitAnd());
      }
      return left;
    };

    const parseBitAnd = (): number => {
      let left = parseComp();
      while (peek() === "&") {
        consume();
        left = toInt16(left & parseComp());
      }
      return left;
    };

    const parseComp = (): number => {
      let left = parseShift();
      while (["=", "<>", "!=", "<", ">", "<=", ">="].includes(peek())) {
        const op = consume();
        const right = parseShift();
        if (op === "=") left = left === right ? 1 : 0;
        else if (op === "<>" || op === "!=") left = left !== right ? 1 : 0;
        else if (op === "<") left = left < right ? 1 : 0;
        else if (op === ">") left = left > right ? 1 : 0;
        else if (op === "<=") left = left <= right ? 1 : 0;
        else if (op === ">=") left = left >= right ? 1 : 0;
      }
      return left;
    };

    const parseShift = (): number => {
      let left = parseAdd();
      while (peek() === "<<" || peek() === ">>") {
        const op = consume();
        const right = parseAdd();
        left = op === "<<" ? toInt16(left << right) : toInt16(left >> right);
      }
      return left;
    };

    const parseAdd = (): number => {
      let left = parseMul();
      while (peek() === "+" || peek() === "-") {
        const op = consume();
        const right = parseMul();
        left = op === "+" ? toInt16(left + right) : toInt16(left - right);
      }
      return left;
    };

    const parseMul = (): number => {
      let left = parseUnary();
      while (peek() === "*" || peek() === "/" || peek() === "%") {
        const op = consume();
        const right = parseUnary();
        if (op === "*") left = toInt16(left * right);
        else if (op === "/") left = right === 0 ? 0 : toInt16(Math.trunc(left / right));
        else left = right === 0 ? 0 : toInt16(left % right);
      }
      return left;
    };

    const parseUnary = (): number => {
      if (peek() === "-") {
        consume();
        return toInt16(-parseUnary());
      }
      if (peek() === "+") {
        consume();
        return parseUnary();
      }
      if (peek() === "~") {
        consume();
        return toInt16(~parseUnary());
      }
      if (peek() === "NOT") {
        consume();
        return parseUnary() === 0 ? 1 : 0;
      }
      return parsePrimary();
    };

    const parsePrimary = (): number => {
      const tok = consume();
      if (!tok) return 0;
      if (tok === "(") {
        const v = parseOr();
        if (peek() === ")") consume();
        return v;
      }
      if (tok === "[") {
        const idx = parseOr();
        if (peek() === "]") consume();
        return idx >= 0 && idx < this.arr.length ? this.arr[idx] : 0;
      }
      if (/^#\w+$/.test(tok)) {
        return toInt16(parseInt(tok.slice(1), 16) || 0);
      }
      if (/^`[01]+$/.test(tok)) {
        return toInt16(parseInt(tok.slice(1), 2) || 0);
      }
      if (/^\d+$/.test(tok)) {
        return toInt16(parseInt(tok, 10));
      }
      if (tok.startsWith('"') && tok.endsWith('"')) {
        return tok.length >= 3 ? tok.charCodeAt(1) : 0;
      }

      // Built-in functions
      if (peek() === "(") {
        consume(); // '('
        const args: number[] = [];
        if (peek() !== ")") {
          args.push(parseOr());
          while (peek() === ",") {
            consume();
            args.push(parseOr());
          }
        }
        if (peek() === ")") consume();

        switch (tok) {
          case "RND":
            return args[0] > 0 ? Math.floor(Math.random() * args[0]) : 0;
          case "ABS":
            return Math.abs(args[0] || 0);
          case "SGN":
            return Math.sign(args[0] || 0);
          case "TICK":
            return toInt16(Math.floor(((Date.now() - this.tickStart) * 60) / 1000));
          case "INKEY":
            return this.keyQueue.shift() ?? 0;
          case "BTN":
            if (args.length === 0 || args[0] === 0) {
              return this.virtualBtn ? 1 : 0;
            }
            if (args[0] === 28) return this.heldKeys.has("ArrowLeft") ? 1 : 0;
            if (args[0] === 29) return this.heldKeys.has("ArrowRight") ? 1 : 0;
            if (args[0] === 30) return this.heldKeys.has("ArrowUp") ? 1 : 0;
            if (args[0] === 31) return this.heldKeys.has("ArrowDown") ? 1 : 0;
            if (args[0] === 32) return this.heldKeys.has(" ") ? 1 : 0;
            return this.virtualBtn ? 1 : 0;
          case "SCR": {
            const x = args[0] ?? 0;
            const y = args[1] ?? 0;
            if (x < 0 || x >= this.cols || y < 0 || y >= this.rows) return 0;
            const ch = this.grid[y][x];
            return ch === " " ? 0 : ch.charCodeAt(0);
          }
          case "ASC":
            return args[0] ?? 0;
          case "SOUND":
            return 0;
          default:
            return 0;
        }
      }

      // Built-in constants
      if (tok === "LEFT") return 28;
      if (tok === "RIGHT") return 29;
      if (tok === "UP") return 30;
      if (tok === "DOWN") return 31;
      if (tok === "SPACE") return 32;

      if (/^[A-Z]$/.test(tok)) {
        return this.vars[tok] ?? 0;
      }

      return 0;
    };

    return parseOr();
  }

  private tokenize(expr: string): string[] {
    const tokens: string[] = [];
    let i = 0;
    while (i < expr.length) {
      const ch = expr[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === '"') {
        let str = '"';
        i++;
        while (i < expr.length && expr[i] !== '"') {
          str += expr[i++];
        }
        if (expr[i] === '"') str += expr[i++];
        tokens.push(str);
        continue;
      }
      if (ch === "#" && /[0-9A-Fa-f]/.test(expr[i + 1] || "")) {
        let hex = "#";
        i++;
        while (i < expr.length && /[0-9A-Fa-f]/.test(expr[i])) hex += expr[i++];
        tokens.push(hex);
        continue;
      }
      if (ch === "`" && /[01]/.test(expr[i + 1] || "")) {
        let bin = "`";
        i++;
        while (i < expr.length && /[01]/.test(expr[i])) bin += expr[i++];
        tokens.push(bin);
        continue;
      }
      const two = expr.slice(i, i + 2);
      if (["<>", "!=", "<=", ">=", "<<", ">>"].includes(two)) {
        tokens.push(two);
        i += 2;
        continue;
      }
      if ("+-*/%&|^~=<>()[],".includes(ch)) {
        tokens.push(ch);
        i++;
        continue;
      }
      if (/\d/.test(ch)) {
        let num = "";
        while (i < expr.length && /\d/.test(expr[i])) num += expr[i++];
        tokens.push(num);
        continue;
      }
      if (/[A-Za-z]/.test(ch)) {
        let id = "";
        while (i < expr.length && /[A-Za-z0-9$.]/.test(expr[i])) id += expr[i++];
        tokens.push(id.toUpperCase());
        continue;
      }
      i++;
    }
    return tokens;
  }
}
