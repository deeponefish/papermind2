const state = {
  sessionId: null,
  userModel: null,
  graphRoot: null,
  focusStack: [],
  collapsed: new Set(),
  mode: "method",
  dailyHot: [],
  insight: null,
};

const qs = (s) => document.querySelector(s);
const qsa = (s) => [...document.querySelectorAll(s)];

const els = {
  tabs: qsa(".book-tab"),
  pages: qsa(".page"),
  topicForm: qs("#topicForm"),
  topicInput: qs("#topicInput"),
  methodInput: qs("#methodInput"),
  messages: qs("#messages"),
  optionsArea: qs("#optionsArea"),
  globalChatInput: qs("#globalChatInput"),
  globalChatSendBtn: qs("#globalChatSendBtn"),
  chatPanelExpandBtn: qs("#chatPanelExpandBtn"),
  chatPane: qs("#chatPane"),
  progressArea: qs("#progressArea"),
  progressText: qs("#progressText"),
  progressBarFill: qs("#progressBarFill"),
  graphCanvas: qs("#graphCanvas"),
  nodeDetail: qs("#nodeDetail"),
  reorgMode: qs("#reorgMode"),
  backBtn: qs("#backBtn"),
  graphPane: qs(".graph-pane"),
  detailPanel: qs(".detail-panel"),
  graphFullBtn: qs("#graphFullBtn"),
  detailFullBtn: qs("#detailFullBtn"),
  insightSummary: qs("#insightSummary"),
  insightLayout: qs("#insightLayout"),
  brainstormExpandBtn: qs("#brainstormExpandBtn"),
  mindBoard: qs("#mindBoard"),
  hotTabs: qs("#hotTabs"),
  hotTitle: qs("#hotTitle"),
  hotDetail: qs("#hotDetail"),
};

const paperNotes = new Map();
const zhCache = new Map();
let nextBrainId = 2;
const brainNodes = [{ id: 1, text: "在此输入你的第一个想法", level: 0 }];

async function addMessage(role, text, target = els.messages, typing = true) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  target.appendChild(div);
  if (typing) {
    await typewrite(div, text);
  } else {
    div.textContent = text;
  }
  target.scrollTop = target.scrollHeight;
  return div;
}

async function typewrite(el, text) {
  const s = String(text || "");
  let i = 0;
  while (i < s.length) {
    el.textContent += s[i];
    i += 1;
    await new Promise((r) => setTimeout(r, 10));
  }
}

function setPage(pageId) {
  els.tabs.forEach((t) => t.classList.toggle("active", t.dataset.page === pageId));
  els.pages.forEach((p) => p.classList.toggle("active", p.id === pageId));
}

function showProgress(text, value) {
  els.progressArea.classList.remove("hidden");
  els.progressText.textContent = text;
  els.progressBarFill.style.width = `${value}%`;
}
function hideProgress() {
  els.progressArea.classList.add("hidden");
}

async function api(url, payload) {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || "API 调用失败");
  return data;
}

function renderQuestion(q) {
  els.optionsArea.innerHTML = "";
  if (!q) return;
  const g = document.createElement("div");
  g.className = "choice-group";
  g.innerHTML = `<div class="choice-title">${q.title}</div>`;
  const b = document.createElement("div");
  b.className = "choice-buttons";
  q.options.forEach((opt) => {
    const btn = document.createElement("button");
    btn.textContent = opt;
    btn.onclick = () => submitAnswer(q.title, opt);
    b.appendChild(btn);
  });
  g.appendChild(b);
  els.optionsArea.appendChild(g);
}

async function startModeling(topic, methodFocus) {
  showProgress("加载中：启动认知建模...", 10);
  const out = await api("/api/model/start", { topic, methodFocus });
  state.sessionId = out.sessionId;
  hideProgress();
  await addMessage("system", `研究主题：${topic}`);
  await addMessage("system", `细分方法：${methodFocus}`);
  renderQuestion(out.question);
}

async function submitAnswer(questionTitle, answer) {
  await addMessage("user", `${questionTitle}：${answer}`);
  const thinking = await addMessage("system", "思考中...", els.messages, false);
  const out = await api("/api/model/answer", { sessionId: state.sessionId, answer });
  thinking.remove();
  if (!out.done) return renderQuestion(out.nextQuestion);
  state.userModel = out.modelSummary;
  renderQuestion(null);
  await rebuildGraph();
}

async function rebuildGraph() {
  showProgress("加载中：检索论文并构建图谱...", 70);
  const out = await api("/api/research/build-map", { sessionId: state.sessionId, reorgMode: state.mode });
  state.graphRoot = out.graph;
  state.focusStack = [state.graphRoot];
  state.collapsed = new Set();
  state.dailyHot = out.dailyHot || [];
  renderGraph();
  buildHotTabs();
  await runInsights();
  hideProgress();
}

function renderGraph() {
  els.graphCanvas.innerHTML = "";
  const root = state.focusStack[state.focusStack.length - 1] || state.graphRoot;
  if (!root) return;
  const scaleWrap = document.createElement("div");
  scaleWrap.className = "tree-scale-wrap";
  const tree = document.createElement("div");
  tree.className = "tree-center";
  const left = document.createElement("div");
  left.className = "mind-col left";
  const center = document.createElement("div");
  center.className = "mind-col center";
  const right = document.createElement("div");
  right.className = "mind-col right";
  center.appendChild(buildNode(root, true));
  const children = !state.collapsed.has(root.id) ? root.children || [] : [];
  const half = Math.ceil(children.length / 2);
  children.slice(0, half).forEach((n) => left.appendChild(drawSubtree(n, "left")));
  children.slice(half).forEach((n) => right.appendChild(drawSubtree(n, "right")));
  tree.append(left, center, right);
  scaleWrap.appendChild(tree);
  els.graphCanvas.appendChild(scaleWrap);
  autoFitGraph(scaleWrap, tree);
}

function drawSubtree(node, dir) {
  const wrap = document.createElement("div");
  wrap.className = `mind-item ${dir}`;
  wrap.appendChild(buildNode(node, false));
  if (node.children?.length && !state.collapsed.has(node.id)) {
    const kids = document.createElement("div");
    kids.className = `mind-children ${dir}`;
    node.children.forEach((ch) => kids.appendChild(drawSubtree(ch, dir)));
    wrap.appendChild(kids);
  }
  return wrap;
}

function buildNode(node, isRoot) {
  const d = document.createElement("div");
  d.className = `node ${node.type === "leaf" ? "leaf" : ""} ${isRoot ? "root" : ""}`;
  d.textContent = node.label;
  if (node.type !== "leaf") {
    const b = document.createElement("span");
    b.className = "badge";
    b.textContent = state.collapsed.has(node.id) ? "[+]" : "[-]";
    d.appendChild(b);
  }
  d.onclick = () => {
    if (node.type === "leaf") return renderLeafDetail(node);
    if (state.collapsed.has(node.id)) state.collapsed.delete(node.id);
    else state.collapsed.add(node.id);
    renderGraph();
  };
  d.ondblclick = () => {
    if (node.type === "leaf") return;
    state.focusStack.push(node);
    renderGraph();
  };
  return d;
}

async function renderLeafDetail(node) {
  const papers = node.papers || [];
  els.nodeDetail.innerHTML = `<div><strong>${node.label}</strong></div>`;
  const reader = document.createElement("div");
  reader.className = "paper-reader";
  const tabs = document.createElement("aside");
  tabs.className = "paper-tabs";
  const main = document.createElement("section");
  main.className = "paper-main";
  reader.append(tabs, main);
  els.nodeDetail.appendChild(reader);
  papers.slice(0, 12).forEach((p, i) => {
    const btn = document.createElement("button");
    btn.textContent = `${i + 1}. ${p.title}`;
    btn.onclick = () => renderPaperReader(main, p);
    tabs.appendChild(btn);
  });
  if (papers[0]) await renderPaperReader(main, papers[0]);
}

async function renderPaperReader(container, p) {
  const key = p.url || p.title;
  const zhTitle = await translateTitleByApi(p.title || "");
  const zhProblem = await translateToChinese(p.problem || "未提取");
  const zhLogic = await translateToChinese(p.logic || "未提取");
  const zhInnovation = await translateToChinese(p.innovation || "未提取");
  const note =
    paperNotes.get(key) ||
    `研究问题：${zhProblem}\n方法框架：${zhLogic}\n核心贡献：${zhInnovation}\n发表时间：${p.publishedAt || p.year || "未知"}\n发布期刊/会议：${p.venue || p.source || "未提供"}`;
  container.innerHTML = `
    <div class="paper-title-en">${p.title || "Untitled"}</div>
    <div class="paper-title-zh">中文：${zhTitle}</div>
    <textarea class="paper-note" id="paperNoteInput">${note}</textarea>
    <button id="savePaperNoteBtn" class="save-inline hidden">保存阅读大纲</button>
  `;
  const saveBtn = container.querySelector("#savePaperNoteBtn");
  const input = container.querySelector("#paperNoteInput");
  input.addEventListener("input", () => saveBtn.classList.remove("hidden"));
  saveBtn.onclick = () => {
    paperNotes.set(key, input.value.trim());
    saveBtn.classList.add("hidden");
  };
}

async function translateTitleByApi(title) {
  if (!title) return "未提供";
  try {
    const out = await api("/api/translate-title", { title });
    return out.translated || fallbackTitleTranslate(title);
  } catch {
    return fallbackTitleTranslate(title);
  }
}

async function translateToChinese(text) {
  const s = String(text || "").trim();
  if (!s) return "未提供";
  if (/[\u4e00-\u9fa5]/.test(s)) return s;
  if (zhCache.has(s)) return zhCache.get(s);
  try {
    const out = await api("/api/translate-text", { text: s });
    const t = out.translated || fallbackTitleTranslate(s);
    zhCache.set(s, t);
    return t;
  } catch {
    const t = fallbackTitleTranslate(s);
    zhCache.set(s, t);
    return t;
  }
}

function fallbackTitleTranslate(title) {
  const rules = [
    [/remote sensing/gi, "遥感"],
    [/change detection/gi, "变化检测"],
    [/edge enhancement/gi, "边缘增强"],
    [/bi-?temporal/gi, "双时相"],
  ];
  let out = title;
  rules.forEach(([re, zh]) => (out = out.replace(re, zh)));
  return out === title ? `（自动翻译）${title}` : out;
}

async function runInsights() {
  if (!state.graphRoot || !state.userModel) return;
  const out = await api("/api/research/insight", { graph: state.graphRoot });
  state.insight = out.insight;
  const v = out.insight;
  const directionHtml = (v.directionSummary || [])
    .map(
      (d) =>
        `<div>• ${d.direction}：${d.paperCount}篇，最新${d.latestYear}，主流方法特征=${d.keyMethod}</div>`
    )
    .join("");
  const innovationHtml = (v.innovationDirections || [])
    .map((x, i) => `<div>${i + 1}. ${x}</div>`)
    .join("");
  els.insightSummary.innerHTML = `
    <div><strong>研究方向总结（基于当前检索文献）</strong></div>
    ${directionHtml || "<div>暂无方向数据</div>"}
    <br/>
    <div><strong>主流局限</strong>：${(v.limits || []).join("；")}</div>
    <div><strong>关键瓶颈</strong>：${(v.bottlenecks || []).join("、")}</div>
    <div><strong>未解决问题</strong>：${(v.openProblems || []).join("、")}</div>
    <br/>
    <div><strong>可创新方向建议</strong></div>
    ${innovationHtml}
  `;
}

function buildHotTabs() {
  els.hotTabs.innerHTML = "";
  state.dailyHot.forEach((p, i) => {
    const b = document.createElement("button");
    b.textContent = `${i + 1}. ${p.title}`;
    b.onclick = () => renderHotPaper(p);
    els.hotTabs.appendChild(b);
  });
  if (state.dailyHot[0]) renderHotPaper(state.dailyHot[0]);
}

function renderHotPaper(p) {
  els.hotTitle.textContent = p.title;
  els.hotDetail.innerHTML = `<div>时间：${p.year || "未知"}</div><div>期刊/会议：${p.venue || p.source || "未提供"}</div>`;
}

function globalReply(text) {
  return state.userModel
    ? `基于你当前认知水平 ${state.userModel.level}，建议先定义一个可验证子问题。你提到“${text}”，可从数据、基线、指标三点推进。`
    : `已收到“${text}”。建议先完成建模后再深入讨论。`;
}

function renderMindBoard(focusId = null) {
  els.mindBoard.innerHTML = "";
  brainNodes.forEach((n) => {
    const row = document.createElement("div");
    const isPlaceholder = !n.text || n.text === "在此输入你的第一个想法";
    row.className = `brain-node ${isPlaceholder ? "placeholder" : ""}`;
    row.style.setProperty("--level", String(n.level));
    row.contentEditable = "true";
    row.dataset.id = String(n.id);
    row.textContent = n.text;
    row.oninput = () => {
      const idx = brainNodes.findIndex((x) => x.id === n.id);
      if (idx >= 0) brainNodes[idx].text = row.textContent || "";
      row.classList.toggle("placeholder", !row.textContent || row.textContent === "在此输入你的第一个想法");
    };
    row.onkeydown = (e) => {
      const idx = brainNodes.findIndex((x) => x.id === n.id);
      if (idx < 0) return;
      if (e.key === "Enter") {
        e.preventDefault();
        const id = nextBrainId++;
        brainNodes.splice(idx + 1, 0, { id, text: "", level: brainNodes[idx].level });
        renderMindBoard(id);
      }
      if (e.key === "Tab") {
        e.preventDefault();
        brainNodes[idx].level = e.shiftKey ? Math.max(0, brainNodes[idx].level - 1) : Math.min(2, brainNodes[idx].level + 1);
        renderMindBoard(brainNodes[idx].id);
      }
      if (e.key === "Delete") {
        e.preventDefault();
        if (brainNodes.length <= 1) {
          brainNodes[0].text = "";
          renderMindBoard(brainNodes[0].id);
          return;
        }
        const focusId = brainNodes[Math.max(0, idx - 1)].id;
        brainNodes.splice(idx, 1);
        renderMindBoard(focusId);
      }
    };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      const idx = brainNodes.findIndex((x) => x.id === n.id);
      if (idx < 0) return;
      if (brainNodes.length <= 1) {
        brainNodes[0].text = "";
        renderMindBoard(brainNodes[0].id);
        return;
      }
      const focusId = brainNodes[Math.max(0, idx - 1)].id;
      brainNodes.splice(idx, 1);
      renderMindBoard(focusId);
    };
    els.mindBoard.appendChild(row);
  });
  if (focusId) {
    const target = els.mindBoard.querySelector(`.brain-node[data-id="${focusId}"]`);
    if (target) target.focus();
  }
}

function autoFitGraph(wrap, tree) {
  const aw = Math.max(200, els.graphCanvas.clientWidth - 24);
  const ah = Math.max(180, els.graphCanvas.clientHeight - 20);
  const cw = Math.max(1, tree.scrollWidth);
  const ch = Math.max(1, tree.scrollHeight);
  // 尽可能填满页面，同时保证不出框
  const s = Math.min(aw / cw, ah / ch);
  wrap.style.transform = `scale(${s})`;
  wrap.style.width = `${cw}px`;
  wrap.style.height = `${ch}px`;
  wrap.style.marginLeft = `${Math.max(0, (aw - cw * s) / 2)}px`;
  wrap.style.marginTop = `${Math.max(0, (ah - ch * s) / 2)}px`;
}

function renderIdleHint() {
  if (state.graphRoot) return;
  els.graphCanvas.innerHTML = `<div class="empty-graph-hint">输入你的课题开始进行研究吧！</div>`;
}

els.topicForm.onsubmit = async (e) => {
  e.preventDefault();
  await startModeling(els.topicInput.value.trim(), els.methodInput.value.trim());
};
els.globalChatSendBtn.onclick = async () => {
  const t = (els.globalChatInput.value || "").trim();
  if (!t) return;
  await addMessage("user", t);
  const thinking = await addMessage("system", "思考中...", els.messages, false);
  if (state.sessionId) {
    try {
      const out = await api("/api/chat", { sessionId: state.sessionId, message: t });
      thinking.remove();
      await addMessage("system", out.answer);
    } catch (e) {
      thinking.remove();
      await addMessage("system", globalReply(t));
    }
  } else {
    thinking.remove();
    await addMessage("system", globalReply(t));
  }
  els.globalChatInput.value = "";
};
els.chatPanelExpandBtn.onclick = () => {
  const full = els.chatPane.classList.toggle("chat-expanded");
  els.chatPanelExpandBtn.textContent = full ? "恢复" : "展开";
};
els.reorgMode.onchange = async (e) => {
  state.mode = e.target.value;
  if (state.sessionId && state.userModel) await rebuildGraph();
};
els.backBtn.onclick = () => {
  if (state.focusStack.length > 1) {
    state.focusStack.pop();
    renderGraph();
  }
};
els.graphFullBtn.onclick = () => {
  const full = els.graphPane.classList.toggle("graph-fullscreen");
  els.graphFullBtn.textContent = full ? "退出占满" : "图谱占满";
  renderGraph();
};
els.detailFullBtn.onclick = () => {
  const full = els.detailPanel.classList.toggle("detail-fullscreen");
  els.detailFullBtn.textContent = full ? "退出占满" : "详情占满";
};
els.brainstormExpandBtn.onclick = () => {
  const full = els.insightLayout.classList.toggle("brainstorm-full");
  els.brainstormExpandBtn.textContent = full ? "恢复分栏" : "占满左侧";
};
els.tabs.forEach((t) => (t.onclick = () => setPage(t.dataset.page)));
window.addEventListener("resize", () => {
  const w = els.graphCanvas.querySelector(".tree-scale-wrap");
  const t = els.graphCanvas.querySelector(".tree-center");
  if (w && t) autoFitGraph(w, t);
});

addMessage("system", "请输入研究课题方向和细分方法，系统将先建模再检索。");
renderIdleHint();
renderMindBoard();

// Performance + clean Chinese overrides (prevent slow modal rendering and garbled text).
async function renderPaperReader(container, p) {
  const key = p.url || p.title;
  container.innerHTML = `
    <div class="paper-title-en">${p.title || "Untitled"}</div>
    <div class="paper-title-zh">中文：加载中...</div>
    <textarea class="paper-note" id="paperNoteInput">加载中...</textarea>
    <button id="savePaperNoteBtn" class="save-inline hidden">保存阅读大纲</button>
  `;

  const [zhTitle, zhProblem, zhLogic, zhInnovation] = await Promise.all([
    translateTitleByApi(p.title || ""),
    translateToChinese(p.problem || "未提取"),
    translateToChinese(p.logic || "未提取"),
    translateToChinese(p.innovation || "未提取"),
  ]);

  const note =
    paperNotes.get(key) ||
    `研究问题：${zhProblem}\n方法框架：${zhLogic}\n核心贡献：${zhInnovation}\n发表时间：${p.publishedAt || p.year || "未知"}\n发布期刊/会议：${p.venue || p.source || "未提供"}`;

  container.innerHTML = `
    <div class="paper-title-en">${p.title || "Untitled"}</div>
    <div class="paper-title-zh">中文：${zhTitle}</div>
    <textarea class="paper-note" id="paperNoteInput">${note}</textarea>
    <button id="savePaperNoteBtn" class="save-inline hidden">保存阅读大纲</button>
  `;
  const saveBtn = container.querySelector("#savePaperNoteBtn");
  const input = container.querySelector("#paperNoteInput");
  input.addEventListener("input", () => saveBtn.classList.remove("hidden"));
  saveBtn.onclick = () => {
    paperNotes.set(key, input.value.trim());
    saveBtn.classList.add("hidden");
  };
}

async function translateTitleByApi(title) {
  if (!title) return "未提供";
  try {
    const out = await api("/api/translate-title", { title });
    return out.translated || fallbackTitleTranslate(title);
  } catch {
    return fallbackTitleTranslate(title);
  }
}

async function translateToChinese(text) {
  const s = String(text || "").trim();
  if (!s) return "未提供";
  if (/[\u4e00-\u9fa5]/.test(s)) return s;
  if (zhCache.has(s)) return zhCache.get(s);
  try {
    const out = await api("/api/translate-text", { text: s });
    const t = out.translated || fallbackTitleTranslate(s);
    zhCache.set(s, t);
    return t;
  } catch {
    const t = fallbackTitleTranslate(s);
    zhCache.set(s, t);
    return t;
  }
}

// Override daily hot rendering with time-aware sorting, grouping, and alert dot.
function buildHotTabs() {
  els.hotTabs.innerHTML = "";
  const items = [...(state.dailyHot || [])].sort((a, b) => paperTime(b) - paperTime(a));
  const visibleItems = items.slice(0, 10);
  if (!visibleItems.length) {
    els.hotDetail.textContent = "暂无每日热点，请先完成建模检索。";
    setHotDot(false);
    return;
  }

  const groups = {
    "近三天": [],
    "近两周": [],
    "近一个月": [],
    "更早": [],
  };
  let hasToday = false;
  visibleItems.forEach((p) => {
    const tag = recencyTag(p);
    groups[tag.group].push(p);
    if (tag.isToday) hasToday = true;
  });
  setHotDot(hasToday);

  Object.entries(groups).forEach(([g, arr]) => {
    if (!arr.length) return;
    const h = document.createElement("div");
    h.className = "detail-content";
    h.textContent = g;
    els.hotTabs.appendChild(h);
    arr.forEach((p, i) => {
      const b = document.createElement("button");
      const dateText = p.publishedAt || (p.year ? `${p.year}-01-01` : "未知");
      b.classList.add("hot-row");
      b.innerHTML =
        `<span class="hot-title-fade">${i + 1}. ${p.title}</span>` +
        `<span class="hot-time ${recencyTag(p).color}">${dateText}</span>`;
      b.onclick = () => renderHotPaper(p);
      els.hotTabs.appendChild(b);
    });
  });

  renderHotPaper(visibleItems[0]);
}

async function renderHotPaper(p) {
  const dateText = p.publishedAt || (p.year ? `${p.year}-01-01` : "未知");
  const zhProblem = await translateToChinese(p.problem || "未提取");
  const zhLogic = await translateToChinese(p.logic || "未提取");
  const zhInnovation = await translateToChinese(p.innovation || "未提取");
  els.hotTitle.textContent = p.title;
  els.hotDetail.innerHTML =
    `<div><strong>发布时间</strong>：${dateText}</div>` +
    `<div><strong>发布期刊/会议</strong>：${p.venue || p.source || "未提供"}</div>` +
    `<div><strong>研究问题</strong>：${zhProblem}</div>` +
    `<div><strong>方法框架</strong>：${zhLogic}</div>` +
    `<div><strong>核心贡献</strong>：${zhInnovation}</div>`;
}

function recencyTag(p) {
  const now = new Date();
  const t = paperTime(p);
  const d = Math.floor((now - t) / 86400000);
  const pd = new Date(t);
  const isToday =
    pd.getFullYear() === now.getFullYear() &&
    pd.getMonth() === now.getMonth() &&
    pd.getDate() === now.getDate();
  if (d <= 3) return { group: "近三天", color: "red", isToday };
  if (d <= 14) return { group: "近两周", color: "orange", isToday };
  if (d <= 30) return { group: "近一个月", color: "yellow", isToday };
  return { group: "更早", color: "", isToday: false };
}

function paperTime(p) {
  if (p?.publishedAt) {
    const t = Date.parse(p.publishedAt);
    if (!Number.isNaN(t)) return t;
  }
  return Date.parse(`${p?.year || 1970}-01-01`);
}

function setHotDot(on) {
  const tab = document.querySelector('.book-tab[data-page="hotPage"]');
  if (!tab) return;
  tab.classList.toggle("has-dot", !!on);
}
