async function searchAndOrganizePapers({ topic, methodFocus, model, reorgMode }) {
  const queries = buildQueries(topic, methodFocus);
  const [arxiv, crossref, semantic] = await Promise.allSettled([
    searchArxiv(queries[0]),
    searchCrossref(queries[1]),
    searchSemanticScholar(queries[2]),
  ]);

  const merged = [
    ...(arxiv.status === "fulfilled" ? arxiv.value : []),
    ...(crossref.status === "fulfilled" ? crossref.value : []),
    ...(semantic.status === "fulfilled" ? semantic.value : []),
  ];

  const analyzed = normalizeAndAnalyze(merged).sort((a, b) => paperTime(b) - paperTime(a));
  const withDate = analyzed.filter((p) => !!p.publishedAt);
  const withoutDate = analyzed.filter((p) => !p.publishedAt);
  const papers = [...withDate, ...withoutDate].slice(0, 30);

  return {
    model,
    queryPlan: queries,
    paperCount: papers.length,
    graph: buildGraph("当前课题", papers, reorgMode),
    dailyHot: papers.slice(0, 12),
    analyzedPapers: papers,
  };
}

function buildQueries(topic, methodFocus) {
  const q = `${topic} ${methodFocus}`.replace(/\s+/g, " ").trim();
  return [
    `${q} remote sensing change detection edge enhancement bi-temporal feature fusion`,
    `${q} farmland non-agricultural conversion change detection`,
    `${q} temporal interaction boundary aware segmentation`,
  ];
}

async function searchArxiv(query) {
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&sortBy=submittedDate&sortOrder=descending&max_results=30`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`arXiv ${resp.status}`);
  const xml = await resp.text();
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => m[1]);
  return entries.map((e) => {
    const published = pickTag(e, "published");
    return {
      source: "arXiv",
      title: cleanText(pickTag(e, "title")),
      abstract: cleanText(pickTag(e, "summary")),
      year: Number((published || "").slice(0, 4)) || null,
      publishedAt: (published || "").slice(0, 10) || null,
      url: pickTag(e, "id"),
      venue: "arXiv",
    };
  });
}

async function searchCrossref(query) {
  const url = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=30&sort=published&order=desc`;
  const resp = await fetch(url, { headers: { "User-Agent": "papermind/0.1" } });
  if (!resp.ok) throw new Error(`Crossref ${resp.status}`);
  const data = await resp.json();
  return (data?.message?.items || []).map((it) => ({
    source: "Crossref",
    title: (it.title && it.title[0]) || "Untitled",
    abstract: stripHtml(it.abstract || ""),
    year: it.issued?.["date-parts"]?.[0]?.[0] || null,
    publishedAt: toDateString(it.issued?.["date-parts"]?.[0]),
    url: it.URL || "",
    venue: (it["container-title"] && it["container-title"][0]) || "Crossref",
  }));
}

async function searchSemanticScholar(query) {
  const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=30&fields=title,year,abstract,url,venue`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`SemanticScholar ${resp.status}`);
  const data = await resp.json();
  return (data?.data || []).map((d) => ({
    source: "Semantic Scholar",
    title: d.title || "Untitled",
    abstract: d.abstract || "",
    year: d.year || null,
    publishedAt: d.year ? `${d.year}-01-01` : null,
    url: d.url || "",
    venue: d.venue || "Semantic Scholar",
  }));
}

function normalizeAndAnalyze(papers) {
  const seen = new Set();
  const out = [];
  for (const p of papers) {
    if (!p.title) continue;
    const key = p.title.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(analyzePaper({ ...p, abstract: (p.abstract || "").slice(0, 1600) }));
  }
  return out;
}

function analyzePaper(p) {
  const lines = splitSentences(p.abstract);
  const problem = pickBest(lines, ["problem", "challenge", "address", "detection", "non-agricultural", "boundary"]);
  const logic = pickBest(lines, ["propose", "framework", "method", "module", "interaction", "fusion", "transformer"]);
  const innovation = pickBest(lines, ["outperform", "improve", "novel", "state-of-the-art", "better"]);
  return {
    ...p,
    problem: problem || inferProblem(p),
    logic: logic || inferLogic(p),
    innovation: innovation || inferInnovation(p),
  };
}

function buildGraph(rootLabel, papers, mode) {
  const root = { id: "root", type: "root", label: rootLabel, children: [] };
  const survey = { id: "survey", type: "leaf", label: "综述与问题定义", papers: papers.slice(0, 8), children: [] };

  if (mode === "timeline") {
    root.children.push({ id: "sum-t", type: "branch", label: "综述与问题定义", children: [survey] });
    const byYear = new Map();
    papers.forEach((p) => {
      const y = String(p.year || "未知");
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(p);
    });
    [...byYear.entries()]
      .sort((a, b) => Number(b[0]) - Number(a[0]))
      .slice(0, 6)
      .forEach(([y, ps]) => root.children.push(makeLeafGroup(`时间演进 ${y}`, ps.slice(0, 6))));
    return root;
  }

  if (mode === "application") {
    root.children.push({ id: "sum-a", type: "branch", label: "综述与问题定义", children: [survey] });
    root.children.push(makeLeafGroup("耕地变化检测", papers.filter((p) => hasAny(p, ["farmland", "cropland", "耕地"])).slice(0, 6)));
    root.children.push(makeLeafGroup("风格迁移与域适配", papers.filter((p) => hasAny(p, ["style", "domain adaptation", "迁移"])).slice(0, 6)));
    root.children.push(makeLeafGroup("城市扩张与非农化", papers.filter((p) => hasAny(p, ["urban", "non-agricultural", "city"])).slice(0, 6)));
    return root;
  }

  root.children.push({ id: "sum-m", type: "branch", label: "综述与问题定义", children: [survey] });
  root.children.push(makeLeafGroup("边缘增强方法", papers.filter((p) => hasAny(p, ["edge", "boundary", "contour"])).slice(0, 6)));
  root.children.push(makeLeafGroup("双时相交互方法", papers.filter((p) => hasAny(p, ["bi-temporal", "temporal", "interaction", "attention"])).slice(0, 6)));
  root.children.push(makeLeafGroup("风格迁移与域适配方法", papers.filter((p) => hasAny(p, ["style", "domain adaptation"])).slice(0, 6)));
  root.children.push(makeLeafGroup("多尺度与Transformer方法", papers.filter((p) => hasAny(p, ["multiscale", "transformer", "pyramid"])).slice(0, 6)));
  return root;
}

function makeLeafGroup(label, papers) {
  return {
    id: `g-${label}`,
    type: "branch",
    label,
    children: [{ id: `l-${label}`, type: "leaf", label: `${label}（${papers.length}篇）`, papers, children: [] }],
  };
}

function generateInsights(graph) {
  const leaves = collectLeaves(graph);
  const stats = leaves
    .map((l) => ({ label: l.label, papers: l.papers || [], n: (l.papers || []).length }))
    .sort((a, b) => b.n - a.n);
  const top = stats.slice(0, 5);

  const directionSummary = top.map((x) => {
    const years = x.papers.map((p) => p.year).filter(Boolean);
    const latest = years.length ? Math.max(...years) : "未知";
    const keyMethod = mostFrequentPhrase(x.papers.map((p) => p.logic).filter(Boolean));
    return {
      direction: x.label,
      paperCount: x.n,
      latestYear: latest,
      keyMethod: keyMethod || "双时相建模与特征融合",
    };
  });

  const innovationSuggestions = buildInnovationSuggestions(directionSummary);

  return {
    hotspots: top.map((x) => `${x.label}（${x.n}篇）`),
    directionSummary,
    limits: ["边缘增强路线对噪声和光照变化敏感", "双时相交互对配准误差仍较脆弱", "跨区域跨传感器泛化不足"],
    bottlenecks: ["高质量标注稀缺", "域偏移问题持续", "可解释性和可信评估不足"],
    openProblems: ["细粒度边界变化识别", "跨时相鲁棒建模", "低标注条件性能提升"],
    innovationDirections: innovationSuggestions,
  };
}

function mostFrequentPhrase(lines) {
  const map = new Map();
  lines.forEach((s) => {
    const key = String(s).slice(0, 24);
    map.set(key, (map.get(key) || 0) + 1);
  });
  let best = "";
  let n = -1;
  map.forEach((v, k) => {
    if (v > n) {
      n = v;
      best = k;
    }
  });
  return best;
}

function buildInnovationSuggestions(directionSummary) {
  const hasEdge = directionSummary.some((d) => d.direction.includes("边缘"));
  const hasTemporal = directionSummary.some((d) => d.direction.includes("双时相"));
  const hasDomain = directionSummary.some((d) => d.direction.includes("域适配"));

  const out = [];
  if (hasEdge && hasTemporal) out.push("边缘先验约束 + 双时相交互解耦联合优化，重点解决伪变化抑制");
  if (hasDomain) out.push("域适配与变化判别联合训练，建立跨区域统一评测协议");
  out.push("构建“检索式先验记忆 + 变化检测模型”联合框架，增强复杂场景鲁棒性");
  out.push("围绕非农化任务设计专用评价指标，突出边界质量与时序一致性");
  return out.slice(0, 4);
}

function answerWithMemory({ message, memory }) {
  const query = (message || "").toLowerCase();
  const papers = memory?.papers || [];
  const top = papers
    .map((p) => ({ p, s: score(query, `${p.title} ${p.problem} ${p.logic} ${p.innovation}`.toLowerCase()) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 3)
    .map((x) => x.p);
  if (!top.length) return "当前还没有可用论文记忆，请先完成建模检索。";

  const lines = ["基于当前检索结果，最相关论文如下："];
  top.forEach((p, i) => {
    lines.push(`${i + 1}. ${p.title}（${p.publishedAt || p.year || "未知"}）`);
    lines.push(`研究问题：${p.problem}`);
    lines.push(`方法框架：${p.logic}`);
    lines.push(`核心贡献：${p.innovation}`);
  });
  return lines.join("\n");
}

function score(query, doc) {
  if (!query || !doc) return 0;
  return query
    .split(/[\s,.;:!?，。；：！？]+/)
    .filter(Boolean)
    .reduce((acc, t) => acc + (doc.includes(t) ? 1 : 0), 0);
}

function splitSentences(text) {
  return (text || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?。；;])/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function pickBest(lines, keys) {
  let best = "";
  let bestScore = -1;
  lines.forEach((line) => {
    const low = line.toLowerCase();
    const sc = keys.reduce((a, k) => a + (low.includes(k.toLowerCase()) ? 1 : 0), 0);
    if (sc > bestScore) {
      bestScore = sc;
      best = line;
    }
  });
  return best;
}

function inferProblem(p) {
  if (hasAny(p, ["farmland", "non-agricultural"])) return "耕地非农化变化识别";
  if (hasAny(p, ["edge", "boundary"])) return "细粒度边界变化检测";
  return "遥感变化检测精度与泛化能力提升";
}
function inferLogic(p) {
  if (hasAny(p, ["edge", "boundary"])) return "通过边缘/边界分支增强变化轮廓，再与主干特征融合";
  if (hasAny(p, ["temporal", "interaction"])) return "对双时相特征进行交互建模并做差异强化";
  return "基于双时相编码与变化判别头输出变化掩膜";
}
function inferInnovation(p) {
  if (hasAny(p, ["edge", "boundary"])) return "引入边界约束，提升目标边缘定位精度";
  if (hasAny(p, ["domain adaptation", "style"])) return "降低跨域分布差异对检测性能影响";
  return "改进特征融合与判别策略，提升检测效果";
}

function hasAny(p, kws) {
  const t = `${p.title || ""} ${p.abstract || ""}`.toLowerCase();
  return kws.some((k) => t.includes(k.toLowerCase()));
}

function toDateString(parts) {
  if (!parts || !parts.length) return null;
  const y = parts[0];
  const m = parts[1] || 1;
  const d = parts[2] || 1;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
function paperTime(p) {
  if (p?.publishedAt) {
    const t = Date.parse(p.publishedAt);
    if (!Number.isNaN(t)) return t;
  }
  return Date.parse(`${p?.year || 1970}-01-01`);
}

function collectLeaves(node) {
  if (!node.children || node.children.length === 0) return node.type === "leaf" ? [node] : [];
  return node.children.flatMap((x) => collectLeaves(x));
}
function pickTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
  return m ? m[1] : "";
}
function cleanText(s) {
  return (s || "").replace(/\s+/g, " ").trim();
}
function stripHtml(s) {
  return (s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

module.exports = {
  searchAndOrganizePapers,
  generateInsights,
  answerWithMemory,
};
