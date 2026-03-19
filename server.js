require("dotenv").config();
const express = require("express");
const cors = require("cors");
const path = require("path");
const {
  createSession,
  answerSessionQuestion,
  getSession,
  buildModelSummary,
} = require("./src/modeling");
const { searchAndOrganizePapers, generateInsights, answerWithMemory } = require("./src/research");
const { hasLLM, activeProvider, callLLMText } = require("./src/llm");

const app = express();
const PORT = process.env.PORT || 3030;
const distPath = path.join(__dirname, "dist");
const memoryStore = new Map();
const progressStore = new Map();

app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.static(distPath));
app.use("/api", (req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    console.log(
      `[API] ${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms`
    );
  });
  next();
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true, now: new Date().toISOString(), llm: hasLLM() });
});

app.get("/api/llm/status", (req, res) => {
  const provider = activeProvider();
  res.json({
    enabled: hasLLM(),
    provider,
    model:
      provider === "gemini"
        ? process.env.GEMINI_MODEL || "gemini-2.0-flash"
        : process.env.OPENAI_MODEL || "gpt-4.1",
    baseUrl:
      provider === "gemini"
        ? process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta"
        : process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
  });
});

app.post("/api/model/start", async (req, res) => {
  const { topic, methodFocus } = req.body || {};
  if (!topic || !methodFocus) return res.status(400).json({ error: "topic and methodFocus are required" });
  const session = await createSession(topic, methodFocus);
  return res.json({
    sessionId: session.id,
    topic: session.topic,
    methodFocus: session.methodFocus,
    question: session.questions[session.cursor] || null,
    totalQuestions: session.questions.length,
    done: false,
  });
});

app.post("/api/model/answer", (req, res) => {
  const { sessionId, answer } = req.body || {};
  if (!sessionId || !answer) return res.status(400).json({ error: "sessionId and answer are required" });
  const out = answerSessionQuestion(sessionId, answer);
  if (!out) return res.status(404).json({ error: "session not found" });
  const session = getSession(sessionId);
  return res.json({
    done: out.done,
    nextQuestion: out.nextQuestion,
    modelSummary: out.done ? buildModelSummary(session) : null,
    confidence: session.confidence,
  });
});

app.post("/api/research/build-map", async (req, res) => {
  const { sessionId, reorgMode = "method" } = req.body || {};
  const session = getSession(sessionId);
  if (!session) return res.status(404).json({ error: "session not found" });
  if (session.cursor < session.questions.length) {
    return res.status(400).json({ error: "modeling not finished" });
  }
  try {
    progressStore.set(sessionId, {
      percent: 1,
      stage: "prepare",
      detail: "任务已提交",
      updatedAt: Date.now(),
      done: false,
      error: null,
    });
    const result = await searchAndOrganizePapers({
      topic: session.topic,
      methodFocus: session.methodFocus,
      model: buildModelSummary(session),
      reorgMode,
      onProgress: ({ percent, stage, detail }) => {
        progressStore.set(sessionId, {
          percent,
          stage,
          detail,
          updatedAt: Date.now(),
          done: percent >= 100,
          error: null,
        });
      },
    });
    memoryStore.set(sessionId, {
      model: buildModelSummary(session),
      papers: result.analyzedPapers || [],
      graph: result.graph,
      history: [],
    });
    progressStore.set(sessionId, {
      percent: 100,
      stage: "done",
      detail: "检索完成",
      updatedAt: Date.now(),
      done: true,
      error: null,
    });
    return res.json(result);
  } catch (err) {
    progressStore.set(sessionId, {
      percent: 100,
      stage: "error",
      detail: "检索失败",
      updatedAt: Date.now(),
      done: true,
      error: String(err.message || err),
    });
    return res.status(500).json({ error: "research build failed", detail: String(err.message || err) });
  }
});

app.get("/api/research/progress", (req, res) => {
  const sessionId = String(req.query.sessionId || "");
  if (!sessionId) return res.status(400).json({ error: "sessionId is required" });
  const p = progressStore.get(sessionId);
  if (!p) return res.json({ percent: 0, stage: "idle", detail: "等待开始", done: false, error: null });
  return res.json(p);
});

app.post("/api/research/insight", async (req, res) => {
  const { graph } = req.body || {};
  if (!graph) return res.status(400).json({ error: "graph is required" });
  try {
    const insight = await generateInsights(graph);
    return res.json({ insight });
  } catch (err) {
    return res.status(500).json({ error: "insight generation failed", detail: String(err.message || err) });
  }
});

app.post("/api/chat", async (req, res) => {
  const { sessionId, message } = req.body || {};
  if (!sessionId || !message) return res.status(400).json({ error: "sessionId and message are required" });
  const memo = memoryStore.get(sessionId);
  if (!memo) return res.status(404).json({ error: "session memory not found, please finish build-map first" });
  memo.history.push({ role: "user", text: message, at: Date.now() });
  const answer = await answerWithMemory({ message, memory: memo });
  memo.history.push({ role: "assistant", text: answer, at: Date.now() });
  return res.json({ answer, historySize: memo.history.length });
});

app.post("/api/translate-title", async (req, res) => {
  const { title } = req.body || {};
  if (!title) return res.status(400).json({ error: "title is required" });
  return res.json(await translateToChinese(title));
});

app.post("/api/translate-text", async (req, res) => {
  const { text } = req.body || {};
  if (!text) return res.status(400).json({ error: "text is required" });
  return res.json(await translateToChinese(text));
});

async function translateToChinese(text) {
  const s = String(text || "").trim();
  if (!s) return { translated: "", source: "empty", reason: "empty_input" };
  if (/[\u4e00-\u9fa5]/.test(s)) return { translated: s, source: "native", reason: "already_chinese" };

  if (hasLLM()) {
    try {
      const out = await callLLMText({
        system: "You are a translation assistant. Translate to Simplified Chinese. Return only translated text.",
        user: s,
        maxOutputTokens: 200,
      });
      if (/[\u4e00-\u9fa5]/.test(out)) return { translated: out, source: "llm", reason: "ok" };
    } catch {}
  }

  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(s)}&langpair=en|zh-CN`;
    const resp = await fetch(url);
    if (resp.ok) {
      const data = await resp.json();
      const t = String(data?.responseData?.translatedText || "").trim();
      if (/[\u4e00-\u9fa5]/.test(t)) return { translated: t, source: "mymemory", reason: "ok" };
    }
  } catch {}

  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(s)}`;
    const resp = await fetch(url);
    if (resp.ok) {
      const data = await resp.json();
      const t = Array.isArray(data?.[0]) ? data[0].map((x) => x?.[0] || "").join("") : "";
      if (/[\u4e00-\u9fa5]/.test(t)) return { translated: t, source: "google_gtx", reason: "ok" };
    }
  } catch {}

  return { translated: "", source: "unavailable", reason: hasLLM() ? "provider_failed" : "llm_disabled_and_provider_failed" };
}

app.get("*", (req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "not found" });
  return res.sendFile(path.join(distPath, "index.html"));
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
