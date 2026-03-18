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

const app = express();
const PORT = process.env.PORT || 3030;
const memoryStore = new Map();

app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname)));

app.get("/api/health", (req, res) => {
  res.json({ ok: true, now: new Date().toISOString() });
});

app.post("/api/model/start", (req, res) => {
  const { topic, methodFocus } = req.body || {};
  if (!topic || !methodFocus) {
    return res.status(400).json({ error: "topic and methodFocus are required" });
  }
  const session = createSession(topic, methodFocus);
  return res.json({
    sessionId: session.id,
    topic: session.topic,
    methodFocus: session.methodFocus,
    question: session.questions[session.cursor] || null,
    done: false,
  });
});

app.post("/api/model/answer", (req, res) => {
  const { sessionId, answer } = req.body || {};
  if (!sessionId || !answer) {
    return res.status(400).json({ error: "sessionId and answer are required" });
  }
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
    const result = await searchAndOrganizePapers({
      topic: session.topic,
      methodFocus: session.methodFocus,
      model: buildModelSummary(session),
      reorgMode,
    });
    memoryStore.set(sessionId, {
      model: buildModelSummary(session),
      papers: result.analyzedPapers || [],
      graph: result.graph,
      history: [],
    });
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: "research build failed", detail: String(err.message || err) });
  }
});

app.post("/api/research/insight", (req, res) => {
  const { graph } = req.body || {};
  if (!graph) return res.status(400).json({ error: "graph is required" });
  return res.json({ insight: generateInsights(graph) });
});

app.post("/api/chat", (req, res) => {
  const { sessionId, message } = req.body || {};
  if (!sessionId || !message) return res.status(400).json({ error: "sessionId and message are required" });
  const memo = memoryStore.get(sessionId);
  if (!memo) return res.status(404).json({ error: "session memory not found, please finish build-map first" });
  memo.history.push({ role: "user", text: message, at: Date.now() });
  const answer = answerWithMemory({ message, memory: memo });
  memo.history.push({ role: "assistant", text: answer, at: Date.now() });
  return res.json({ answer, historySize: memo.history.length });
});

app.post("/api/translate-title", async (req, res) => {
  const { title } = req.body || {};
  if (!title) return res.status(400).json({ error: "title is required" });
  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(title)}&langpair=en|zh-CN`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`translate ${resp.status}`);
    const data = await resp.json();
    const translated =
      data?.responseData?.translatedText && data.responseData.translatedText !== title
        ? data.responseData.translatedText
        : fallbackTranslate(title);
    return res.json({ translated, source: "mymemory" });
  } catch (err) {
    return res.json({ translated: fallbackTranslate(title), source: "fallback", fallback: true });
  }
});

app.post("/api/translate-text", async (req, res) => {
  const { text } = req.body || {};
  if (!text) return res.status(400).json({ error: "text is required" });
  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|zh-CN`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`translate ${resp.status}`);
    const data = await resp.json();
    const translated =
      data?.responseData?.translatedText && data.responseData.translatedText !== text
        ? data.responseData.translatedText
        : fallbackTranslate(text);
    return res.json({ translated, source: "mymemory" });
  } catch (err) {
    return res.json({ translated: fallbackTranslate(text), source: "fallback", fallback: true });
  }
});

function fallbackTranslate(title) {
  const rules = [
    [/remote sensing/gi, "遥感"],
    [/change detection/gi, "变化检测"],
    [/edge enhancement/gi, "边缘增强"],
    [/bi-?temporal/gi, "双时相"],
    [/feature fusion/gi, "特征融合"],
    [/farmland/gi, "耕地"],
    [/non-?agricultural/gi, "非农化"],
    [/domain adaptation/gi, "域适配"],
    [/transformer/gi, "Transformer"],
  ];
  let out = title;
  rules.forEach(([re, zh]) => {
    out = out.replace(re, zh);
  });
  return out === title ? `（自动翻译）${title}` : out;
}

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Server running at http://localhost:${PORT}`);
});
