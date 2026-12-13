export const MAX_PROGRAM_LINE_NUMBER = 32767;
export const PROGRAM_SIZE_WARNING = 4096;
export const MAX_LINE_CHARS_WARNING = 200;

export interface ValidationResult {
  code: string;
  errors: string[];
  warnings: string[];
  lineCount: number;
  byteCount: number;
}

export function normalizeCodeText(text: string): string {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .filter((line) => line.trim().length > 0)
    .join("\n");
}

export function validateBasicCode(text: string): ValidationResult {
  const code = normalizeCodeText(text);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!code) {
    return { code, errors: ["コードが空です。"], warnings, lineCount: 0, byteCount: 0 };
  }

  const lines = code.split("\n");
  const seenLineNumbers = new Set<number>();
  let previousLineNumber = 0;

  lines.forEach((line, index) => {
    const displayLine = index + 1;
    if (/[^\x00-\x7F]/.test(line)) {
      errors.push(`${displayLine}行目: ASCII以外の文字が含まれています。`);
    }
    if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(line)) {
      errors.push(`${displayLine}行目: 未対応の制御文字が含まれています。`);
    }

    const match = line.match(/^(\d+)[ \t]+(\S.*)$/);
    if (!match) {
      errors.push(`${displayLine}行目: 「行番号 + 空白 + 命令」の形式にしてください。`);
      return;
    }

    const lineNumber = Number(match[1]);
    if (!Number.isSafeInteger(lineNumber) || lineNumber < 1 || lineNumber > MAX_PROGRAM_LINE_NUMBER) {
      errors.push(`${displayLine}行目: 行番号は1〜${MAX_PROGRAM_LINE_NUMBER}にしてください。`);
      return;
    }

    if (seenLineNumbers.has(lineNumber)) {
      errors.push(`${displayLine}行目: 行番号${lineNumber}が重複しています。`);
    }

    if (lineNumber <= previousLineNumber) {
      warnings.push("行番号が昇順ではありません。実機では行番号順に登録されます。");
    }

    if (line.length > MAX_LINE_CHARS_WARNING) {
      warnings.push(`${displayLine}行目: ${line.length}文字あります（1行200文字以内を推奨）。`);
    }

    seenLineNumbers.add(lineNumber);
    previousLineNumber = lineNumber;
  });

  if (code.length > PROGRAM_SIZE_WARNING) {
    warnings.push(
      `コードが${code.length}文字あります。実機の4Kプログラム領域（4096バイト）に収まらない可能性があります。`
    );
  }

  return {
    code,
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
    lineCount: lines.length,
    byteCount: code.length,
  };
}

export interface PromptPreset {
  id: string;
  label: string;
  prompt: string;
  sampleCode: string;
  summary: string;
}

export const PROMPT_PRESETS: PromptPreset[] = [
  {
    id: "ws2812",
    label: "WS2812 RGB点灯",
    prompt: "内蔵WS2812を1秒ごとに赤、緑、青へ切り替えるプログラム",
    summary: "RP2040Zero内蔵のWS2812フルカラーLEDを1秒おきに赤・緑・青へ切り替えます。",
    sampleCode: `10 'WS2812 RGB DEMO
20 CLS:?"WS2812 RGB LED"
30 [0]=0:[1]=24:[2]=0:WS.LED 1:?"RED":WAIT 60
40 [0]=24:[1]=0:[2]=0:WS.LED 1:?"GREEN":WAIT 60
50 [0]=0:[1]=0:[2]=24:WS.LED 1:?"BLUE":WAIT 60
60 GOTO 30`,
  },
  {
    id: "kawakudari",
    label: "かわくだりゲーム",
    prompt: "左右キーで障害物を避け続ける定番のかわくだりゲーム（スコア表示付き）",
    summary: "左右の矢印キー（またはA/Dキー）で自機を動かし、迫ってくる障害物を避け続けるゲームです。",
    sampleCode: `10 CLS:X=15:S=0
20 LOCATE X,5:?"O"
30 LOCATE RND(32),23:?"*"
40 WAIT 3
50 K=INKEY()
60 X=X-(K=28)*(X>0)+(K=29)*(X<31)
70 IF SCR(X,5) GOTO 100
80 S=S+1:LOCATE 0,0:?"SCORE:";S
90 GOTO 20
100 LOCATE 10,11:?"GAME OVER":BEEP 30,20:END`,
  },
  {
    id: "led_blink",
    label: "Lチカ＆ビープ",
    prompt: "LEDを0.5秒ごとに点滅させながら、ボタンを押したときだけビープ音を鳴らす",
    summary: "基板上のLEDを0.5秒ごとに点滅させ、BTN押下でビープ音を鳴らします。",
    sampleCode: `10 CLS:?"LED BLINK + BTN BEEP"
20 L=0
30 L=1-L:LED L
40 LOCATE 0,2:?"LED:";L;" BTN:";BTN()
50 IF BTN() BEEP 10,6
60 WAIT 30
70 GOTO 30`,
  },
  {
    id: "piano",
    label: "MMLメロディ",
    prompt: "カエルの歌をMMLのPLAY命令で演奏して、画面に音符とタイトルを表示する",
    summary: "PLAY命令を使ってカエルの歌を演奏し、画面に演奏メッセージを表示します。",
    sampleCode: `10 CLS
20 LOCATE 6,8:?"FROGS SONG (MML)"
30 LOCATE 6,10:?"PLAYING..."
40 PLAY "CDEFEDCREFGAGFERCRC"
50 WAIT 60:?"DONE!"`,
  },
  {
    id: "omikuji",
    label: "おみくじ",
    prompt: "スペースキーかボタンを押すと運勢（DAIKICHIなど）とラッキーナンバーを表示するおみくじ",
    summary: "スペースキーまたはBTNを押すたびに乱数で運勢とラッキーナンバーを占います。",
    sampleCode: `10 CLS:?"ICHIGOJAM OMIKUJI"
20 ?"PRESS SPACE OR BTN!"
30 K=INKEY():IF K<>32 AND BTN()=0 WAIT 2:GOTO 30
40 CLS:R=RND(5):BEEP 8,10
50 IF R=0 ?"DAIKICHI! LUCKY:";RND(99)+1
60 IF R=1 ?"CHUKICHI! LUCKY:";RND(99)+1
70 IF R=2 ?"SHOKICHI! LUCKY:";RND(99)+1
80 IF R=3 ?"KICHI! LUCKY:";RND(99)+1
90 IF R=4 ?"KYO... TRY AGAIN!"
100 WAIT 20:GOTO 20`,
  },
];
