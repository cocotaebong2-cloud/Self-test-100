// Vercel Serverless Function — 웹 참여자 결과를 Notion DB로 중계 저장
// 외부 npm 패키지 없이 Node.js 내장 fetch만 사용합니다.
//
// 필요한 환경 변수 (Vercel Project Settings → Environment Variables):
//   NOTION_TOKEN         : Notion Integration(내부 연동) 토큰 (필수)
//   NOTION_DATABASE_ID   : 대상 데이터베이스 id (선택, 기본값은 아래 DEFAULT_DATABASE_ID)
//
// 요청 본문(JSON): { nickname, age_group, result_code, summary, report_text, created_at }

const NOTION_PAGES_URL = "https://api.notion.com/v1/pages";
const NOTION_VERSION = "2022-06-28";
const DEFAULT_DATABASE_ID = "43ae2979-2e16-8105-a237-f0e0ffd689a2";

const REPORT_CHUNK_SIZE = 1900; // Notion rich_text/paragraph 한도(2,000자)보다 여유 있게
const MAX_REPORT_BLOCKS = 100; // Notion pages.create children 최대 개수

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function setCorsHeaders(res) {
  Object.keys(CORS_HEADERS).forEach((name) => res.setHeader(name, CORS_HEADERS[name]));
}

function sendJson(res, status, payload) {
  setCorsHeaders(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  // Vercel은 application/json 요청이면 req.body를 파싱해 둔다. 로컬/기타 환경에서는 직접 읽는다.
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
    try {
      return JSON.parse(String(req.body));
    } catch (e) {
      return {};
    }
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (e) {
    return {};
  }
}

/* report_text를 1,900자 단위로 나눠 paragraph 블록 배열로 만든다 (최대 100블록, 이모지 중간 분리 방지). */
function buildReportBlocks(reportText) {
  const text = String(reportText || "");
  const blocks = [];
  let start = 0;
  while (start < text.length && blocks.length < MAX_REPORT_BLOCKS) {
    let end = Math.min(start + REPORT_CHUNK_SIZE, text.length);
    const lastCode = text.charCodeAt(end - 1);
    if (end < text.length && lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1; // 서로게이트 쌍 보호
    const content = text.slice(start, end);
    if (content.length) {
      blocks.push({
        object: "block",
        type: "paragraph",
        paragraph: {
          rich_text: [{ type: "text", text: { content } }],
        },
      });
    }
    start = end;
  }
  return blocks;
}

module.exports = async function handler(req, res) {
  if (req.method === "OPTIONS") {
    setCorsHeaders(res);
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return;
  }

  let body = {};
  try {
    body = await readJsonBody(req);
  } catch (e) {
    body = {};
  }

  const token = process.env.NOTION_TOKEN;
  if (!token) {
    sendJson(res, 500, { ok: false, error: "NOTION_TOKEN is not configured" });
    return;
  }
  const databaseId = process.env.NOTION_DATABASE_ID || DEFAULT_DATABASE_ID;

  const nickname = String(body.nickname || "익명").slice(0, 100);
  const ageGroup = String(body.age_group || "").slice(0, 100);
  const resultCode = String(body.result_code || "").slice(0, 2000);
  const summary = String(body.summary || "").slice(0, 2000);
  const reportText = String(body.report_text || "");
  const createdAt = body.created_at ? String(body.created_at) : new Date().toISOString();

  const properties = {
    닉네임: { title: [{ text: { content: nickname } }] },
    참여일시: { date: { start: createdAt } },
    연령대: { rich_text: [{ text: { content: ageGroup } }] },
    결과코드: { rich_text: [{ text: { content: resultCode } }] },
    테스트: { select: { name: "pre-test 100" } },
    리포트상태: { select: { name: "자동저장" } },
    요약: { rich_text: [{ text: { content: summary } }] },
  };
  const children = buildReportBlocks(reportText);

  try {
    const notionRes = await fetch(NOTION_PAGES_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Notion-Version": NOTION_VERSION,
      },
      body: JSON.stringify({
        parent: { database_id: databaseId },
        properties,
        children,
      }),
    });

    const raw = await notionRes.text();
    let data = {};
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch (e) {
      data = { raw };
    }

    if (!notionRes.ok) {
      sendJson(res, 502, {
        ok: false,
        error: "notion request failed",
        status: notionRes.status,
        notion: data,
      });
      return;
    }

    sendJson(res, 200, {
      ok: true,
      id: data.id || null,
      url: data.url || null,
      blocks: children.length,
    });
  } catch (e) {
    sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
};

// 테스트용으로 순수 함수도 내보낸다 (Vercel 동작에는 영향 없음).
module.exports.buildReportBlocks = buildReportBlocks;
module.exports.DEFAULT_DATABASE_ID = DEFAULT_DATABASE_ID;
