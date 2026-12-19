# ตัวอักษรหน้าพนักงานของระบบออเดอร์ = หลังร้าน CMS (19 ธ.ค. 2569 · เจ้าของร้าน)
# รัน: python3 -m http.server 8771 ที่ root repo แล้ว python3 tests/cms_font_test.py
import re
from playwright.sync_api import sync_playwright
R = []
def ok(n, c, x=''): R.append(bool(c)); print(('✓ ' if c else '✗ ') + n, '' if c else x)
css = open('assets/cms-font.css', encoding='utf-8').read()
ok('ค่าเดียวกับหลังร้านแบบ B (Anuphan + หัวข้อ Prompt)', '--cms-font:"Anuphan","IBM Plex Sans Thai"' in css and '--cms-display:"Prompt","Anuphan"' in css)
for p in ('index.html', 'orders.html'):
    s = open(p, encoding='utf-8').read()
    links = re.findall(r'<link[^>]+stylesheet[^>]*>', s)
    ok(f'{p}: โหลด Anuphan + cms-font.css เป็นไฟล์ตกแต่งสุดท้าย', 'family=Anuphan' in s and links and 'cms-font.css' in links[-1], links[-2:])
for p in ('index.html', 'orders.html'):
    ok(f'{p}: โหลด assets/cms-font.js ต่อจาก cms-font.css', re.search(r'cms-font\.css\?v=[\d.]+">\s*<script src="\./assets/cms-font\.js\?v=', open(p, encoding='utf-8').read()))
for p in ('cafe-amazon-liff-index.html', 'web-order.html', 'track-order.html'):
    ok(f'{p} (หน้าลูกค้า) ไม่โหลด — คงหน้าตาแบรนด์', 'cms-font' not in open(p, encoding='utf-8').read())
with sync_playwright() as pw:
    b = pw.chromium.launch(); c = b.new_context(); c.route('**/*.supabase.co/**', lambda r: r.abort()); c.route('**/unpkg.com/**', lambda r: r.abort()); c.route('**/cdn.jsdelivr.net/**', lambda r: r.abort())
    for p in ('index.html', 'orders.html'):
        pg = c.new_page(); pg.goto('http://localhost:8771/' + p); pg.wait_for_timeout(1200)
        body = pg.evaluate("getComputedStyle(document.body).fontFamily")
        inp = pg.evaluate("(()=>{const i=document.createElement('input');document.body.appendChild(i);return getComputedStyle(i).fontFamily})()")
        h = pg.evaluate("(()=>{const e=document.querySelector('.top-title,h1,h2,h3');return e?getComputedStyle(e).fontFamily:'Prompt'})()")
        ok(f'{p}: เนื้อหา + ช่องกรอก = Anuphan · หัวข้อยังเป็น Prompt', body.startswith('Anuphan') and inp.startswith('Anuphan') and h.startswith('Prompt') or h.startswith('"Prompt"'), (body, inp, h))
        fonts = pg.evaluate("""() => { const m = {}; document.querySelectorAll('body *').forEach(el => { if (!el.offsetParent) return;
          if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return;
          const f = getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '').trim(); if (/mono|menlo|consolas/i.test(f)) return; m[f] = (m[f] || 0) + 1; }); return m; }""")
        ok(f'{p}: ตัวหนังสือทุกจุดบนจอ = Anuphan / Prompt (ไม่เหลือ IBM Plex ที่เขียนตายตัวในไฟล์ตกแต่ง)', fonts and set(fonts) <= {'Anuphan', 'Prompt'}, fonts)
        pg.close()
    b.close()
print(f'ผ่าน {sum(R)} / {len(R)}')
raise SystemExit(0 if all(R) else 1)
