const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4.1";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_BASE_URL =
  process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.0-flash";

function hasLLM() {
  return Boolean(OPENAI_API_KEY || GEMINI_API_KEY);
}

function activeProvider() {
  if (OPENAI_API_KEY) return "openai";
  if (GEMINI_API_KEY) return "gemini";
  return "none";
}

async function callLLMText({ system, user, temperature = 0.2, maxOutputTokens = 900 }) {
  if (!hasLLM()) throw new Error("No LLM API key configured");
  if (activeProvider() === "gemini") {
    return callGeminiText({ system, user, temperature, maxOutputTokens });
  }
  const resp = await fetch(`${OPENAI_BASE_URL}/responses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      temperature,
      max_output_tokens: maxOutputTokens,
      input: [
        { role: "system", content: [{ type: "input_text", text: system }] },
        { role: "user", content: [{ type: "input_text", text: user }] },
      ],
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`LLM request failed: ${resp.status} ${errText}`);
  }
  const data = await resp.json();
  return extractText(data);
}

async function callGeminiText({ system, user, temperature = 0.2, maxOutputTokens = 900 }) {
  const url = `${GEMINI_BASE_URL}/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(
    GEMINI_API_KEY
  )}`;
  const body = {
    systemInstruction: {
      parts: [{ text: system }],
    },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: {
      temperature,
      maxOutputTokens,
    },
  };
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Gemini request failed: ${resp.status} ${errText}`);
  }
  const data = await resp.json();
  const text =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p?.text || "")
      .join("\n")
      .trim() || "";
  if (!text) throw new Error("Gemini returned empty text");
  return text;
}

async function callLLMJSON({ system, user, maxOutputTokens = 900 }) {
  const text = await callLLMText({
    system: `${system}\n\n只返回合法 JSON，不要 markdown 代码块，不要额外解释。`,
    user,
    temperature: 0.1,
    maxOutputTokens,
  });
  return safeParseJSON(text);
}

function extractText(data) {
  if (typeof data?.output_text === "string" && data.output_text.trim()) return data.output_text.trim();
  const outputs = data?.output || [];
  const chunks = [];
  for (const item of outputs) {
    const content = item?.content || [];
    for (const c of content) {
      if (c?.type === "output_text" && c?.text) chunks.push(c.text);
      if (c?.type === "text" && c?.text) chunks.push(c.text);
    }
  }
  return chunks.join("\n").trim();
}

function safeParseJSON(text) {
  const raw = String(text || "").trim();
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1));
    throw new Error("LLM did not return valid JSON");
  }
}

module.exports = {
  hasLLM,
  activeProvider,
  callLLMText,
  callLLMJSON,
};
