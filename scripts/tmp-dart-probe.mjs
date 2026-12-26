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

const FIN = /은행|증권|보험|카드|캐피탈|금융|생명|화재|해상|신한지주/;
const slim = (x) => x.replace(/<(\/?)(TABLE|TR|TD|TE|TH|TU|TITLE|P)\b([^>]*)>/gi, (m, c, n, a) => `<${c}${n}${c ? "" : [...a.matchAll(/\b(ACODE|ACONTEXT|ROWSPAN|COLSPAN)="([^"]*)"/gi)].filter((k) => !(/SPAN/i.test(k[1]) && k[2] === "1")).map((k) => ` ${k[1]}="${k[2]}"`).join("")}>`).replace(/<\/?(SPAN|COLGROUP|COL|TBODY|THEAD|TABLE-GROUP|PGBRK|A)\b[^>]*>/gi, "").replace(/\s+/g, " ");
const todo = [...T.kospi, ...T.kosdaq].map((t) => ({ t, c: by.get(t.t) })).filter((x) => x.c && x.t.k !== "fin" && !FIN.test(x.c.name));
async function one({ t, c }) {
  const o = { t: t.t, n: c.name }, T0 = Date.now();
  try {
    for (const fs_div of ["CFS", "OFS"]) {
      const j = JSON.parse((await get("fnlttSinglAcntAll.json", { corp_code: c.code, bsns_year: "2025", reprt_code: "11011", fs_div }))?.toString() || "{}");
      if (!j.list?.length) continue;
      o.fsd = fs_div; o.rcept = j.list[0].rcept_no;
      o.fs = j.list.filter((x) => x.sj_div === "BS" || (/IS|CF/.test(x.sj_div) && /이자|금융|상각/.test(x.account_nm))).map((x) => [x.sj_div, x.account_id, x.account_nm, x.thstrm_amount].join("|"));
      break;
    }
    const d = await get("document.xml", { rcept_no: o.rcept }, 400000);
    const es = d && d.length > 4 && d.readUInt32LE(0) === 0x04034b50 ? entries(d) : [];
    if (!es.length) o.docHead = d?.subarray(0, 250).toString("utf8");
    o.files = es.map((x) => x.name); o.mb = d ? +(d.length / 1e6).toFixed(1) : null;
    const main = es.find((x) => x.name === `${o.rcept}.xml`) || es[0];
    if (main) {
      const s = dec(main.read()); o.docLen = s.length;
      const marks = [...s.matchAll(/<TITLE[^>]*>([\s\S]*?)<\/TITLE>/gi)].map((m) => [m.index, xmlText(m[1]).slice(0, 80)]);
      o.titles = marks.map((m) => m[1]).slice(0, 400);
      o.tb = []; let size = 0;
      for (const m of s.matchAll(/<TABLE\b[\s\S]*?<\/TABLE>/gi)) {
        if (m[0].length > 400000) continue;
        const sec = marks.filter((k) => k[0] < m.index).at(-1)?.[1] || "", x = slim(m[0]);
        const lab = /(?:감가상각비?|무형자산\s*상각비?|상각비|이자비용|이자의 지급)[^<]{0,30}</.test(x.replace(/누계액/g, ""));
        const debt = /차입|사채|금융부채/.test(sec) && /차입금|사채/.test(x);
        if (!(lab || debt) || x.length > 60000 || size > 1500000) continue;
        const pre = slim(s.slice(Math.max(0, m.index - 3000), m.index)).slice(-700);
        o.tb.push([m.index, sec, pre, x]); size += x.length;
      }
    }
  } catch (e) { o.err = String(e.stack || e).slice(0, 300); }
  o.sec = Math.round((Date.now() - T0) / 1000);
  const z = zlib.gzipSync(Buffer.from(JSON.stringify(o)), { level: 9 }).toString("base64");
  for (let i = 0; i < z.length; i += 30000) console.log(`@@${o.t}:${i / 30000}:${z.slice(i, i + 30000)}`);
}
let qi = 0;
await Promise.all([1, 2, 3].map(async () => { while (qi < todo.length) await one(todo[qi++]); }));
console.log("CALLS", calls);
