const crypto = require("crypto");
const { hasLLM, callLLMJSON } = require("./llm");

const sessions = new Map();

async function createSession(topic, methodFocus) {
  const id = crypto.randomUUID();
  const questions = await buildQuestions(topic, methodFocus);
  const session = {
    id,
    topic,
    methodFocus,
    questions,
    cursor: 0,
    answers: [],
    confidence: 0.1,
    level: "unknown",
  };
  sessions.set(id, session);
  return session;
}

async function buildQuestions(topic, methodFocus) {
  const fallback = buildFallbackQuestions(topic, methodFocus);
  if (!hasLLM()) return fallback;
  try {
    const out = await callLLMJSON({
      system:
        "你是科研认知建模助手。根据用户课题生成不少于10个按钮式问题。返回 JSON: {questions:[{id,title,options[]}]}。每题 options 必须 3-4 个，全部中文，且简洁。",
      user: `课题方向: ${topic}\n关键关注方向: ${methodFocus}\n要求：问题覆盖基础认知、主流方法、热点方向、实验能力、创新目标。`,
      maxOutputTokens: 1400,
    });
    const qs = normalizeQuestions(out?.questions);
    return qs.length >= 10 ? qs : fallback;
  } catch {
    return fallback;
  }
}

function normalizeQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  const out = [];
  questions.forEach((q, i) => {
    const title = String(q?.title || "").trim();
    const options = Array.isArray(q?.options)
      ? q.options.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 4)
      : [];
    if (!title || options.length < 2) return;
    out.push({
      id: String(q?.id || `q_${i + 1}`),
      title,
      options,
    });
  });
  return out;
}

function buildFallbackQuestions(topic, methodFocus) {
  return [
    { id: "q1", title: `你对“${topic}”领域整体了解程度如何？`, options: ["刚入门", "了解部分主流工作", "可独立复现", "可独立创新"] },
    { id: "q2", title: `你对“${methodFocus}”关键概念掌握程度？`, options: ["仅听过", "了解基本定义", "了解核心机制", "可用于实验设计"] },
    { id: "q3", title: "你是否熟悉该方向近两年的代表论文？", options: ["不熟悉", "知道少量", "较熟悉", "系统跟踪"] },
    { id: "q4", title: "你更关注哪类研究价值？", options: ["精度提升", "效率优化", "泛化能力", "可解释性"] },
    { id: "q5", title: "你当前实验能力更接近？", options: ["初步跑通", "可复现实验", "可改进模型", "可完整科研推进"] },
    { id: "q6", title: "你对评价指标体系是否熟悉？", options: ["不了解", "了解常见指标", "会做消融分析", "可设计新评测"] },
    { id: "q7", title: "你在数据处理环节的经验如何？", options: ["较少", "基础清洗", "熟悉构建流程", "可进行数据策略创新"] },
    { id: "q8", title: "你对主流技术路线的局限性了解如何？", options: ["不了解", "略有了解", "较清楚", "可提出改进路径"] },
    { id: "q9", title: "你当前最需要系统补齐的是？", options: ["领域知识图谱", "方法细节拆解", "实验设计能力", "创新选题能力"] },
    { id: "q10", title: "你当前研究目标更偏向于？", options: ["快速入门", "做出可复现结果", "形成论文创新点", "构建长期研究方向"] },
  ];
}

function answerSessionQuestion(sessionId, answer) {
  const session = sessions.get(sessionId);
  if (!session) return null;
  const current = session.questions[session.cursor];
  if (!current) return { done: true, nextQuestion: null };

  session.answers.push({ qid: current.id, question: current.title, answer });
  session.cursor += 1;
  session.confidence = Math.min(1, 0.1 + session.answers.length * 0.08);
  session.level = estimateLevel(session.answers);

  if (session.cursor >= session.questions.length) {
    return { done: true, nextQuestion: null };
  }
  return { done: false, nextQuestion: session.questions[session.cursor] };
}

function estimateLevel(answers) {
  const text = answers.map((a) => a.answer).join(" ");
  if (text.includes("刚入门") || text.includes("不了解")) return "beginner";
  if (text.includes("了解部分") || text.includes("知道少量")) return "partial";
  if (text.includes("可独立复现") || text.includes("可改进模型")) return "intermediate";
  if (text.includes("可独立创新") || text.includes("长期研究方向")) return "advanced";
  return "partial";
}

function buildModelSummary(session) {
  const base = {
    level: session.level,
    confidence: Number(session.confidence.toFixed(2)),
    topic: session.topic,
    methodFocus: session.methodFocus,
    known: [],
    missing: [],
  };
  if (session.level === "beginner") {
    base.known = ["基础概念层面认知"];
    base.missing = ["主流方法谱系", "关键论文脉络", "实验复现路径"];
  } else if (session.level === "partial") {
    base.known = ["知道部分热点方向", "了解少量模型"];
    base.missing = ["方法细节理解", "实验设计能力", "创新点提炼能力"];
  } else if (session.level === "intermediate") {
    base.known = ["能够复现主流方法", "具备一定实验分析能力"];
    base.missing = ["系统化创新路径", "跨方向方法融合策略"];
  } else {
    base.known = ["具备系统研究能力", "能独立构建实验框架"];
    base.missing = ["高风险高收益创新方向验证"];
  }
  return base;
}

function getSession(sessionId) {
  return sessions.get(sessionId);
}

module.exports = {
  createSession,
  answerSessionQuestion,
  getSession,
  buildModelSummary,
};
