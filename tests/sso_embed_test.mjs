// เข้าจากหลังร้าน (CMS) ในกรอบ Live Orders — node tests/sso_embed_test.mjs
// บั๊ก 12 ธ.ค. 2569: กรอบโหลดซ้ำ → หลักฐาน SSO ใช้ครั้งเดียวหายไปแล้ว → ขึ้น "เข้าสู่ระบบผ่าน Staff Portal"
//   และปุ่ม "ไปที่ Staff Portal" เปิดหลังร้านซ้อนในกรอบของหลังร้าน
import { readFileSync } from 'node:fs';
const F = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const R = []; const ok = (n, c) => { R.push(!!c); console.log((c ? '✓ ' : '✗ ') + n); };
const po = F('assets/portal-only.js'), od = F('orders.html'), sso = F('assets/sso.js');
ok('ปุ่ม "ไปที่ Staff Portal" เปิดเต็มหน้าต่าง (target=_top) ไม่ซ้อนในกรอบ', /id="portal-go"[^>]*target="_top"/.test(po.replace(/' \+ PORTAL \+ '/g, 'X')));
ok('Owner/Admin: ผ่านด้วยหลักฐานใหม่ หรือแท็บนี้เคยเข้าจากหลังร้านแล้ว (บัญชีเดียวกัน)', /sessionStorage\.getItem\('ca_cms_sso_tab_uid'\)===session\.user\.id/.test(od) && /hasFreshCmsSso\(\)\|\|tabOk/.test(od));
ok('ผ่านแล้ว: ลบหลักฐานใช้ครั้งเดียว + จำแท็บนี้', /sessionStorage\.removeItem\(CMS_SSO_VERIFIED_KEY\);sessionStorage\.setItem\('ca_cms_sso_tab_uid',session\.user\.id\)/.test(od));
ok('ออกจากระบบ: ล้างการจำแท็บ', /async function logout\(\)\{try\{sessionStorage\.removeItem\('ca_cms_sso_tab_uid'\)/.test(od));
ok('แท็บใหม่ที่เปิด URL ตรง ยังเข้าไม่ได้ (เก็บใน sessionStorage ไม่ใช่ localStorage)', !/localStorage\.\w+\('ca_cms_sso_tab_uid'/.test(od));
ok('sso.js ยังตั้งหลักฐานแบบเดิม (ไม่เปลี่ยนคีย์)', /sessionStorage\.setItem\('ca_cms_sso_verified_at'/.test(sso));
console.log(`ผ่าน ${R.filter(Boolean).length} / ${R.length}`);
if (!R.every(Boolean)) process.exit(1);
