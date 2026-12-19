/* assets/cms-font.js — สำเนาของ CMS js/font-standard.js (ระบบออเดอร์ · หน้าพนักงาน Web Admin Portal + Live Orders เท่านั้น)
 * ตัวอักษรชุดเดียวกับหลังร้าน (เจ้าของร้าน 19 ธ.ค. 2569): ตัวอักษรที่เขียนตายตัวทั่วไฟล์ (IBM Plex Sans Thai ฯลฯ) → var(--cms-font) · Prompt → var(--cms-display)
 * หน้าลูกค้าใน LINE ไม่โหลดไฟล์นี้ (หน้าตาแบรนด์ของลูกค้าคงเดิม) · ต้นฉบับ: CMS (19 ธ.ค. 2569 · เจ้าของร้าน "font เดียวกันทุกหน้าจอ")
 * มาตรฐาน = เนื้อหา Anuphan · หัวข้อ/ตัวเลขใหญ่ Prompt (= หน้าตาแบบ B ที่ร้านใช้) ทุกหน้า ทุกธีม ทุกเครื่อง
 *   1) ตั้ง --font / --display ทุกหน้า ตั้งแต่ก่อนเข้าระบบ (เครื่องใหม่ที่ยังไม่เคยเข้า = Anuphan + Prompt ไม่ใช่ IBM Plex ของค่าเริ่มเดิม)
 *   2) ตัวอักษรที่เขียนตายตัวในไฟล์ CSS / style ของหน้า (IBM Plex Sans Thai · system-ui · Sarabun · Inter ฯลฯ) → var(--font) · Prompt → var(--display)
 *      ทำผ่าน CSSOM ตอนโหลด + เมื่อมี style/ไฟล์ใหม่ + style ในแท็กที่สร้างทีหลัง — ไม่แก้ไฟล์เดิมทีละไฟล์
 *   ไม่แตะ: ไอคอน/ตัวเลขแบบ monospace · @font-face · เอกสารพิมพ์ที่เปิดหน้าต่างใหม่ (ใช้ตัวอักษรของเอกสารเอง)
 * โหลดใน <head> ของทุกหน้า html (ชุดทดสอบ tests/web/font_standard_test.py ตรวจ) · ระบบออเดอร์ (Line-Order) ใช้ assets/cms-font.js แบบเดียวกัน */
(function () {
  'use strict';
  if (window.FONT_STANDARD) return;   // (ชื่อเดียวกับ CMS)
  const B = { font: '"Anuphan","IBM Plex Sans Thai","Leelawadee UI","Noto Sans Thai",sans-serif', display: '"Prompt","Anuphan","Leelawadee UI",sans-serif', body: 'Anuphan', head: 'Prompt' };
  const FALL = '"Leelawadee UI","Noto Sans Thai",sans-serif';
  /** ตัวอักษรมาตรฐานชุดเดียว (ร้านใช้หน้าตาแบบ B) — ไม่ขึ้นกับค่าเริ่มของธีมในเครื่อง (เครื่องใหม่เคยได้ IBM Plex) · เปลี่ยนตัวอักษรทั้งระบบ = แก้ B ที่นี่ + assets/cms-font.css ของระบบออเดอร์ */
  function pick() { return B; }
  let S = pick();
  // 1) ตัวแปรตัวอักษร (:root:root ชนะค่าเริ่มของ app.css / theme.js · แบบ B ของ theme-b.css ใช้ค่าเดียวกันอยู่แล้ว)
  const st = document.createElement('style'); st.id = 'font-standard';
  st.textContent = `:root:root:root{--cms-font:${S.font};--cms-display:${S.display}}body{font-family:var(--cms-font)}`;
  (document.head || document.documentElement).appendChild(st);
  // โหลดไฟล์ตัวอักษร (ถ้าหน้ายังไม่ได้โหลด)
  const GF = { Anuphan: 'Anuphan:wght@400;500;600;700', Prompt: 'Prompt:wght@400;500;600;700', 'IBM Plex Sans Thai': 'IBM+Plex+Sans+Thai:wght@400;500;600;700', Sarabun: 'Sarabun:wght@400;500;600;700', Kanit: 'Kanit:wght@400;500;600;700', 'Noto Sans Thai': 'Noto+Sans+Thai:wght@400;500;600;700' };
  const fams = [S.body, S.head].filter((f, i, a) => GF[f] && a.indexOf(f) === i);
  if (fams.length && !document.getElementById('font-standard-gf')) {
    const l = document.createElement('link'); l.id = 'font-standard-gf'; l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?' + fams.map(f => 'family=' + GF[f]).join('&') + '&display=swap';
    (document.head || document.documentElement).appendChild(l);
  }

  // 2) ตัวอักษรที่เขียนตายตัว → ตามมาตรฐาน
  const BODY = /^(ibm plex sans thai|sarabun|system-ui|-apple-system|blinkmacsystemfont|inter|segoe ui|kanit|noto sans thai|leelawadee ui|tahoma|arial|helvetica|helvetica neue|anuphan|sans-serif)$/i;
  const DISP = /^prompt$/i;
  const first = f => String(f || '').split(',')[0].trim().replace(/^["']|["']$/g, '');
  function to(f) {
    if (!f) return null;
    if (/var\(/.test(f)) {   // var(--fm-font, 'IBM Plex Sans Thai', …) ของโมดูลอื่น → ดูค่าสำรอง · var(--font)/var(--display) ไม่แตะ
      const m = /^var\(\s*--(?!cms-font\s*[,)]|cms-display\s*[,)])[\w-]+\s*,\s*([^()]+)\)$/.exec(f.trim());
      if (!m) return null; f = m[1];
    }
    const a = first(f);
    return DISP.test(a) ? 'var(--cms-display)' : BODY.test(a) ? 'var(--cms-font)' : null;
  }
  function set(sd, n, v) { if (v && sd.getPropertyValue(n).trim() !== v) sd.setProperty(n, v, sd.getPropertyPriority(n)); }
  function fixStyle(sd) {
    set(sd, 'font-family', to(sd.getPropertyValue('font-family')));
    // ตัวแปรตัวอักษร: --font / --display (ธีมเก่า · Finance ตั้งในแท็กเอง) = ค่ามาตรฐาน · ตัวแปรของโมดูลอื่น (เช่น --fm-font) = var(--font)
    for (let i = 0; i < sd.length; i++) {
      const n = sd[i];
      if (n.charCodeAt(0) !== 45 || !/font|display|head/i.test(n)) continue;
      const raw = sd.getPropertyValue(n).trim();
      if (n === '--cms-font' || n === '--cms-display') { const a = first(raw); if (/var\(/.test(raw) || !(BODY.test(a) || DISP.test(a))) continue; set(sd, n, n === '--cms-font' ? S.font : S.display); continue; }
      set(sd, n, to(raw));
    }
  }
  function walk(rules) {
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (r.type === 5) continue;   // @font-face
      if (r.style) fixStyle(r.style);
      if (r.cssRules) walk(r.cssRules);
    }
  }
  const done = new WeakSet();
  function sheets() {
    for (const s of Array.from(document.styleSheets)) {
      if (s.ownerNode && s.ownerNode.id === 'font-standard') continue;   // ของตัวเอง
      let rules; try { rules = s.cssRules; } catch (e) { continue; }   // ไฟล์จากโดเมนอื่น (Google Fonts) อ่านไม่ได้ = ข้าม
      if (!rules || (done.has(s) && s.ownerNode && s.ownerNode.tagName === 'LINK')) continue;
      walk(rules); if (s.ownerNode && s.ownerNode.tagName === 'LINK') done.add(s);
    }
  }
  function inline(root) {
    const list = root.querySelectorAll ? root.querySelectorAll('[style*="font"]') : [];
    if (root.style) fixStyle(root.style);
    list.forEach(el => fixStyle(el.style));
  }
  let queued = false;
  const run = () => { queued = false; try { sheets(); inline(document.body || document.documentElement); } catch (e) { /* ไม่ให้หน้าเสีย */ } };
  const later = () => { if (!queued) { queued = true; (window.requestAnimationFrame || setTimeout)(run); } };
  new MutationObserver(ms => {
    for (const m of ms) {
      if (m.type === 'attributes') { if (m.target.style) fixStyle(m.target.style); continue; }
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'STYLE') later();
        else if (n.tagName === 'LINK' && /stylesheet/i.test(n.rel)) n.addEventListener('load', later, { once: true });
        else if (n.style && (n.getAttribute('style') || '').includes('font') || n.querySelector && n.querySelector('[style*="font"]')) inline(n);
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
  document.addEventListener('DOMContentLoaded', run);
  window.addEventListener('load', run);
  window.FONT_STANDARD = { font: S.font, display: S.display, run, to };
})();
