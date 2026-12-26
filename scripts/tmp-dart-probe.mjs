// 임시 점검 (머지 전에 지운다)
import { readFile } from "node:fs/promises";
import zlib from "node:zlib";
import { xmlText } from "./joker-biz.mjs";
const KEY = process.env.DART_API_KEY?.trim(), OUT = process.argv[2], B = "https://opendart.fss.or.kr/api/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let calls = 0;
async function get(p, q, ms = 180000) {
  for (let a = 0; a < 2; a++) {
    calls++;
    try { const r = await fetch(`${B}${p}?${new URLSearchParams({ crtfc_key: KEY, ...q })}`, { signal: AbortSignal.timeout(ms) }); const b = Buffer.from(await r.arrayBuffer()); await sleep(300); return b; }
    catch (e) { console.log("ERR", p, e.message); await sleep(5000); }
  }
  return null;
}
function entries(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) return [];
  const out = []; let off = buf.readUInt32LE(e + 16);
  for (let i = 0; i < buf.readUInt16LE(e + 10); i++) {
    const m = buf.readUInt16LE(off + 10), cs = buf.readUInt32LE(off + 20), nl = buf.readUInt16LE(off + 28), xl = buf.readUInt16LE(off + 30), cl = buf.readUInt16LE(off + 32), lo = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nl).toString("latin1");
    const st = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28), d = buf.subarray(st, st + cs);
    out.push({ name, read: () => (m === 0 ? d : zlib.inflateRawSync(d)) }); off += 46 + nl + xl + cl;
  }
  return out;
}
const dec = (raw) => (/euc-kr|ks_c_5601/i.test(raw.subarray(0, 200).toString("latin1")) ? new TextDecoder("euc-kr").decode(raw) : raw.toString("utf8"));
const corps = JSON.parse(await readFile(`${OUT}/corp-code.json`, "utf8")).corps, by = new Map(corps.map((c) => [c.stock, c]));
const T = JSON.parse(await readFile("scripts/kr-topcap.json", "utf8"));
for (const t of [...T.kospi, ...T.kosdaq]) {
  const c = by.get(t.t); if (!c) { console.log("NOCORP", t.t); continue; }
  const o = { t: t.t, n: c.name };
  try {
    const j = JSON.parse((await get("fnlttSinglAcntAll.json", { corp_code: c.code, bsns_year: "2025", reprt_code: "11011", fs_div: "CFS" }))?.toString() || "{}");
    o.st = j.status; o.rcept = j.list?.[0]?.rcept_no;
    o.fs = (j.list || []).filter((x) => (x.sj_div === "BS" && /차입|사채|부채|금융|리스|예금|현금/.test(x.account_nm)) || (/IS|CF/.test(x.sj_div) && /이자|금융|상각/.test(x.account_nm))).map((x) => [x.sj_div, x.account_id, x.account_nm, x.thstrm_amount, x.account_detail].join("|"));
    const l = JSON.parse((await get("list.json", { corp_code: c.code, bgn_de: "20260101", pblntf_detail_ty: "A001", page_count: "20" }))?.toString() || "{}");
    o.list = (l.list || []).map((x) => `${x.rcept_no} ${x.report_nm} ${x.rcept_dt}`);
    const rc = o.rcept || (l.list || []).find((x) => /사업보고서/.test(x.report_nm))?.rcept_no;
    if (rc) {
      const xb = await get("fnlttXbrl.xml", { rcept_no: rc, reprt_code: "11011" });
      const f = xb && entries(xb).find((x) => /\.xbrl$/i.test(x.name));
      if (f) {
        const x = f.read().toString("utf8"); o.xbLen = x.length;
        const ctx = {};
        for (const m of x.matchAll(/<(?:\w+:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?context>/g)) ctx[m[1]] = [[...m[2].matchAll(/<(?:\w+:)?(?:startDate|endDate|instant)>([^<]+)/g)].map((d) => d[1]).join("~"), [...m[2].matchAll(/dimension="([^"]+)"[^>]*>([^<]+)</g)].map((d) => `${d[1].split(":").pop()}=${d[2].split(":").pop()}`).join(";")];
        o.xb = [];
        for (const m of x.matchAll(/<([\w-]+:[\w.-]*(?:Depreciation|Amorti[sz]ation|InterestExpense|Borrowings|Bonds|Debenture)[\w.-]*)\b[^>]*contextRef="([^"]+)"[^>]*>([^<]*)</g)) {
          const k = ctx[m[2]] || ["?", m[2]];
          if (!/2025-12-31$/.test(k[0]) || k[1].split(";").length > 2) continue;
          o.xb.push(`${m[1]}|${k[0]}|${k[1]}|${m[3]}`);
        }
      } else o.xbHead = xb?.subarray(0, 200).toString("utf8");
      const d = await get("document.xml", { rcept_no: rc });
      const es = d && d.readUInt32LE(0) === 0x04034b50 ? entries(d) : [];
      o.files = es.map((x) => x.name);
      const main = es.find((x) => x.name === `${rc}.xml`) || es[0];
      if (main) {
        const s = dec(main.read()); o.docLen = s.length; o.rows = [];
        const marks = [...s.matchAll(/<TITLE[^>]*>([\s\S]*?)<\/TITLE>/gi)].map((m) => [m.index, xmlText(m[1]).slice(0, 60)]);
        let last = 0, first = 1;
        for (const m of s.matchAll(/<TR\b[^>]*>([\s\S]*?)<\/TR>/gi)) {
          const tx = xmlText(m[1]).replace(/\s*\|\s*/g, "|").replace(/\s+/g, " ").slice(0, 260);
          if (!/감가상각|상각비|이자비용/.test(tx.slice(0, 80))) continue;
          const tb = s.lastIndexOf("<TABLE", m.index), sec = marks.filter((k) => k[0] < m.index).at(-1)?.[1];
          if (tb !== last) { last = tb; o.rows.push(`## ${sec} @${m.index} :: ${xmlText(s.slice(Math.max(0, tb - 900), tb)).replace(/\s+/g, " ").slice(-160)} :: HEAD ${xmlText(s.slice(tb, Math.min(tb + 2500, m.index))).replace(/\s+/g, " ").slice(0, 200)}`); }
          o.rows.push(tx); if (first) { first = 0; o.raw = m[0].slice(0, 1200); }
          if (o.rows.length > 160) break;
        }
      } else o.docHead = d?.subarray(0, 250).toString("utf8");
    }
  } catch (e) { o.err = String(e.stack || e).slice(0, 300); }
  const z = zlib.gzipSync(Buffer.from(JSON.stringify(o)), { level: 9 }).toString("base64");
  for (let i = 0; i < z.length; i += 6000) console.log(`@@${o.t}:${i / 6000}:${z.slice(i, i + 6000)}`);
}
console.log("CALLS", calls);
