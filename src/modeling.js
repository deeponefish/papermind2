const crypto = require("crypto");

const sessions = new Map();

function createSession(topic, methodFocus) {
  const id = crypto.randomUUID();
  const questions = buildQuestions(topic, methodFocus);
  const session = {
    id,
    topic,
    methodFocus,
    questions,
    cursor: 0,
    answers: [],
    confidence: 0.2,
    level: "unknown",
  };
  sessions.set(id, session);
  return session;
}

function buildQuestions(topic, methodFocus) {
  return [
    {
      id: "mainstream_understanding",
      title: "你对该方向主流模型了解程度？",
      options: [
        "仅知道名词，不清楚细节",
        "知道典型模型，但无法比较优缺点",
        "能比较主流模型并解释适用场景",
        "可独立复现并做改进",
      ],
    },
    {
      id: "hotspot_understanding",
      title: "你是否理解该方向当前热点问题？",
      options: [
        "不太清楚热点在哪",
        "知道热点关键词，但逻辑不完整",
        "能解释热点成因与技术路线",
        "能提出自己的热点判断",
      ],
    },
    {
      id: "tech_preference",
      title: `你更关注哪些技术手段（围绕：${methodFocus}）？`,
      options: [
        "特征增强（边缘/纹理/频域）",
        "双时相交互建模（注意力/差分）",
        "多尺度与上下文融合",
        "损失函数与后处理优化",
      ],
    },
    {
      id: "engineering_depth",
      title: "你当前最困难的是哪一层？",
      options: [
        "论文阅读与方法拆解",
        "模型复现与训练稳定性",
        "实验设计与对比公平性",
        "创新点凝练与论文表达",
      ],
    },
  ];
}

function answerSessionQuestion(sessionId, answer) {
  const session = sessions.get(sessionId);
  if (!session) return null;
  const current = session.questions[session.cursor];
  if (!current) return { done: true, nextQuestion: null };

  session.answers.push({ qid: current.id, question: current.title, answer });
  session.cursor += 1;
  session.confidence = Math.min(1, 0.2 + session.answers.length * 0.2);
  session.level = estimateLevel(session.answers);

  if (session.cursor >= session.questions.length || session.confidence >= 0.85) {
    return { done: true, nextQuestion: null };
  }
  return { done: false, nextQuestion: session.questions[session.cursor] };
}

function estimateLevel(answers) {
  const text = answers.map((a) => a.answer).join(" ");
  if (text.includes("仅知道") || text.includes("不太清楚")) return "beginner";
  if (text.includes("无法比较") || text.includes("逻辑不完整")) return "partial";
  if (text.includes("能比较") || text.includes("能解释")) return "intermediate";
  if (text.includes("复现") || text.includes("改进")) return "advanced";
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
    base.known = ["了解任务目标"];
    base.missing = ["主流模型机制", "热点脉络", "实验设计方法"];
  } else if (session.level === "partial") {
    base.known = ["知道部分热点关键词", "了解部分方法名"];
    base.missing = ["方法比较框架", "技术路线选择标准", "创新点定位"];
  } else if (session.level === "intermediate") {
    base.known = ["能够阅读并比较主流方法", "理解热点方向"];
    base.missing = ["系统化创新路径", "高质量实验验证策略"];
  } else {
    base.known = ["具备复现与改进能力", "对主流路线理解较完整"];
    base.missing = ["跨路线统一分析框架"];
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
