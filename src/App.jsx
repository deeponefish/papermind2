import { useEffect, useMemo, useState } from "react";
import { Code, GitBranch, Layers, Sparkles, X, Zap } from "lucide-react";

const api = async (url, body) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "请求失败");
  return data;
};

const STAGE_LABEL = {
  idle: "等待开始",
  prepare: "准备关键词",
  retrieve: "检索论文源",
  normalize: "清洗与去重",
  enrich: "抽取方法与贡献",
  graph: "构建知识图谱",
  cluster: "细分关键词结构",
  daily: "整理每日热点",
  done: "检索完成",
  error: "检索失败",
};

function App() {
  const doneBanner = "检索完成，共纳入30篇论文。想要和我继续探讨什么？";
  const [activeTab, setActiveTab] = useState("entry");
  const [phase, setPhase] = useState("collect");
  const [topicInput, setTopicInput] = useState("");
  const [focusInput, setFocusInput] = useState("");
  const [sessionId, setSessionId] = useState(null);
  const [question, setQuestion] = useState(null);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [questionTotal, setQuestionTotal] = useState(10);
  const [qaHistory, setQaHistory] = useState([]);
  const [messages, setMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [graph, setGraph] = useState(null);
  const [insight, setInsight] = useState(null);
  const [dailyPapers, setDailyPapers] = useState([]);
  const [selectedPaper, setSelectedPaper] = useState(null);
  const [openNodeId, setOpenNodeId] = useState(null);
  const [isStarting, setIsStarting] = useState(false);
  const [showJourneyIntro, setShowJourneyIntro] = useState(true);

  const [progress, setProgress] = useState({ percent: 0, stage: "idle", detail: "", done: false, error: null });
  const [visualPercent, setVisualPercent] = useState(0);
  const [stageHistory, setStageHistory] = useState([]);

  const hints = useMemo(
    () => ["连接学术源", "抓取最新论文", "抽取问题方法", "构建图谱结构", "生成洞察建议", "同步页面数据"],
    []
  );
  const [hintIdx, setHintIdx] = useState(0);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const appendMsg = (role, text) => setMessages((prev) => [...prev, { role, text }]);

  const typeAssistantMessage = async (text) => {
    const id = `typing_${Date.now()}`;
    setMessages((prev) => [...prev, { id, role: "system", text: "" }]);
    const s = String(text || "");
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, text: `${m.text}${ch}` } : m)));
      await sleep(10);
    }
  };

  const startQuestionnaire = async () => {
    const topic = topicInput.trim();
    const methodFocus = focusInput.trim();
    if (!topic || !methodFocus || isStarting) return;
    setIsStarting(true);
    try {
      const out = await api("/api/model/start", { topic, methodFocus });
      setSessionId(out.sessionId);
      setQuestion(out.question);
      setQuestionIndex(1);
      setQuestionTotal(Math.max(10, out.totalQuestions || 10));
      setQaHistory([]);
      setPhase("questions");
    } finally {
      setIsStarting(false);
    }
  };

  const answerQuestion = async (opt) => {
    if (!sessionId || !question) return;
    setQaHistory((prev) => [...prev, { title: question.title, answer: opt }]);
    const out = await api("/api/model/answer", { sessionId, answer: opt });
    if (!out.done) {
      setQuestion(out.nextQuestion);
      setQuestionIndex((v) => v + 1);
      return;
    }

    setPhase("researching");
    setProgress({ percent: 1, stage: "prepare", detail: "任务已提交", done: false, error: null });
    setVisualPercent(1);
    setStageHistory([{ stage: "prepare", at: Date.now() }]);

    const map = await api("/api/research/build-map", { sessionId, reorgMode: "method" });
    setGraph(map.graph);
    setDailyPapers((map.dailyHot || []).slice(0, 30));
    setMessages([{ role: "system", text: doneBanner }]);
    const ins = await api("/api/research/insight", { graph: map.graph });
    setInsight(ins.insight);
    const firstLeaf = findFirstLeaf(map.graph);
    setOpenNodeId(firstLeaf?.id || null);
    setPhase("chat");
    setActiveTab("outline");
  };

  useEffect(() => {
    if (phase !== "researching" || !sessionId) return undefined;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/research/progress?sessionId=${encodeURIComponent(sessionId)}`);
        const data = await res.json();
        if (cancelled) return;
        setProgress((prev) => ({
          ...data,
          percent: Math.max(Number(prev.percent || 0), Number(data.percent || 0)),
        }));
        if (data?.stage && data.stage !== "idle") {
          setStageHistory((prev) => (prev.some((x) => x.stage === data.stage) ? prev : [...prev, { stage: data.stage, at: Date.now() }]));
        }
      } catch {}
    };
    poll();
    const timer = setInterval(poll, 900);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [phase, sessionId]);

  useEffect(() => {
    if (phase !== "researching") return undefined;
    const timer = setInterval(() => setHintIdx((v) => (v + 1) % hints.length), 1300);
    return () => clearInterval(timer);
  }, [phase, hints.length]);

  useEffect(() => {
    if (phase !== "researching") return undefined;
    const target = Math.max(1, Math.min(100, Number(progress.percent || 0)));
    const timer = setInterval(() => {
      setVisualPercent((prev) => {
        if (prev >= target) return prev;
        const gap = target - prev;
        const step = gap > 20 ? 3 : gap > 8 ? 2 : 1;
        return Math.min(target, prev + step);
      });
    }, 90);
    return () => clearInterval(timer);
  }, [phase, progress.percent]);

  const sendChat = async () => {
    const text = chatInput.trim();
    if (!text || !sessionId) return;
    appendMsg("user", text);
    setChatInput("");
    const thinkingId = `thinking_${Date.now()}`;
    setMessages((prev) => [...prev, { id: thinkingId, role: "system", text: "思考中..." }]);
    const out = await api("/api/chat", { sessionId, message: text });
    setMessages((prev) => prev.filter((m) => m.id !== thinkingId));
    await typeAssistantMessage(out.answer);
  };

  return (
    <div className="pm-shell">
      <main className="pm-main">
        {activeTab === "entry" && (
          <section className="entry-page">
            <div className="entry-body">
              {phase === "collect" && (
                <div className="entry-hero fade-in">
                  {showJourneyIntro ? (
                    <div className="journey-intro">
                      <div className="hero-logo">
                        <Zap size={30} />
                      </div>
                      <h2>让我们开始科研之旅</h2>
                      <p>逐步完成认知建模、检索分析与结构化梳理。</p>
                      <button className="journey-enter-btn" onClick={() => setShowJourneyIntro(false)}>
                        开始交互
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="hero-logo">
                        <Zap size={30} />
                      </div>
                      <h2>PaperMind 科研对齐</h2>
                      <p>让我们开始构建你的个人科研认知模型</p>
                      <div className="research-form">
                        <input value={topicInput} onChange={(e) => setTopicInput(e.target.value)} placeholder="请输入课题方向" />
                        <input value={focusInput} onChange={(e) => setFocusInput(e.target.value)} placeholder="请输入关键关注方向" />
                        <button onClick={startQuestionnaire} disabled={isStarting}>
                          {isStarting ? "正在进入..." : "开始认知建模"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {phase === "questions" && (
                <div className="qa-flow center-stack qa-lift">
                  <div className="qa-prev-slot">
                    {qaHistory.slice(-1).map((h, i) => (
                      <article key={`${h.title}-${i}`} className="qa-card past float-up">
                        <p>{h.title}</p>
                        <div className="qa-picked">{h.answer}</div>
                      </article>
                    ))}
                  </div>
                  <article className="qa-card active center-focus fade-in">
                    <p>
                      问题 {questionIndex}/{questionTotal}
                    </p>
                    <p>{question?.title}</p>
                    <div className="qa-options">
                      {(question?.options || []).map((opt) => (
                        <button key={opt} onClick={() => answerQuestion(opt)}>
                          {opt}
                        </button>
                      ))}
                    </div>
                  </article>
                </div>
              )}

              {phase === "researching" && (
                <div className="modeling-hint">
                  <div className="loading-row">
                    <span className="spinner" />
                    <span>{progress.detail || STAGE_LABEL[progress.stage] || "正在检索中..."}</span>
                  </div>
                  <div className="loading-bar">
                    <i style={{ width: `${visualPercent}%` }} />
                  </div>
                  <div className="progress-meta">
                    <strong>{visualPercent}%</strong>
                    <span className="ticker-word">{hints[hintIdx]}</span>
                  </div>
                  <div className="progress-history-vertical">
                    {stageHistory.slice(-5).map((s, i) => (
                      <div key={s.stage} className="history-line" style={{ animationDelay: `${i * 0.12}s` }}>
                        <span className="history-dot" />
                        <span>已完成：{STAGE_LABEL[s.stage] || s.stage}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {phase === "chat" && (
                <div className="chat-window">
                  <div className="result-banner">{doneBanner}</div>
                  <div className="chat-log">
                    {messages
                      .filter((m) => m.text !== doneBanner)
                      .map((m, i) => (
                        <div key={i} className={`msg ${m.role}`}>
                          {m.text}
                        </div>
                      ))}
                  </div>
                  <div className="chat-input-bar">
                    <input value={chatInput} onChange={(e) => setChatInput(e.target.value)} placeholder="继续提问..." />
                    <button onClick={sendChat}>发送</button>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {activeTab === "outline" && (
          <section className="outline-page">
            <header className="section-header">
              <h2>
                <GitBranch size={18} /> 科研知识图谱
              </h2>
            </header>
            {phase !== "chat" ? (
              <div className="pending-view">等待检索...</div>
            ) : (
              <div className="outline-tree">
                {(graph?.children || []).map((child) => {
                  const leaf = findFirstLeaf(child);
                  const papers = leaf?.papers || [];
                  const groups = (leaf?.keywordGroups && leaf.keywordGroups.length ? leaf.keywordGroups : [{ keyword: "其他相关研究", papers }]).map(
                    (g) => ({ keyword: g.keyword || "其他相关研究", papers: g.papers || [] })
                  );
                  return (
                    <details key={child.id} className="child-block" open={openNodeId === leaf?.id}>
                      <summary onClick={(e) => (e.preventDefault(), setOpenNodeId((v) => (v === leaf?.id ? null : leaf?.id)))}>
                        <span className="dot" />
                        <span>{child.label}</span>
                      </summary>
                      {openNodeId === leaf?.id && (
                        <div className="child-content">
                          {groups.map((g) => (
                            <details key={g.keyword} className="keyword-group" open>
                              <summary>{g.keyword}</summary>
                              <div className="keyword-papers">
                                {g.papers.map((p, i) => (
                                  <button key={`${p.title}-${i}`} className="paper-mini" onClick={() => setSelectedPaper(p)}>
                                    <strong>{safeTitle(p.title)}</strong>
                                    {p.zhTitle ? <span>{p.zhTitle}</span> : null}
                                    <span>{formatPublished(p)}</span>
                                  </button>
                                ))}
                              </div>
                            </details>
                          ))}
                        </div>
                      )}
                    </details>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {activeTab === "insight" && (
          <section className="insight-page">
            <header className="section-header horizontal">
              <h2>
                <Sparkles size={18} /> AI 洞察
              </h2>
            </header>
            {phase !== "chat" ? (
              <div className="pending-view">等待检索...</div>
            ) : (
              <div className="insight-cards">
                <article className="insight-card">
                  <h3>当前热点</h3>
                  <p>{(insight?.hotspots || []).join("；") || "暂无"}</p>
                </article>
                <article className="insight-card primary">
                  <h3>创新建议</h3>
                  <ul className="idea-list">
                    {(insight?.innovationDirections || []).slice(0, 4).map((x, i) => (
                      <li key={`${x}-${i}`}>{x}</li>
                    ))}
                  </ul>
                </article>
              </div>
            )}
          </section>
        )}

        {activeTab === "daily" && (
          <section className="daily-page">
            <header className="section-header">
              <h2>
                <Layers size={18} /> 每日热点
              </h2>
            </header>
            {phase !== "chat" ? (
              <div className="pending-view">等待检索...</div>
            ) : (
              <div className="paper-list">
                {dailyPapers.map((paper, i) => (
                  <button key={`${paper.title}-${i}`} className="paper-row" onClick={() => setSelectedPaper(paper)}>
                    <div className="paper-top">
                      <span>NEW RESEARCH</span>
                      <time>{formatPublished(paper)}</time>
                    </div>
                    <h3>{safeTitle(paper.title)}</h3>
                    {paper.zhTitle ? <p>{paper.zhTitle}</p> : null}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {selectedPaper ? <PaperOverlay paper={selectedPaper} onClose={() => setSelectedPaper(null)} /> : null}

      <nav className="bottom-nav">
        <NavButton active={activeTab === "entry"} onClick={() => setActiveTab("entry")} icon={<Zap size={20} />} label="认知入口" />
        <NavButton active={activeTab === "outline"} onClick={() => setActiveTab("outline")} icon={<GitBranch size={20} />} label="知识图谱" />
        <div className="nav-space" />
        <NavButton active={activeTab === "insight"} onClick={() => setActiveTab("insight")} icon={<Sparkles size={20} />} label="AI洞察" />
        <NavButton active={activeTab === "daily"} onClick={() => setActiveTab("daily")} icon={<Layers size={20} />} label="每日热点" />
      </nav>
    </div>
  );
}

function PaperOverlay({ paper, onClose }) {
  const zhTitle = paper.zhTitle || "";
  const problem = paper.zhProblem || paper.problem || "";
  const logic = paper.zhLogic || paper.logic || "";
  const innovation = paper.zhInnovation || paper.innovation || "";
  const pseudo = buildPseudoCode({ title: paper.title, problem, logic, innovation });
  const hasCore = Boolean(problem || logic || innovation);

  return (
    <div className="overlay">
      <div className="overlay-head">
        <strong>{zhTitle ? `${safeTitle(paper.title)} / ${zhTitle}` : safeTitle(paper.title)}</strong>
        <button onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div className="overlay-body">
        {problem ? (
          <section>
            <h4>研究问题</h4>
            <p>{problem}</p>
          </section>
        ) : null}
        {logic ? (
          <section>
            <h4>方法框架</h4>
            <p>{logic}</p>
          </section>
        ) : null}
        {innovation ? (
          <section>
            <h4>核心贡献</h4>
            <p>{innovation}</p>
          </section>
        ) : null}
        {hasCore ? (
          <section>
            <h4>
              <Code size={14} /> 伪代码
            </h4>
            <pre>{pseudo}</pre>
          </section>
        ) : (
          <section>
            <p>内容加载中...</p>
          </section>
        )}
      </div>
    </div>
  );
}

function findFirstLeaf(node) {
  if (!node) return null;
  if (node.type === "leaf") return node;
  if (!node.children?.length) return null;
  for (const ch of node.children) {
    const leaf = findFirstLeaf(ch);
    if (leaf) return leaf;
  }
  return null;
}

function buildPseudoCode({ title, problem, logic, innovation }) {
  return [
    `# ${safeTitle(title || "paper_pipeline")}`,
    "def research_pipeline(input_data):",
    `  # 研究问题: ${String(problem || "").slice(0, 60)}`,
    "  features = extract_features(input_data)",
    `  # 方法框架: ${String(logic || "").slice(0, 60)}`,
    "  outputs = model_forward(features)",
    "  metrics = evaluate(outputs)",
    `  # 核心贡献: ${String(innovation || "").slice(0, 60)}`,
    "  return outputs, metrics",
  ].join("\n");
}

function NavButton({ active, icon, label, onClick }) {
  return (
    <button className={`nav-btn ${active ? "active" : ""}`} onClick={onClick}>
      <span className="icon">{icon}</span>
      <span className="label">{label}</span>
    </button>
  );
}

function safeTitle(t) {
  return String(t || "")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatPublished(paper) {
  const raw = paper?.publishedAt || (paper?.year ? `${paper.year}-01-01` : "");
  const t = Date.parse(raw);
  if (Number.isNaN(t)) return "未知时间";
  const d = new Date(t);
  const now = new Date();
  if (d.getTime() > now.getTime() + 24 * 60 * 60 * 1000) return "时间待核验";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default App;
