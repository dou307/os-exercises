/** 极简 hash 路由：#/ 、#/ch/1 、#/practice/1 、#/zju 、#/zju/<setId> 、#/zju-practice/<setId> 、#/q/<id> 、#/notes 、#/topic/<id> 、#/queue 、#/exam 、#/stats 、#/review 、#/favorites 、#/search 、#/source 、#/settings */

export function parseHash(hash) {
  const raw = (hash || window.location.hash || "#/").replace(/^#/, "");
  const [pathPart, queryPart] = raw.split("?");
  const segments = pathPart.split("/").filter(Boolean);
  const query = new URLSearchParams(queryPart || "");

  if (segments.length === 0) return { name: "home", params: {} };
  const [head, ...rest] = segments;
  if (head === "ch" && rest[0]) {
    return {
      name: "chapter",
      params: {
        chapterId: decodeURIComponent(rest[0]),
        view: query.get("view") || "",
      },
    };
  }
  if (head === "practice" && rest[0]) {
    return {
      name: "practice",
      params: {
        chapterId: decodeURIComponent(rest[0]),
        scope: query.get("scope") || "core",
        i: query.get("i") || "0",
        qid: query.get("qid") || "",
      },
    };
  }
  if (head === "zju") {
    return {
      name: "zju",
      params: {
        setId: rest[0] ? decodeURIComponent(rest[0]) : "",
        type: query.get("type") || "",
        status: query.get("status") || "",
      },
    };
  }
  if (head === "zju-practice" && rest[0]) {
    return {
      name: "zju-practice",
      params: {
        setId: decodeURIComponent(rest[0]),
        filter: query.get("filter") || "all",
        type: query.get("type") || "",
        i: query.get("i") || "0",
        qid: query.get("qid") || "",
      },
    };
  }
  if (head === "q" && rest[0]) {
    return {
      name: "question",
      params: {
        id: decodeURIComponent(rest[0]),
        type: query.get("type") || "",
        status: query.get("status") || "",
        from: query.get("from") || "",
        ch: query.get("ch") || "",
        set: query.get("set") || "",
        bank: query.get("bank") || "",
        q: query.get("q") || "",
        tier: query.get("tier") || "",
      },
    };
  }
  if (head === "notes") {
    return {
      name: "notes",
      params: {
        chapterId: rest[0] ? decodeURIComponent(rest[0]) : "",
        section: query.get("section") || "",
        line: query.get("line") || "",
        q: query.get("q") || "",
      },
    };
  }
  if (head === "topic" && rest[0]) {
    return {
      name: "topic",
      params: {
        topicId: decodeURIComponent(rest[0]),
        i: query.get("i") || "0",
        qid: query.get("qid") || "",
      },
    };
  }
  if (head === "queue") {
    return {
      name: "queue",
      params: {
        mode: query.get("mode") || "wrong",
        ch: query.get("ch") || "",
        type: query.get("type") || "",
        status: query.get("status") || "",
        bank: query.get("bank") || "",
        ids: query.get("ids") || "",
        title: query.get("title") || "",
        i: query.get("i") || "0",
        qid: query.get("qid") || "",
        fresh: query.get("fresh") || "",
        run: query.get("run") || "",
      },
    };
  }
  if (head === "review") return { name: "review", params: { ch: query.get("ch") || "" } };
  if (head === "favorites") {
    return {
      name: "favorites",
      params: {
        ch: query.get("ch") || "",
        tab: query.get("tab") || "",
      },
    };
  }
  if (head === "plan") return { name: "plan", params: {} };
  if (head === "exam") {
    return {
      name: "exam",
      params: {
        ch: query.get("ch") || "",
        count: query.get("count") || "",
        auto: query.get("auto") || "",
        preset: query.get("preset") || "",
      },
    };
  }
  if (head === "stats") return { name: "stats", params: {} };
  if (head === "search") {
    return {
      name: "search",
      params: {
        q: query.get("q") || "",
        ch: query.get("ch") || "",
        type: query.get("type") || "",
        tier: query.get("tier") || "",
        bank: query.get("bank") || "",
      },
    };
  }
  if (head === "source") return { name: "source", params: {} };
  if (head === "settings") return { name: "settings", params: {} };
  return { name: "notfound", params: {} };
}

export function navigate(hash) {
  if (window.location.hash === hash) {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.hash = hash;
  }
}

/** 拼查询串，空值自动省略，避免地址栏里出现 `&ch=&type=` 这种噪声。 */
export function buildHash(path, params) {
  const query = new URLSearchParams();
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  });
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export function questionHash(id, params = {}) {
  const { from, ch, set, bank, q, type, status, tier } = params;
  return buildHash("#/q/" + encodeURIComponent(id), { from, ch, set, bank, q, type, status, tier });
}

export function zjuHash(setId = "", params = {}) {
  const base = setId ? `#/zju/${encodeURIComponent(String(setId))}` : "#/zju";
  return buildHash(base, {
    type: params.type || "",
    status: params.status || "",
  });
}

export function zjuPracticeHash(setId, params = {}) {
  return buildHash(`#/zju-practice/${encodeURIComponent(String(setId))}`, {
    filter: params.filter && params.filter !== "all" ? params.filter : "",
    type: params.type || "",
    i: params.i !== undefined ? String(params.i) : "",
    qid: params.qid || "",
  });
}

export function notesHash(chapterId = "", params = {}) {
  const base = chapterId ? `#/notes/${encodeURIComponent(String(chapterId))}` : "#/notes";
  return buildHash(base, {
    section: params.section || "",
    line: params.line || "",
    q: params.q || "",
  });
}

export function topicHash(topicId, params = {}) {
  return buildHash(`#/topic/${encodeURIComponent(String(topicId))}`, {
    i: params.i !== undefined ? String(params.i) : "",
    qid: params.qid || "",
  });
}

export function queueHash(params = {}) {
  return buildHash("#/queue", {
    mode: params.mode || "wrong",
    ch: params.ch || "",
    type: params.type || "",
    status: params.status || "",
    bank: params.bank || "",
    ids: params.ids || "",
    title: params.title || "",
    i: params.i !== undefined ? String(params.i) : "",
    qid: params.qid || "",
    fresh: params.fresh || "",
    run: params.run || "",
  });
}

export function planHash() {
  return "#/plan";
}

export function examHash(params = {}) {
  return buildHash("#/exam", {
    ch: params.ch || "",
    count: params.count || "",
    auto: params.auto || "",
    preset: params.preset || "",
  });
}
