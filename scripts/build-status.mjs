#!/usr/bin/env node
// 데이터마다 마지막으로 갱신된 시각을 한 파일(status.json)에 모은다.
// 매일 아침 점검과 앱 화면(My Page '데이터 업데이트 시각')이 이 파일 하나만 읽으면 된다.
// status-data.yml 이 데이터 워크플로가 끝날 때마다, 그리고 1시간마다 실행해 `status` 브랜치에 올린다.
//
// 결과물 (출력 폴더 기준):
//   status.json {
//     updated,                       이 파일을 만든 시각
//     late: ["market", ...],         늦은 데이터 key 목록 (비어 있으면 모두 정상)
//     datasets: [{ key, name, branch, file, schedule, updated, ageMin, limitMin, late, workflow, lastRun }]
//   }
//   updated  데이터 파일 안의 갱신 시각 (없으면 브랜치 마지막 커밋 시각)
//   limitMin 이 시간(분)보다 오래되면 late=true. 평일만 도는 데이터는 주말·월요일에 한도를 늘린다.
//   lastRun  그 워크플로의 마지막 실행 { at, event, status, conclusion, lastSuccessAt } (GITHUB_TOKEN 이 있을 때만)
//
// 사용법: node scripts/build-status.mjs [출력폴더]

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const OUT_DIR = process.argv[2] || "status-out";
const REPO = process.env.GITHUB_REPOSITORY || "geniusbyun-kaka/app";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const H = 60; // 분

// weekday: 평일(미국 장 기준)만 도는 데이터. 한국시간 일·월요일에는 주말 공백을 감안해 한도를 늘린다.
const DATASETS = [
  { key: "market", name: "시세 (나스닥 선물·환율·코인)", branch: "data", file: "latest.json", field: "updated", schedule: "10분마다", limitMin: 60, workflow: "market-data.yml" },
  { key: "news", name: "CNBC 뉴스", branch: "news", file: "news.json", field: "updated", schedule: "하루 4번 (6·12·18·0시 무렵)", limitMin: 8 * H, workflow: "news-data.yml" },
  { key: "stockNews", name: "종목 뉴스 (My Page)", branch: "news", file: "stock-news.json", field: "updated", schedule: "하루 4번 (6·12·18·0시 무렵)", limitMin: 8 * H, workflow: "news-data.yml" },
  { key: "stocks", name: "종목 가격·매수 가격", branch: "stocks", file: "index.json", field: "updated", schedule: "평일 아침 (뉴욕 마감 후)", limitMin: 30 * H, weekday: true, workflow: "stocks-data.yml", issues: true },
  { key: "divQuality", name: "배당 품질", branch: "stocks", file: "div-quality.json", field: "updated", schedule: "평일 아침 (종목 가격과 함께)", limitMin: 30 * H, weekday: true, workflow: "stocks-data.yml" },
  { key: "usTopcap", name: "미국 시가총액 TOP 30", branch: "stocks", file: "us-topcap.json", field: "updated", schedule: "평일 아침 (종목 가격과 함께)", limitMin: 30 * H, weekday: true, workflow: "stocks-data.yml" },
  { key: "movers", name: "매일 주요 종목 뉴스", branch: "movers", file: "daily-movers.json", field: "publishAt", schedule: "화~토 아침", limitMin: 30 * H, weekday: true, workflow: "daily-movers.yml" },
  { key: "premarket", name: "개장 전 핵심 뉴스", branch: "premarket", file: "premarket.json", field: "updated", schedule: "평일 밤 (뉴욕 개장 30분 전)", limitMin: 30 * H, weekday: true, workflow: "premarket.yml" },
  { key: "filings", name: "레전드 13F·공시", branch: "filings", file: "events.json", field: "updated", schedule: "화~토 아침 (매수 알림 직전) · 매일 백업", limitMin: 30 * H, workflow: "filings-data.yml" },
  { key: "joker", name: "버핏 판정 시리즈", branch: "joker", file: "meta.json", field: "updated", schedule: "매주 토요일 아침", limitMin: 8 * 24 * H, workflow: "joker-picks.yml" },
  { key: "pushAlerts", name: "매수 알림 발송", branch: null, file: null, field: null, schedule: "화~토 아침 (뉴욕 마감 15분 뒤)", limitMin: 30 * H, weekday: true, workflow: "push-alerts.yml" },
];

const headers = { "User-Agent": "mopick-status", Accept: "application/vnd.github+json", ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) };

async function getJson(url, h = {}) {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: h, signal: AbortSignal.timeout(30000), cache: "no-store" });
      if (res.ok) return res.json();
      if (res.status === 404) return null;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  return null;
}

// 날짜만 있는 값("2026-12-05")은 한국시간 그날 0시로 본다
function toIso(v) {
  if (!v) return null;
  const s = String(v);
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00+09:00` : s);
  return isNaN(d) ? null : d.toISOString();
}

async function fileUpdated(ds) {
  const j = await getJson(`https://raw.githubusercontent.com/${REPO}/${ds.branch}/${ds.file}?t=${Date.now()}`);
  // 종목 스냅샷의 갱신 실패·거래 종료 목록 (2026-12-15): 화면 대신 관리자 전용 '데이터 업데이트 시각' 카드에 보여 준다
  const issues = ds.issues && j ? { failed: j.failed || [], ended: j.ended || [] } : undefined;
  const v = toIso(j?.[ds.field]);
  if (v) return { updated: v, issues };
  // 파일에 시각이 없으면 브랜치 마지막 커밋 시각
  const c = await getJson(`https://api.github.com/repos/${REPO}/commits/${ds.branch}`, headers);
  return { updated: toIso(c?.commit?.committer?.date), issues };
}

async function lastRun(workflow) {
  if (!TOKEN) return null;
  const base = `https://api.github.com/repos/${REPO}/actions/workflows/${workflow}/runs?per_page=1`;
  const [any, ok] = await Promise.all([getJson(base, headers), getJson(`${base}&status=success`, headers)]);
  const r = any?.workflow_runs?.[0], s = ok?.workflow_runs?.[0];
  if (!r) return null;
  return { at: r.run_started_at || r.created_at, event: r.event, status: r.status, conclusion: r.conclusion, lastSuccessAt: s ? s.run_started_at || s.created_at : null };
}

// 평일 데이터: 한국시간 일요일·월요일에는 금요일 밤(미국) 이후 공백이 있으므로 한도를 78시간으로
function limitFor(ds, now) {
  if (!ds.weekday) return ds.limitMin;
  const kstDay = new Date(now.getTime() + 9 * 3600e3).getUTCDay(); // 0=일 1=월
  return kstDay === 0 || kstDay === 1 ? Math.max(ds.limitMin, 78 * H) : ds.limitMin;
}

async function main() {
  const now = new Date();
  const datasets = [];
  for (const ds of DATASETS) {
    const run = await lastRun(ds.workflow);
    // 파일이 없는 항목(매수 알림)은 마지막 성공 실행 시각을 갱신 시각으로 본다
    const { updated, issues } = ds.branch ? await fileUpdated(ds) : { updated: run?.lastSuccessAt ?? null };
    const ageMin = updated ? Math.round((now - new Date(updated)) / 60000) : null;
    const limitMin = limitFor(ds, now);
    const late = ageMin == null || ageMin > limitMin;
    datasets.push({ key: ds.key, name: ds.name, branch: ds.branch, file: ds.file, schedule: ds.schedule, updated, ageMin, limitMin, late, workflow: ds.workflow, lastRun: run, ...(issues ? { issues } : {}) });
    console.log(`[status] ${late ? "늦음" : "정상"} ${ds.key}: ${updated ?? "알 수 없음"} (${ageMin ?? "?"}분 전, 한도 ${limitMin}분)`);
  }
  const out = { updated: now.toISOString(), late: datasets.filter((d) => d.late).map((d) => d.key), datasets };
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(path.join(OUT_DIR, "status.json"), JSON.stringify(out, null, 1));
  console.log(`[status] ${path.join(OUT_DIR, "status.json")} 저장 · 늦은 데이터 ${out.late.length}개`);
}

main().catch((err) => { console.error(err); process.exit(1); });
