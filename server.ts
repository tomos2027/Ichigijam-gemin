import "dotenv/config";
import express from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import JSZip from "jszip";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MODEL_NAME = "gemini-4-hydrogen";

const ICHIGOJAM_SYSTEM_INSTRUCTION = `You are an expert IchigoJam BASIC 1.6.1 (including RP2040Zero) programmer and instructor.
Your job is to generate or revise valid, runnable IchigoJam BASIC 1.6.1 programs from Japanese or English user instructions.

STRICT ICHIGOJAM BASIC 1.6.1 LANGUAGE & FORMAT RULES:
1. "code" MUST contain ONLY pure ASCII characters (0x20-0x7E and newline \\n). NEVER put Japanese characters, full-width spaces, smart quotes, or markdown code fences inside "code".
2. Every line in "code" MUST begin with an integer line number between 1 and 32767 (typically 10, 20, 30, ... in ascending order), followed by a single space and one or more IchigoJam BASIC statements separated by ":".
3. Keep every line concise (under 180 characters per line; IchigoJam max line buffer is 200 bytes) and keep the entire program well under 4096 bytes.
4. All variables are 16-bit signed integers (-32768 to 32767): A through Z, and array [0] through [101]. Floating-point numbers (like 0.5) and string variables (like A$) DO NOT EXIST in IchigoJam BASIC.
5. Do NOT use unsupported BASIC dialects: NO DIM, NO WHILE/WEND, NO DO/LOOP, NO END IF, NO ELSEIF, NO SUB/FUNCTION, NO DEF FN, NO MID$, NO SIN/COS, NO MOD (use % for modulo).
6. Supported IchigoJam BASIC 1.6.1 commands & functions:
   - Screen (32x24 text): CLS, LOCATE x,y (x:0..31, y:0..23), PRINT (or ?), SCROLL dir (0:up, 1:right, 2:down, 3:left), SCR(x,y), VIDEO n (1:normal, 2:invert, 3:16x12, 4:16x12+invert), CHR$(n), ASC("A"), COPY, LIST, NEW, RUN, END, STOP, CONT.
   - Control flow: GOTO n, GOSUB n, RETURN, FOR I=0 TO 9 [STEP 2] ... NEXT, IF cond THEN stmt (or single-line IF cond stmt).
   - Input & Timing: INKEY(), BTN([n]) (BTN() for onboard button, BTN(LEFT), BTN(RIGHT), BTN(UP), BTN(DOWN), BTN(SPACE)), INPUT var, WAIT n (in 1/60 sec ticks: WAIT 60 = 1 second), CLT, TICK().
   - Sound: BEEP [period[,len]], PLAY "MML", SOUND().
   - LED & GPIO / RP2040Zero: LED 1 / LED 0, OUT port,val, IN([port]), ANA([port]), PWM port,duty[,cycle], I2CR, I2CW.
   - WS2812 RGB LED (RP2040Zero built-in & external): WS.LED count[,repeat]. Colors use array memory in G, R, B order: [0]=G, [1]=R, [2]=B for the 1st LED; [3]=G, [4]=R, [5]=B for the 2nd LED, etc. (0..255, recommend moderate brightness 0..32 for onboard LED!). Example: [0]=0:[1]=20:[2]=0:WS.LED 1 turns LED 0 red.
   - Math: + - * / % & | ^ ~ << >>, RND(n) (returns 0 to n-1), ABS(n), SGN(n).
   - Comments: Use ' followed by pure ASCII English comment only when helpful.

RESPONSE FORMAT:
Return JSON matching the schema:
- title: Short Japanese title of the program (e.g., "WS2812 RGB信号機デモ").
- code: Complete, runnable IchigoJam BASIC code with ascending line numbers (pure ASCII only, newline separated).
- summary: Clear 1-3 sentence Japanese explanation of what the program does and how to operate it (e.g., key controls or RP2040Zero WS2812 pin/LED behavior).
- tips: 1 to 3 concise Japanese tips (wiring notes, customization ideas like changing WAIT 60, or F5 RUN guidance).`;

interface ChatMessageInput {
  role: "user" | "assistant";
  content: string;
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY が設定されていません。Settings > Secrets を確認してください。");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function sanitizeBasicCode(raw: string): string {
  const normalized = String(raw || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  const fenced = normalized.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  const body = fenced ? fenced[1] : normalized;
  return body
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .filter((line) => line.trim().length > 0)
    .join("\n");
}

function mapGeminiError(error: unknown): { status: number; message: string } {
  const errObj = error as { status?: number; code?: number; message?: string };
  const msg = errObj?.message || "Gemini API呼び出し中にエラーが発生しました。";
  const status = typeof errObj?.status === "number" ? errObj.status : 500;

  if (status === 400 || msg.includes("API_KEY_INVALID")) {
    return {
      status: 400,
      message: "APIキーまたはリクエスト形式が無効です。Settings > Secrets の API キー設定を確認してください。",
    };
  }
  if (status === 403 || msg.includes("PERMISSION_DENIED")) {
    return {
      status: 403,
      message: "Gemini APIへのアクセス権限がありません。Settings > Secrets の API キー設定を確認してください。",
    };
  }
  if (status === 429 || msg.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message: "リクエスト上限に達しました。少し時間をおいてから再度お試しください。",
    };
  }
  return { status: status >= 400 && status < 600 ? status : 500, message: msg };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, model: MODEL_NAME });
  });

  app.post("/api/ai/generate", async (req, res) => {
    try {
      const body = req.body as { messages?: ChatMessageInput[] };
      const incoming = Array.isArray(body?.messages) ? body.messages : [];

      const validMessages = incoming
        .filter(
          (m): m is ChatMessageInput =>
            Boolean(m) &&
            (m.role === "user" || m.role === "assistant") &&
            typeof m.content === "string" &&
            m.content.trim().length > 0
        )
        .slice(-20);

      if (validMessages.length === 0) {
        res.status(400).json({ error: "プロンプトを入力してください。" });
        return;
      }

      const ai = getAiClient();
      const contents = validMessages.map((msg) => ({
        role: msg.role === "assistant" ? "model" : "user",
        parts: [{ text: msg.content }],
      }));

      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents,
        config: {
          systemInstruction: ICHIGOJAM_SYSTEM_INSTRUCTION,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: {
                type: Type.STRING,
                description: "Short Japanese program title.",
              },
              code: {
                type: Type.STRING,
                description: "Pure ASCII IchigoJam BASIC 1.6.1 program with line numbers.",
              },
              summary: {
                type: Type.STRING,
                description: "Concise Japanese explanation of what the program does and controls.",
              },
              tips: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "1 to 3 short Japanese tips on running or customizing the program.",
              },
            },
            required: ["title", "code", "summary", "tips"],
          },
        },
      });

      const rawText = (response.text ?? "").trim();
      if (!rawText) {
        res.status(502).json({
          error: "Geminiから応答を受け取れませんでした。",
          finish_reason: response.candidates?.[0]?.finishReason,
        });
        return;
      }

      let parsed: { title?: string; code?: string; summary?: string; tips?: string[] };
      try {
        parsed = JSON.parse(rawText);
      } catch {
        const fallbackCode = sanitizeBasicCode(rawText);
        res.json({
          content: fallbackCode,
          title: "生成されたIchigoJam BASICコード",
          summary: "Geminiによってコードが生成されました。",
          tips: [],
        });
        return;
      }

      const cleanCode = sanitizeBasicCode(parsed.code || "");
      res.json({
        content: cleanCode,
        title: parsed.title || "IchigoJam BASIC プログラム",
        summary: parsed.summary || "",
        tips: Array.isArray(parsed.tips) ? parsed.tips.slice(0, 3) : [],
      });
    } catch (error) {
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.post("/api/ai/explain", async (req, res) => {
    try {
      const { code } = req.body as { code?: string };
      if (!code || typeof code !== "string" || !code.trim()) {
        res.status(400).json({ error: "解説するコードがありません。" });
        return;
      }
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: `次のIchigoJam BASIC 1.6.1コードを初心者にも分かりやすく日本語で解説し、もし文法エラーや改善点があれば指摘してください。\n\n${code.slice(0, 6000)}`,
        config: {
          systemInstruction:
            "あなたはIchigoJam BASIC 1.6.1とRP2040Zeroの講師です。コードの動作概要、行ごとのポイント、注意点や改良案を簡潔な日本語JSONで返してください。",
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              summary: { type: Type.STRING },
              tips: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ["title", "summary", "tips"],
          },
        },
      });
      const parsed = JSON.parse((response.text ?? "{}").trim());
      res.json({
        title: parsed.title || "コード解説",
        summary: parsed.summary || "",
        tips: Array.isArray(parsed.tips) ? parsed.tips : [],
      });
    } catch (error) {
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.get("/api/export/readme", async (_req, res) => {
    try {
      const content = await fs.readFile(path.resolve(__dirname, "README.md"), "utf-8");
      res.json({ content });
    } catch {
      res.status(404).json({ error: "README.md が見つかりませんでした。" });
    }
  });

  app.get("/api/export/github-zip", async (_req, res) => {
    try {
      const zip = new JSZip();
      const ignoredDirs = new Set([
        "node_modules",
        "dist",
        "build",
        "coverage",
        ".git",
        ".aistudio",
      ]);
      const ignoredFiles = new Set([".DS_Store", "bun.lock", "server.js"]);

      async function collectFiles(dirAbs: string, relPrefix: string) {
        const entries = await fs.readdir(dirAbs, { withFileTypes: true });
        for (const entry of entries) {
          const name = entry.name;
          if (entry.isDirectory()) {
            if (ignoredDirs.has(name)) continue;
            const nextAbs = path.join(dirAbs, name);
            const nextRel = relPrefix ? `${relPrefix}/${name}` : name;
            await collectFiles(nextAbs, nextRel);
          } else if (entry.isFile()) {
            if (ignoredFiles.has(name)) continue;
            if (name.endsWith(".log")) continue;
            if (name.startsWith(".env") && name !== ".env.example") continue;
            const fileAbs = path.join(dirAbs, name);
            const relPath = relPrefix ? `${relPrefix}/${name}` : name;
            const data = await fs.readFile(fileAbs);
            zip.file(relPath, data);
          }
        }
      }

      await collectFiles(__dirname, "");

      const buffer = await zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });

      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="ichigojam-ai-studio-github.zip"'
      );
      res.setHeader("Content-Length", String(buffer.length));
      res.send(buffer);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "ZIP生成に失敗しました。";
      res.status(500).json({ error: msg });
    }
  });

  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("/{*path}", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`IchigoJam AI Studio listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
