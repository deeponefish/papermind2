const { hasLLM, activeProvider, callLLMJSON, callLLMText } = require("./llm");

async function searchAndOrganizePapers({ topic, methodFocus, model, reorgMode, onProgress }) {
  const report = (percent, stage, detail) => {
    if (typeof onProgress === "function") onProgress({ percent, stage, detail });
  };

  report(5, "prepare", "准备检索关键词");
  const queries = buildQueries(topic, methodFocus);

  report(12, "retrieve", "检索论文源");
  const [arxiv, crossref, semantic] = await Promise.allSettled([
    searchArxiv(queries[0], 120),
    searchCrossref(queries[1], 120),
    searchSemanticScholar(queries[2], 120),
  ]);

  const merged = [
    ...(arxiv.status === "fulfilled" ? arxiv.value : []),
    ...(crossref.status === "fulfilled" ? crossref.value : []),
    ...(semantic.status === "fulfilled" ? semantic.value : []),
  ];

  report(35, "normalize", "清洗与去重");
  const analyzed = normalizeAndAnalyze(merged).sort((a, b) => paperTime(b) - paperTime(a));
  const papers = analyzed.slice(0, 160);

  report(50, "enrich", "抽取方法与贡献");
  const enrichLimit = Number(process.env.LLM_ENRICH_LIMIT || 30);
  const enriched = hasLLM() ? await enrichPapersWithLLM(papers, enrichLimit) : papers;

  report(76, "graph", "构建知识图谱");
  const graph = buildGraph("当前课题", enriched, reorgMode);

  report(86, "cluster", "细分关键词结构");
  const graphWithGroups = await enrichGraphKeywordGroups(graph);

  report(95, "daily", "生成每日热点");
  const dailyHot = buildDailyHot(enriched, topic, methodFocus, 30);

  report(100, "done", "检索完成");
  return {
    model,
    queryPlan: queries,
    paperCount: enriched.length,
    graph: graphWithGroups,
    dailyHot,
    analyzedPapers: enriched,
  };
}

function buildQueries(topic, methodFocus) {
  const q = `${topic} ${methodFocus}`.replace(/\s+/g, " ").trim();
  return [
    `${q} remote sensing change detection`,
    `${q} edge enhancement bi-temporal feature fusion`,
    `${q} benchmark state of the art`,
  ];
}

function buildDailyHot(papers, topic, methodFocus, limit) {
  const today = new Date();
  const queryTokens = tokenize(`${topic} ${methodFocus}`);
  const scoredRaw = papers
    .map((p) => {
      const doc = `${p.title || ""} ${p.abstract || ""} ${p.problem || ""} ${p.logic || ""}`.toLowerCase();
      const rel = queryTokens.reduce((acc, t) => acc + (doc.includes(t) ? 1 : 0), 0);
      const t = safeTime(p);
      const isFuture = t > today.getTime() + 24 * 60 * 60 * 1000;
      return { p, rel, t, isFuture };
    });
  const scored = scoredRaw
    .filter((x) => !x.isFuture)
    .sort((a, b) => {
      if (b.rel !== a.rel) return b.rel - a.rel;
      return b.t - a.t;
    });

  const base = scored.length
    ? scored
    : scoredRaw.sort((a, b) => {
        if (b.rel !== a.rel) return b.rel - a.rel;
        return b.t - a.t;
      });
  const strong = base.filter((x) => x.rel > 0);
  const use = (strong.length ? strong : base).slice(0, limit).map((x) => normalizePublishedAt(x.p));
  return use;
}

function normalizePublishedAt(p) {
  const out = { ...p };
  const ts = safeTime(out);
  if (Number.isFinite(ts) && ts > 0) {
    const d = new Date(ts);
    out.publishedAt = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    out.year = d.getFullYear();
  } else {
    out.publishedAt = null;
  }
  return out;
}

async function searchArxiv(query, size) {
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(
    query
  )}&sortBy=submittedDate&sortOrder=descending&max_results=${size}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`arXiv ${resp.status}`);
  const xml = await resp.text();
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => m[1]);
  return entries.map((e) => {
    const published = pickTag(e, "published");
    return {
      source: "arXiv",
      title: normalizeTitle(pickTag(e, "title")),
      abstract: cleanText(pickTag(e, "summary")),
      year: Number((published || "").slice(0, 4)) || null,
      publishedAt: (published || "").slice(0, 10) || null,
      url: pickTag(e, "id"),
      venue: "arXiv",
    };
  });
}

async function searchCrossref(query, size) {
  const url = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${size}&sort=published&order=desc`;
  const resp = await fetch(url, { headers: { "User-Agent": "papermind/0.1" } });
  if (!resp.ok) throw new Error(`Crossref ${resp.status}`);
  const data = await resp.json();
  return (data?.message?.items || []).map((it) => ({
    source: "Crossref",
    title: normalizeTitle((it.title && it.title[0]) || "Untitled"),
    abstract: stripHtml(it.abstract || ""),
    year: it.issued?.["date-parts"]?.[0]?.[0] || null,
    publishedAt: toDateString(it.issued?.["date-parts"]?.[0]),
    url: it.URL || "",
    venue: (it["container-title"] && it["container-title"][0]) || "Crossref",
  }));
}

async function searchSemanticScholar(query, size) {
  const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(
    query
  )}&limit=${size}&fields=title,year,abstract,url,venue`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`SemanticScholar ${resp.status}`);
  const data = await resp.json();
  return (data?.data || []).map((d) => ({
    source: "Semantic Scholar",
    title: normalizeTitle(d.title || "Untitled"),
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
    out.push(analyzePaper({ ...p, abstract: (p.abstract || "").slice(0, 2200) }));
  }
  return out;
}

function analyzePaper(p) {
  const lines = splitSentences(p.abstract);
  const problem = pickBest(lines, ["problem", "challenge", "task", "limitation", "address"]);
  const logic = pickBest(lines, ["propose", "framework", "method", "module", "approach"]);
  const innovation = pickBest(lines, ["novel", "improve", "outperform", "state-of-the-art", "better"]);
  return {
    ...p,
    problem: problem || inferProblem(p),
    logic: logic || inferLogic(p),
    innovation: innovation || inferInnovation(p),
    zhTitle: "",
    zhProblem: "",
    zhLogic: "",
    zhInnovation: "",
  };
}

async function enrichPapersWithLLM(papers, limit) {
  const enriched = [...papers];
  const maxN = Math.min(limit, papers.length);
  const batchSize = Number(process.env.LLM_ENRICH_BATCH || 6);
  for (let start = 0; start < maxN; start += batchSize) {
    const batch = papers.slice(start, Math.min(start + batchSize, maxN));
    try {
      const payload = batch.map((p, i) => ({ idx: start + i, title: p.title, abstract: p.abstract || "" }));
      const out = await callLLMJSON({
        system:
          "你是中文学术分析助手。请输出 JSON：{items:[{idx,zhTitle,problem,logic,innovation,pseudocode}]}。全部中文，简洁。",
        user: JSON.stringify(payload),
        maxOutputTokens: 1600,
      });
      const items = Array.isArray(out?.items) ? out.items : [];
      items.forEach((it) => {
        const idx = Number(it?.idx);
        if (Number.isNaN(idx) || idx < start || idx >= start + batch.length) return;
        const src = enriched[idx];
        const problem = String(it?.problem || src.problem || "");
        const logic = String(it?.logic || src.logic || "");
        const innovation = String(it?.innovation || src.innovation || "");
        enriched[idx] = {
          ...src,
          zhTitle: String(it?.zhTitle || ""),
          problem,
          logic,
          innovation,
          zhProblem: problem,
          zhLogic: logic,
          zhInnovation: innovation,
          pseudoCode: String(it?.pseudocode || ""),
        };
      });
    } catch {}
  }
  return enriched;
}

function buildGraph(rootLabel, papers) {
  const root = { id: "root", type: "root", label: rootLabel, children: [] };
  root.children.push(makeLeafGroup("综述与问题定义", papers.slice(0, 12)));
  root.children.push(makeLeafGroup("边缘增强方法", papers.filter((p) => hasAny(p, ["edge", "boundary", "contour"])).slice(0, 12)));
  root.children.push(
    makeLeafGroup("双时相交互方法", papers.filter((p) => hasAny(p, ["bi-temporal", "siamese", "interaction", "cross-attention"])).slice(0, 12))
  );
  root.children.push(makeLeafGroup("多尺度与Transformer方法", papers.filter((p) => hasAny(p, ["transformer", "multi-scale", "attention"])).slice(0, 12)));
  return root;
}

function makeLeafGroup(label, papers) {
  return {
    id: `branch-${label}`,
    type: "branch",
    label,
    children: [
      {
        id: `leaf-${label}`,
        type: "leaf",
        label: `${label}（${papers.length}篇）`,
        papers,
        keywordGroups: buildKeywordGroupsForLeaf(papers),
        children: [],
      },
    ],
  };
}

async function enrichGraphKeywordGroups(graph) {
  const cloned = JSON.parse(JSON.stringify(graph));
  const leaves = collectLeaves(cloned);
  for (const leaf of leaves.slice(0, 8)) {
    const papers = leaf.papers || [];
    if (!papers.length) continue;
    if (!hasLLM()) {
      leaf.keywordGroups = buildKeywordGroupsForLeaf(papers);
      continue;
    }
    try {
      const groups = await classifyLeafByLLM(leaf.label, papers);
      leaf.keywordGroups = groups.length ? groups : buildKeywordGroupsForLeaf(papers);
    } catch {
      leaf.keywordGroups = buildKeywordGroupsForLeaf(papers);
    }
  }
  return cloned;
}

async function classifyLeafByLLM(leafLabel, papers) {
  const sample = papers.slice(0, 18).map((p, i) => ({ idx: i, title: p.title, problem: p.problem, logic: p.logic }));
  const out = await callLLMJSON({
    system: "输出 JSON: {groups:[{keyword:string,indexes:number[]}]}，keyword 中文，分3-6组。",
    user: `叶子节点：${leafLabel}\n论文：${JSON.stringify(sample)}`,
    maxOutputTokens: 900,
  });
  const groups = Array.isArray(out?.groups) ? out.groups : [];
  const mapped = [];
  groups.forEach((g) => {
    const keyword = String(g?.keyword || "").trim();
    const idxs = Array.isArray(g?.indexes) ? g.indexes : [];
    if (!keyword || !idxs.length) return;
    const bucket = idxs
      .map((n) => sample.find((x) => x.idx === n))
      .filter(Boolean)
      .map((x) => papers[x.idx])
      .filter(Boolean);
    if (!bucket.length) return;
    mapped.push({ keyword, papers: bucket.slice(0, 6) });
  });
  return mapped.slice(0, 6);
}

function buildKeywordGroupsForLeaf(papers) {
  if (!papers?.length) return [];
  return [{ keyword: "其他相关研究", papers: papers.slice(0, 6) }];
}

async function generateInsights(graph) {
  const leaves = collectLeaves(graph);
  const stats = leaves
    .map((l) => ({ label: l.label, n: (l.papers || []).length }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 6);
  const baseline = {
    hotspots: stats.map((x) => `${x.label}（${x.n}篇）`),
    innovationDirections: ["引入边缘不确定性感知", "增强跨域泛化", "提升轻量模型边界精度"],
  };
  if (!hasLLM()) return baseline;
  try {
    const llm = await callLLMJSON({
      system: "输出 JSON: {hotspots:string[], innovationDirections:string[]}，中文简洁。",
      user: JSON.stringify(stats),
      maxOutputTokens: 600,
    });
    return {
      hotspots: Array.isArray(llm.hotspots) && llm.hotspots.length ? llm.hotspots : baseline.hotspots,
      innovationDirections:
        Array.isArray(llm.innovationDirections) && llm.innovationDirections.length ? llm.innovationDirections : baseline.innovationDirections,
    };
  } catch {
    return baseline;
  }
}

async function answerWithMemory({ message, memory }) {
  const query = String(message || "").toLowerCase();
  const papers = memory?.papers || [];
  const top = papers
    .map((p) => ({ p, s: score(query, `${p.title} ${p.problem} ${p.logic} ${p.innovation}`.toLowerCase()) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 6)
    .map((x) => x.p);
  if (!top.length) return "当前记忆中暂无可用论文，请先完成检索。";
  if (!hasLLM()) return `已找到 ${top.length} 篇相关论文，可继续提问细节。`;
  const context = top.map((p) => `${p.title}\n问题:${p.zhProblem || p.problem}\n方法:${p.zhLogic || p.logic}`).join("\n\n");
  try {
    return await callLLMText({
      system: "你是科研合作者，用中文简洁回答，先结论后依据。",
      user: `用户问题：${message}\n\n参考：\n${context}`,
      maxOutputTokens: 900,
    });
  } catch {
    const provider = activeProvider();
    return `模型调用失败，请检查 ${
      provider === "gemini" ? "GEMINI_API_KEY/GEMINI_BASE_URL" : "OPENAI_API_KEY/OPENAI_BASE_URL"
    } 或当前网络连通性。`;
  }
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[\s,.;:!?，。；：！？]+/)
    .filter((x) => x && x.length >= 2);
}

function safeTime(p) {
  if (p?.publishedAt) {
    const t = Date.parse(p.publishedAt);
    if (!Number.isNaN(t)) return t;
  }
  if (p?.year) {
    const t = Date.parse(`${p.year}-01-01`);
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

function splitSentences(text) {
  return (text || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?;。！？；])/)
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
  if (hasAny(p, ["edge", "boundary"])) return "提升变化区域边界识别精度";
  if (hasAny(p, ["bi-temporal", "siamese", "cross-attention"])) return "增强双时相交互能力";
  return "提高复杂场景下变化检测鲁棒性";
}

function inferLogic(p) {
  if (hasAny(p, ["transformer"])) return "采用多尺度Transformer并融合双时相特征";
  if (hasAny(p, ["edge", "boundary"])) return "引入边缘分支并联合主干特征优化";
  return "构建双分支编码与融合模块";
}

function inferInnovation(p) {
  if (hasAny(p, ["contrastive", "self-supervised"])) return "通过自监督/对比学习降低标注依赖";
  if (hasAny(p, ["domain adaptation", "style transfer"])) return "增强跨域泛化能力";
  return "在精度与泛化之间取得更优平衡";
}

function hasAny(p, kws) {
  const t = `${p.title || ""} ${p.abstract || ""}`.toLowerCase();
  return kws.some((k) => t.includes(k.toLowerCase()));
}

function score(query, doc) {
  if (!query || !doc) return 0;
  return query
    .split(/[\s,.;:!?，。；：！？]+/)
    .filter(Boolean)
    .reduce((acc, t) => acc + (doc.includes(t) ? 1 : 0), 0);
}

function toDateString(parts) {
  if (!parts || !parts.length) return null;
  const y = parts[0];
  const m = parts[1] || 1;
  const d = parts[2] || 1;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function paperTime(p) {
  return safeTime(p);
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
  return decodeHtmlEntities((s || "").replace(/\s+/g, " ").trim());
}

function stripHtml(s) {
  return decodeHtmlEntities((s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function normalizeTitle(raw) {
  let out = String(raw || "");
  for (let i = 0; i < 3; i += 1) out = decodeHtmlEntities(out);
  return out
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, " ");
}

module.exports = { searchAndOrganizePapers, generateInsights, answerWithMemory };
