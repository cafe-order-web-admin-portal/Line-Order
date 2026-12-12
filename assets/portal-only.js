/* เข้าได้ทางหลังร้าน (Staff Portal / CMS) อย่างเดียว — ปิดช่องอีเมล + รหัสผ่านของหน้านี้ (11 ธ.ค. 2569 · เจ้าของร้านสั่ง)
 * หน้า index.html (Web Admin Portal) และ orders.html (Live Orders) แสดงปุ่ม "ไปที่ Staff Portal" แทนฟอร์มเข้าระบบ
 * เข้าได้ทางเดียว: หลังร้าน › เมนู Order System → ตั๋ว SSO (assets/sso.js) — ห้ามเอา sso.js ออก
 * บัญชีจากหลังร้านไม่มีรหัสผ่านที่ใครรู้อยู่แล้ว · บัญชีที่ล็อกอินค้างไว้ใช้ต่อได้จนกดออกจากระบบ */
(function () {
  var PORTAL = 'https://centralized-store-management-system.github.io/CMS/';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  function body(msg) {
    return '<h2 style="margin:0 0 6px">เข้าสู่ระบบผ่าน Staff Portal</h2>'
      + '<p class="sub" style="margin:0 0 16px">ระบบนี้เปิดจากหลังร้านเท่านั้น — เข้า Staff Portal แล้วกดเมนู <b>Order System</b> ระบบจะพาเข้ามาให้เอง ไม่ต้องใส่รหัสผ่าน</p>'
      + (msg ? '<p class="err" id="login-error" style="display:block">' + esc(msg) + '</p>' : '<p class="err" id="login-error"></p>')
      + '<a class="btn primary block" id="portal-go" href="' + PORTAL + '" target="_top" rel="noopener" style="display:block;text-align:center;text-decoration:none">ไปที่ Staff Portal</a>';   // _top: เปิดในกรอบของหลังร้านแล้วไม่ซ้อนหลังร้านในหลังร้าน (12 ธ.ค. 2569)
  }
  window.CAFE_PORTAL_ONLY = { url: PORTAL, body: body };
  // orders.html: แทนที่ฟอร์มใน #login-panel (โค้ดเดิมยังหา #login-error / #login-btn ได้ จึงคงไว้แบบซ่อน)
  function patchOrders() {
    var p = document.getElementById('login-panel');
    if (!p || p.dataset.portalOnly) return;
    p.dataset.portalOnly = '1';
    p.innerHTML = body('') + '<div hidden><input id="email"><input id="password"><button id="login-btn"></button></div>';
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', patchOrders) : patchOrders();
})();
