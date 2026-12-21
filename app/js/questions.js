/**
 * 题目数据访问层。
 *
 * 元数据与索引一次加载；章节题目按需加载（`data/questions/<chapter>.json`）。
 * 不把整库 760 道题一次性塞进首屏。
 * 浙大校内期末真题与作业独立存放在 `data/zju-exams.json`，按需缓存加载。
 */

const cache = {
  meta: null,
  index: null,
  topics: null,
  chapters: new Map(),
  zju: null,
  zjuById: null,
  zjuBySet: null,
  zjuEntries: null,
};

async function fetchJSON(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`加载 ${path} 失败：HTTP ${response.status}`);
  return response.json();
}

export function isZjuQuestionId(id) {
  return typeof id === "string" && id.startsWith("zju-");
}

export async function getMeta() {
  if (!cache.meta) cache.meta = await fetchJSON("data/meta.json");
  return cache.meta;
}

export async function getIndex() {
  if (!cache.index) cache.index = await fetchJSON("data/index.json");
  return cache.index;
}

export async function getTopics() {
  if (!cache.topics) {
    const doc = await fetchJSON("data/topics.json");
    cache.topics = new Map(doc.topics.map((t) => [t.id, t]));
  }
  return cache.topics;
}

export async function getChapterQuestions(chapterId) {
  if (!cache.chapters.has(chapterId)) {
    const doc = await fetchJSON(`data/questions/${chapterId}.json`);
    cache.chapters.set(chapterId, doc.questions);
  }
  return cache.chapters.get(chapterId);
}

export async function getZjuExams() {
  if (!cache.zju) {
    const meta = await getMeta();
    if (!meta.zjuExams || !meta.zjuExams.total) {
      cache.zju = { sets: [], questions: [] };
    } else {
      try {
        cache.zju = await fetchJSON("data/zju-exams.json");
      } catch {
        cache.zju = { sets: [], questions: [] };
      }
    }
    cache.zjuById = new Map();
    cache.zjuBySet = new Map();
    const setTitles = new Map((cache.zju.sets || []).map((s) => [s.id, s.title]));
    const chapterMap = new Map((meta.chapters || []).map((c) => [String(c.id), c]));
    cache.zjuEntries = [];
    (cache.zju.questions || []).forEach((q) => {
      cache.zjuById.set(q.id, q);
      if (!cache.zjuBySet.has(q.setId)) cache.zjuBySet.set(q.setId, []);
      cache.zjuBySet.get(q.setId).push(q);
      const ch = chapterMap.get(String(q.primaryChapterId));
      const setTitle = setTitles.get(q.setId) || q.setId;
      cache.zjuEntries.push({
        id: q.id,
        ch: String(q.primaryChapterId || "1"),
        chapterText: ch ? `${ch.titleZh} ${ch.title}` : "",
        sec: q.source?.sectionTitle || setTitle,
        sub: q.source?.subsectionTitle || null,
        label: q.source?.originalLabel || "",
        type: q.type,
        tier: q.readinessTier || "core",
        status: q.mappingStatus || "reviewed",
        review: q.reviewStatus || "verified",
        scoring: q.scoring || (q.type === "single_choice" ? "auto" : "self_assess"),
        legacyAutoAllowed: false,
        stem: q.stemText,
        topics: q.topicIds || [],
        errata: (q.errata || []).length,
        answer: q.originalAnswer,
        bank: "zju",
        setId: q.setId,
        setTitle,
        year: q.source?.year || "",
        teacher: q.source?.teacher || "",
      });
    });
  }
  return cache.zju;
}

export async function getZjuIndexEntries() {
  const index = await getIndex();
  return (index.questions || []).filter((q) => q.bank === "zju");
}

export async function getZjuSetQuestions(setId) {
  await getZjuExams();
  return cache.zjuBySet.get(setId) || [];
}

export async function getZjuQuestion(id) {
  await getZjuExams();
  return cache.zjuById.get(id) || null;
}

export async function getQuestion(id) {
  const index = await getIndex();
  const entry = index.questions.find((q) => q.id === id);
  if (entry) {
    const list = await getChapterQuestions(entry.ch);
    const found = list.find((q) => q.id === id);
    if (found) return found;
  }
  if (isZjuQuestionId(id)) {
    return getZjuQuestion(id);
  }
  return null;
}

export function topicTitle(topics, id) {
  const topic = topics.get(id);
  return topic ? topic.title : id;
}
