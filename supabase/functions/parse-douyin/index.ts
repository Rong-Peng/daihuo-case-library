// Written by gpt-6-luna-max via Arena 2026-12-22; xy saved it with two small fixes:
// normalizeDate returns YYYY-MM-DD (cases.date is a date column), headline/title order.
type JsonRecord = Record<string, unknown>;
type UpstreamResponse = { status: number; body: unknown };
const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-supabase-api-version, x-admin-token",
  "Access-Control-Max-Age": "86400",
};
class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = "HttpError"; }
}
function isRecord(v: unknown): v is JsonRecord { return typeof v === "object" && v !== null && !Array.isArray(v); }
function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body) ?? "{}", { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8", ...extra } });
}
function requiredEnv(name: string): string {
  const v = Deno.env.get(name)?.trim();
  if (!v) throw new HttpError(500, `Missing server configuration: ${name}`);
  return v;
}
function scalarText(v: unknown): string | null {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}
function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) { const n = Number(v.trim()); return Number.isFinite(n) ? n : null; }
  return null;
}
const count = (v: unknown) => toNum(v) ?? 0;
function normalizeDate(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    const d = new Date(Math.abs(v) < 1e12 ? v * 1000 : v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  if (typeof v === "string" && v.trim()) {
    const t = v.trim();
    if (/^\d{10}$|^\d{13}$/.test(t)) return normalizeDate(Number(t));
    return t.slice(0, 10);
  }
  return null;
}
function collectRecords(value: unknown): JsonRecord[] {
  const out: JsonRecord[] = []; const seen = new Set<object>();
  const visit = (item: unknown, depth: number): void => {
    if (depth > 6 || item === null || typeof item !== "object") return;
    if (Array.isArray(item)) { for (const c of item.slice(0, 50)) visit(c, depth + 1); return; }
    if (seen.has(item)) return; seen.add(item);
    const r = item as JsonRecord; out.push(r);
    for (const k of ["data", "run", "result", "output", "usage", "metadata"]) visit(r[k], depth + 1);
  };
  visit(value, 0); return out;
}
function errMsg(value: unknown): string {
  if (typeof value === "string") return value.trim().slice(0, 800);
  for (const r of collectRecords(value)) {
    for (const k of ["message", "error_description", "detail", "error", "hint"]) {
      const c = r[k];
      if (typeof c === "string" && c.trim()) return c.trim().slice(0, 800);
      if (isRecord(c) && typeof c.message === "string") return c.message.slice(0, 800);
    }
  }
  return "";
}
async function requestJson(url: string, init: RequestInit, label: string, timeoutMs = 20000): Promise<UpstreamResponse> {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    const raw = await res.text(); let body: unknown = null;
    if (raw.trim()) { try { body = JSON.parse(raw); } catch { body = raw; } }
    if (!res.ok) throw new HttpError(502, `${label} HTTP ${res.status}${errMsg(body) ? ": " + errMsg(body) : ""}`);
    return { status: res.status, body };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(ctl.signal.aborted ? 504 : 502, ctl.signal.aborted ? `${label} timed out` : `Could not reach ${label}`);
  } finally { clearTimeout(timer); }
}
function extractVideo(value: unknown): JsonRecord | null {
  for (const r of collectRecords(value)) {
    const res = isRecord(r.output) && "results" in r.output ? r.output.results : ("results" in r ? r.results : undefined);
    if (res !== undefined) {
      const items = Array.isArray(res) ? res : [res];
      for (const i of items) if (isRecord(i)) return i;
      return null;
    }
  }
  return null;
}
function extractRunId(v: unknown): string | null {
  for (const r of collectRecords(v)) { const id = scalarText(r.runId) ?? scalarText(r.run_id); if (id) return id; }
  return null;
}
function extractStatus(v: unknown): string | null {
  for (const r of collectRecords(v)) if (typeof r.status === "string" && r.status.trim()) return r.status.trim().toUpperCase();
  return null;
}
function extractCost(v: unknown): number | null {
  for (const r of collectRecords(v)) for (const k of ["cost", "totalCost", "total_cost"]) { const c = toNum(r[k]); if (c !== null) return c; }
  return null;
}
function pickText(...vs: unknown[]): string | null {
  for (const v of vs) if (typeof v === "string" && v.trim()) return v.trim();
  return null;
}
async function waitForRun(runId: string, key: string, cost: number | null) {
  const deadline = Date.now() + 120000; let last: string | null = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await requestJson(`https://api.monid.ai/v1/runs/${encodeURIComponent(runId)}`,
      { method: "GET", headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } }, "Monid");
    const st = extractStatus(res.body); if (st) last = st;
    const c = extractCost(res.body); if (c !== null) cost = c;
    if (["FAILED", "ERROR", "CANCELLED", "CANCELED", "EXPIRED"].includes(st ?? "")) throw new HttpError(502, `Monid run failed (${st})`);
    if (st === "COMPLETED") {
      const video = extractVideo(res.body);
      if (!video) throw new HttpError(502, "Monid completed without output.results");
      return { video, cost };
    }
  }
  throw new HttpError(504, `Timed out waiting for Monid run (last: ${last})`);
}
function buildCase(video: JsonRecord, inputUrl: string, category: string, kind: string): JsonRecord {
  const id = scalarText(video.id);
  if (!id) throw new HttpError(502, "Monid output missing id");
  const music = isRecord(video.music) ? video.music : null;
  return {
    id, category, kind,
    headline: pickText(video.title, video.text) ?? "",
    channel: pickText(video.author_name) ?? "",
    title: pickText(video.text, video.description, video.title) ?? "",
    url: pickText(video.url) ?? inputUrl,
    date: normalizeDate(video.posted_at),
    duration: toNum(music?.duration_sec) ?? toNum(video.duration_sec) ?? toNum(video.duration_seconds),
    views: count(video.view_count ?? video.views ?? video.play_count),
    likes: count(video.like_count ?? video.likes),
    comments: count(video.comment_count ?? video.comments),
    collects: count(video.collect_count ?? video.collects),
    shares: count(video.share_count ?? video.shares),
    thumb: pickText(video.cover_image_url, video.cover_url),
    source: "user",
  };
}
const hits = new Map<string, number[]>();
Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST, OPTIONS" });
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((x) => now - x < 60000);
  if (arr.length >= 10) return jsonResponse({ error: "太频繁了，稍后再试" }, 429);
  arr.push(now); hits.set(ip, arr);
  try {
    let body: unknown;
    try { body = await request.json(); } catch { throw new HttpError(400, "Body must be JSON"); }
    if (!isRecord(body)) throw new HttpError(400, "Body must be a JSON object");
    const inputUrl = typeof body.url === "string" ? body.url.trim() : "";
    const category = typeof body.category === "string" ? body.category.trim() : "";
    const kind = typeof body.kind === "string" ? body.kind.trim() : "";
    if (!inputUrl || !category || !kind) throw new HttpError(400, "url, category, kind are required");
    const platform = /douyin\.com|iesdouyin\.com/.test(inputUrl) ? "douyin"
      : /xiaohongshu\.com|xhslink\.com/.test(inputUrl) ? "xiaohongshu"
      : /weixin\.qq\.com\/sph\//.test(inputUrl) ? "wechat" : null;
    if (!platform) throw new HttpError(400, "只接受抖音/小红书/视频号链接");
    if (category.length > 20 || kind.length > 20) throw new HttpError(400, "行业/拍法太长");
    const authHeader = request.headers.get("authorization") ?? "";
    const supabaseUrl0 = requiredEnv("SUPABASE_URL").replace(/\/+$/, "");
    const userRes = await fetch(`${supabaseUrl0}/auth/v1/user`, { headers: { apikey: requiredEnv("SUPABASE_ANON_KEY"), Authorization: authHeader } });
    if (!userRes.ok) throw new HttpError(401, "请先登录");
    const authUser = await userRes.json().catch(() => ({}));
    if (authUser?.email !== "xy-mailbox@atomicmail.ai") throw new HttpError(403, "这个账号不能入库");
    const monidKey = requiredEnv("MONID_API_KEY");
    const supabaseUrl = requiredEnv("SUPABASE_URL").replace(/\/+$/, "");
    const serviceRoleKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    const initial = await requestJson("https://api.monid.ai/v1/run", {
      method: "POST",
      headers: { Authorization: `Bearer ${monidKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(platform === "douyin"
        ? { provider: "everyinfra", endpoint: "/douyin/video", input: { body: { url: inputUrl } }, maxCost: 0.02 }
        : platform === "xiaohongshu"
        ? { provider: "everyinfra", endpoint: "/xiaohongshu/note", input: { body: { url: inputUrl } }, maxCost: 0.02 }
        : { provider: "everyinfra", endpoint: "/wechat_channels/video", input: { body: { object_id: inputUrl } }, maxCost: 0.02 }),
    }, "Monid", 30000);
    let video = extractVideo(initial.body);
    let cost = extractCost(initial.body);
    const runId = extractRunId(initial.body);
    if (initial.status === 202 || (!video && runId)) {
      if (!runId) throw new HttpError(502, "Monid 202 without runId");
      ({ video, cost } = await waitForRun(runId, monidKey, cost));
    }
    if (!video) throw new HttpError(502, "Monid response missing output.results");
    const caseRow = buildCase(video, inputUrl, category, kind);
    const saved = await requestJson(`${supabaseUrl}/rest/v1/cases?on_conflict=id`, {
      method: "POST",
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(caseRow),
    }, "Supabase", 30000);
    const savedCase = Array.isArray(saved.body) && isRecord(saved.body[0]) ? saved.body[0] : caseRow;
    return jsonResponse({ case: savedCase, cost });
  } catch (e) {
    console.error("parse-douyin failed:", e);
    return jsonResponse({ error: e instanceof HttpError ? e.message : "Internal server error" }, e instanceof HttpError ? e.status : 500);
  }
});
