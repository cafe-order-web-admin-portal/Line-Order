# HANDOFF — Line-Order Payment Operations

Updated: 2026-11-25 (รอบ 4 · Claude)

## ปิดฟอร์มอีเมล/รหัสผ่าน — เข้าผ่าน Staff Portal (หลังร้าน) อย่างเดียว (11 ธ.ค. 2569 · Claude Opus)
- `assets/portal-only.js` (โหลดใน index.html + orders.html ต่อจาก sso.js): หน้าเข้าระบบเหลือปุ่ม "ไปที่ Staff Portal" (`https://centralized-store-management-system.github.io/CMS/`) · `app.js` 1.4.0 `renderLogin` ใช้ข้อความนี้
- ทางเข้าเดียว: หลังร้าน › Order System → SSO (`sso.js`) — **อย่าใส่ฟอร์มรหัสผ่านกลับ** · บัญชีที่ล็อกอินค้างไว้ใช้ต่อได้จนออกจากระบบ
- หน้าเว็บอย่างเดียวยังไม่ปิดทางเรียก Supabase Auth ด้วยรหัสผ่านตรงๆ — บัญชี CMS ไม่มีรหัสที่ใครรู้ เหลือบัญชี owner (gmail) ที่ยังมีรหัสผ่าน (รอเจ้าของตัดสินใจ)

## Current deployment
- Supabase project: `ytxbnqosenolojifeikf`
- `payment-portal`: **v22** ACTIVE
- `line-webhook`: **v40** ACTIVE
- `update-order-status`: v21 ACTIVE

> **สำคัญ — ซอร์สใน `supabase/functions/` เคยล้าหลังของจริงมาก** (payment-portal 689 บรรทัด ขณะที่ v18 มี 886, line-webhook 445 ขณะที่ v37 มี 488)
> รอบนี้ซิงก์ให้ตรงกับที่ deploy จริงแล้วทั้งคู่ · **ก่อน deploy ทุกครั้ง ให้ดึงของจริงด้วย `get_edge_function` มาเทียบก่อน**
> ไม่งั้นมีโอกาสเอาโค้ดเก่าทับงานที่แก้ไว้ (เกือบเกิดขึ้นมาแล้ว)

## รอบ 2 — แก้สลิปโอนสำเร็จแต่ LINE ตอบว่าไม่ผ่าน + แจ้งลูกค้าเมื่อตรวจผ่าน
ต้นเหตุ 2 ชั้น: ธนาคาร (โดยเฉพาะกรุงเทพ) เผยแพร่รายการโอนช้ากว่าสลิปหลายสิบวินาที → EasySlip ตอบ `SLIP_PENDING`/`SLIP_NOT_FOUND` (404)
และ `matchedAccount` จะมีก็ต่อเมื่อผูกบัญชีรับเงินในแดชบอร์ด EasySlip แล้วเท่านั้น · โค้ดเดิมนับทั้งสองกรณีเป็น "สลิปผิด" แล้วปฏิเสธเงินที่ลูกค้าโอนมาแล้ว

- **หลักการ: ข้อมูลไม่ครบ ≠ สลิปปลอม** — แยกผลเป็น `rejected` / `needs_review` / `matched` แทน 2 ทาง
  - `rejected` เฉพาะที่ EasySlip บอกชัด (สลิปซ้ำ / ยอดไม่ตรง / `isAccountMatched===false` / สลิปไม่ถูกต้อง / วันเวลาโอนผิด)
  - `needs_review` = สลิปจริงแต่ข้อมูลไม่พอให้ยืนยันแทนคน → รอร้านกดยืนยัน ไม่ตัดเงินลูกค้าทิ้ง
- ยิง EasySlip ซ้ำเองเมื่อธนาคารยังไม่เผยแพร่ (payment-portal 4 ครั้ง · line-webhook 3 ครั้ง เพราะ LINE ต้องได้คำตอบเร็ว) · เลิกบอกลูกค้าว่า "กรุณาส่งสลิปอีกครั้ง"
- **ตรรกะ `runAutoSlipVerification` ซ้ำกันทั้ง 2 ฟังก์ชัน — แก้ตัวเดียวไม่พอ** มีเคสจริงที่ line-webhook พักรอถูกต้องแล้ว แต่ตัวตรวจซ้ำของ payment-portal (ยังเป็นรุ่นเก่า) ปฏิเสธทับในอีก 2 นาที
- **แจ้งลูกค้าทาง LINE เมื่อตรวจผ่านอัตโนมัติ** (`pushLineText()` ใน payment-portal v19) — ใช้ Push API เพราะ `replyToken` ของ webhook หมดอายุไปแล้วตอนผลตรวจจริงมา
  เจ้าของกำหนด: **แจ้งเฉพาะกรณีตรวจผ่าน** ไม่แจ้งตอนไม่ผ่าน ตอนร้านกดเอง หรือตอนหมดเวลา · push ล้มเหลวไม่ทำให้การยืนยันเงินล้ม · ไม่บันทึก LINE user id ลง log
  Push นับโควตาข้อความของ LINE OA (reply ไม่นับ) — ออเดอร์เยอะต้องดูแพ็กเกจ
- **ตัวตรวจซ้ำเบื้องหลัง `payment-portal?__retry=1` ไม่ได้อยู่ใน `cron.job`** มีตัวเรียกจากข้างนอกยิงทุกนาที (ยืนยันด้วย `CRON_KEY`) → แก้พฤติกรรมมันต้อง deploy โค้ดเท่านั้น
- ทดสอบจริง 2 รอบด้วยเงินจริง (B0001-261123105318-D0F9AD): โอน → ส่งสลิป → พักรอ → ตรวจซ้ำผ่านเอง → แจ้ง LINE รวม **ไม่ถึง 2 นาที** ไม่ต้องให้ร้านกดอะไร

## รอบ 3 — ปรับลำดับ LINE OA แจ้งเตือนหลังยืนยัน Order (2026-11-23)

- Production Edge Function `create-order` deployed **v27 ACTIVE**.
- Removed only the immediate customer LINE OA `pending/order_created` push after LIFF order creation. This avoids notifying the customer before the LIFF payment step is completed.
- Staff new-order LINE push via `LINE_ORDER_NOTIFY_TO` remains unchanged.
- Order creation still calls `create_liff_order`; no payment function, QR, slip, EasySlip, payment transaction, or payment-status logic was changed.
- LIFF button progress copy changed from `กำลังส่งคำสั่งซื้อ…` to `ระบบกำลังพาไปหน้าชำระเงิน…` in PR #28. This UI change is pending merge/deployment.
- **Source-sync warning:** the live `create-order` v26 source was retrieved and used as the exact deployment baseline for v27. The corresponding source file was not found at the expected `supabase/functions/create-order/index.ts` path in the repository. Before any future deploy, first add/sync the live v27 source into the canonical repository path and compare it against production; do not deploy an older local copy.
- Static post-deploy checks: customer pending push absent; staff notification remains; `create_liff_order` call remains; function status ACTIVE v27. No test order/payment was created.

## รอบ 4 (2026-11-25) — แจ้งเตือนพนักงานทาง LINE OA ฝั่งพนักงาน เมื่อผลชำระเงินออก

เจ้าของสั่ง: ให้ LINE OA ที่พนักงานใช้ลงเวลา (LIFF) แจ้งเตือนได้ด้วย **แต่ส่งเฉพาะคนที่เจ้าของอนุญาต**
ขอบเขตรอบนี้ (เจ้าของเลือก): **เฉพาะเหตุการณ์ชำระเงินสำเร็จ / ไม่สำเร็จ** และต้องส่ง **ทันที**
(ยังไม่ทำ: ลูกค้ากดสั่งออเดอร์ · ลูกค้ารอนาน · เหตุขัดข้อง)

### คนละ OA กัน — จุดที่พลาดง่ายที่สุด
| | OA ลูกค้า | OA พนักงาน |
|---|---|---|
| ทะเบียน | `public.line_channels` (repo นี้) | `backoffice.kv` ns `props` → `LINE_TOKEN` (ของ CMS) |
| โทเคนใน Edge Function | `LINE_CHANNEL_ACCESS_TOKEN` | **`STAFF_LINE_TOKEN`** (ใหม่) |
| ใช้ส่งอะไร | ยืนยันออเดอร์/ผลสลิปให้ลูกค้า | แจ้งพนักงานว่าเงินเข้า/ไม่เข้า |

- **`STAFF_LINE_TOKEN` ต้องให้เจ้าของตั้งเองใน Supabase > Edge Functions > Secrets** (channel access token ของ OA พนักงาน จาก LINE Developers)
  ห้าม copy ค่า `props.LINE_TOKEN` ของ CMS ออกมาวางไว้ที่อื่น — AGENTS.md ห้ามแสดง/คัดลอกคีย์ลับออก
- **ไม่ตั้ง secret = ข้ามเงียบ** (`skipped: "no_token"`) ไม่ error ไม่กระทบการตรวจสลิป

### ใครได้รับ — `public.cms_staff_notify` (view, migration `cms_staff_notify_view`)
สำเนา SQL: `supabase/migrations/20261125_cms_staff_notify_view.sql`

- เป็น **view อ่านอย่างเดียว** อ่านตรงจากชีต `ผู้ใช้ระบบ (Users)` ใน schema `backoffice` + `props.OWNER_PROFILE`
  → เจ้าของติ๊กช่อง "แจ้งเตือน LINE" ในหลังร้าน **มีผลทันที** ไม่ต้องมี cron ซิงก์ ไม่ต้องแก้ Edge Function `backoffice`
- CMS ยังเป็นเจ้าของข้อมูล 100% — ไม่มีตารางพนักงานซ้ำในฝั่งนี้ (ตรงตามกติกา "ห้ามแก้พนักงานฝั่ง Line-Order")
- อ่านหัวตารางด้วย **ชื่อคอลัมน์** ไม่ใช่ลำดับ → แทรก/สลับคอลัมน์ในชีตแล้วไม่พัง แต่ **เปลี่ยนชื่อหัวคอลัมน์ = view คืน 0 แถว แจ้งเตือนเงียบ**
- `grant select` ให้ `service_role` เท่านั้น (LINE user id ของพนักงานเป็นข้อมูลส่วนตัว)
- คีย์เหตุการณ์: `pay` · `*` = รับทุกอย่าง · ตัวเลือกในหน้าเว็บอยู่ที่ `CMS/js/line-events-order.js` — **เปลี่ยนคีย์ต้องแก้ทั้งสองฝั่ง**

### โค้ด
`notifyStaff()` เพิ่มใน **ทั้ง 2 ฟังก์ชัน** (payment-portal v22, line-webhook v40) เพราะตรรกะตัดสินผลสลิปซ้ำกันอยู่แล้ว
เรียกที่ 3 จุดผลลัพธ์: ผ่าน (✅) · ไม่ผ่าน (⚠️ เงินยังไม่เข้า ต้องตามลูกค้า) · รอร้านยืนยัน (🔎 ต้องมีคนกด ไม่งั้นหมดอายุ)

- กลืน error ทุกกรณี — **การแจ้งเตือนห้ามทำให้การยืนยันเงินล้ม**
- log บันทึกแค่ `cms_ref` ไม่บันทึก LINE user id
- Push นับโควตาข้อความของ OA พนักงาน (reply ไม่นับ)

### ยังต้องทำ (ฝั่งเจ้าของ)
1. ตั้ง `STAFF_LINE_TOKEN` ใน Supabase > Edge Functions > Secrets
2. ผูก LINE ของบัญชีเจ้าของกับ OA พนักงาน ("ขอรหัสผูก LINE" ในโปรไฟล์ตัวเอง) — ตอนนี้ `OWNER_PROFILE` ยังไม่มี `lineUserId`
3. ติ๊ก "ชำระเงินลูกค้า สำเร็จ/ไม่สำเร็จ" ให้คนที่ต้องการรับ — ตอนนี้ยัง **ไม่มีใครติ๊ก** (view คืน 3 แถว แต่ `events` ว่างทั้งหมด)

## รอบ 3 (19:00) — ตัวตรวจซ้ำตรวจได้ครั้งเดียวแล้วค้าง + การ์ดกันออเดอร์ที่ยกเลิก
**บั๊กที่เกิดจริง 23 พ.ย. 69 18:44–18:52** (order `B0001-261123114336-D9CA13`) — อ่านก่อนแก้ตัวตรวจซ้ำ

1. **ตรวจซ้ำได้ครั้งเดียวแล้วค้างยาว** (`payment-portal` v20)
   - ตัวตรวจซ้ำเลือกงานด้วย `verification_note.ilike.%SLIP_PENDING%` ฯลฯ
   - แต่พอ **มันเองตรวจแล้วธนาคารยังไม่เผยแพร่** มันเขียนโน้ตใหม่ทับในรูปแบบของตัวเอง ซึ่ง**ไม่มีคำเหล่านั้น**
     → แถวหลุดจากคิวงานของตัวเอง ตรวจได้ครั้งเดียวแล้วค้างจนหมดเวลา
   - รอบทดสอบก่อนหน้าไม่เจอเพราะธนาคารเผยแพร่ทันในรอบแรกพอดี
   - **แก้:** ใส่เครื่องหมาย `[AUTO_RETRY]` ในโน้ตทุกครั้งที่ยังต้องตรวจซ้ำ (ทั้งกรณีรอธนาคารและกรณีตัวตรวจซ้ำพังเอง) และเพิ่ม `verification_note.ilike.%AUTO_RETRY%` ในคิวรีเลือกงาน
   - **กติกาสำหรับคนแก้ต่อ: ถ้าเปลี่ยนข้อความโน้ตตอนยังตรวจไม่จบ ต้องคงคำว่า `AUTO_RETRY` ไว้เสมอ ไม่งั้นรายการจะค้างเงียบ**
2. **การ์ดกันบันทึกรับเงินให้ออเดอร์ที่ยกเลิกแล้ว** (`payment-portal` v21)
   - เคสจริง: Pae ยกเลิกออเดอร์ 18:50:11 แต่ตัวตรวจซ้ำยังตรวจต่อ แล้วบันทึก `paid` ตอน 18:52:04 พร้อม push LINE บอกลูกค้าว่าได้รับเงินแล้ว ทั้งที่ออเดอร์ยกเลิกไปแล้ว
   - **แก้ 2 ชั้น:** คัด `orders.order_status in (cancelled,completed)` ออกตั้งแต่เลือกงาน · และเช็คสถานะออเดอร์ซ้ำอีกครั้งหลังจับจองงาน (ออเดอร์อาจถูกยกเลิกระหว่างทาง) ถ้ายกเลิกแล้ว → ตั้งรายการเป็น `expired` บันทึก audit `payment_expired_order_cancelled` แล้วข้าม ไม่ตรวจ ไม่บันทึกรับเงิน ไม่ส่ง LINE
3. **ข้อความตอนรับสลิป** (`line-webhook` v39): "ได้รับข้อมูลสลิปชำระเงินเรียบร้อยแล้ว ตรวจสอบประมาณ 1-2 นาที และจะยืนยัน Order ผ่าน LINE อีกครั้ง (Order …)"

**รายการที่ต้องให้เจ้าของตัดสิน:** `B0001-261123114336-D9CA13` ค้างสถานะ order = cancelled แต่ payment = paid 1.00 บาท (เงินเข้าจริง) — ยังไม่แก้ข้อมูล รอเจ้าของสั่งว่าจะคืนเงินหรือถือเป็นรายการทดสอบ

## รอบ 2 — แก้ UI ตามที่เจ้าของแจ้ง
1. **ข้อความตอนรับสลิป** เปลี่ยนเป็น "ได้รับข้อมูลสลิปชำระเงินเรียบร้อยแล้ว ตรวจสอบข้อมูลสักครู่" (ต่อท้ายด้วย `(Order …)` เหมือนเดิม) — `line-webhook` v38
2. **ปุ่มบันทึกรูป QR** ในหน้าชำระเงินของลูกค้า (`cafe-amazon-liff-index.html` → `saveQrImage()`)
   เบราว์เซอร์ใน LINE มักไม่รองรับ attribute `download` → ลองดาวน์โหลดเป็น blob ก่อน ถ้าไม่ได้จึงเปิดรูปเต็มจอให้กดค้างบันทึกเอง · ล้มเหลวอย่างไรก็ไม่กระทบการชำระเงิน
3. **เมนู QR Payment กดไม่ติด / หุบเอง** (`assets/app.js`)
   - ต้นเหตุ: ผูก `onclick` ให้ `#payment-nav-toggle` **ซ้อนกัน 2 ที่** — ตัวใน `bindPaymentEvents` เขียนทับตัวใน `bindNavEvents`
     ตัวที่ทับสลับแค่ `sub.hidden` ไม่แตะ `state.paymentNavExpanded` → พอหน้า Payment วาดใหม่ (รีเฟรชเองทุก 5 วินาที) เมนูอ่าน state เดิมแล้ว **หุบเอง** และลูกศรไม่เคยเปลี่ยน
   - แก้: เอาตัวที่ผูกซ้ำออก เหลือที่เดียว · **อย่าผูก handler ให้ปุ่มนี้ซ้ำอีก**
   - แก้เพิ่ม: หน้า Payment จะวาดใหม่เฉพาะตอนข้อมูลเปลี่ยนจริง (`paymentRenderSignature()`) เดิมวาดใหม่ทุก 5 วินาทีแม้ข้อมูลเท่าเดิม ทำให้ปุ่มถูกสร้างใหม่กลางคันจน **กดไม่ติด**
     ลายเซ็นไม่รวม `slip_url` (เป็นลิงก์เซ็นชื่อที่เปลี่ยนทุกครั้ง) แต่ใส่ช่วงเวลา 10 นาทีไว้ต่ออายุลิงก์ก่อนหมดอายุจริง 1 ชั่วโมง
   - bump `index.html` เป็น `assets/app.js?v=1.2.6`

## Validation (รอบ 2)
- `node --check` ผ่านทั้ง `assets/app.js` และสคริปต์ใน `cafe-amazon-liff-index.html`
- ทดสอบเมนูด้วย Chromium เทียบโค้ดเก่า/ใหม่ 7 ข้อผ่านหมด — โค้ดเก่าทำอาการ "หุบเองหลังวาดใหม่" ซ้ำได้จริง โค้ดใหม่: กด=กาง · วาดใหม่แล้วยังกาง · กดอีก=ย่อ
- ทดสอบ `paymentRenderSignature()` 3 ข้อผ่าน (ลิงก์สลิปเปลี่ยนอย่างเดียวไม่วาดใหม่ · สถานะเปลี่ยนวาดใหม่ · เปลี่ยนหน้าวาดใหม่)
- ซอร์ส `payment-portal` v19 / `line-webhook` v38 ในรีโปตรงกับที่ deploy จริงทุกตัวอักษร

## ค้างอยู่ / ให้เจ้าของตัดสิน
- `payment_settings.payment_timeout_minutes` = **20 นาที** ส่วนข้อความถึงลูกค้าขอให้ชำระ **ภายใน 5 นาที** (ตั้งใจให้ 20 เป็นกันชน) · แก้ข้อความได้ในหลังร้าน > Payment Settings
- เคสที่ตกมาเป็น `needs_review` ถ้าร้านไม่กดยืนยันภายใน 20 นาที ออเดอร์จะถูกยกเลิกเอง

---

## รอบ 1 (เดิม)

### Changes
1. QR Payment Settings now supports selecting and saving a branch-specific PromptPay QR image. Uploads are stored in the public `payment-qr` bucket; the saved URL is written to `payment_settings.qr_image_url`.
2. Fixed the payment page event binder recursion and connected it to the normal page event binding. This restores Payment Settings and Transactions interactions.
3. LINE slip matching now excludes cancelled and completed orders. Cancelling an order expires its still-open `awaiting_payment` / `rejected` transaction and records an audit event.
4. Added a QR Payment queue to LIVE ORDERS, with payment status visible on each order card and all payment transactions accessible even when their related order is cancelled.
5. The six historical B0001 transactions for the tested LINE customer whose orders were already cancelled were changed from `awaiting_payment` to `expired`. Their order records remain cancelled; no payment was marked as received.

### Validation
- LIVE ORDERS inline JavaScript syntax: passed.
- Web Admin Portal `assets/app.js` syntax: passed.
- Payment Portal, LINE Webhook and Update Order Status deployed and ACTIVE.
- Verified the six cancelled-order payment sessions are now `expired`.
- No customer order or bank payment was created as part of the code test.

### Remaining manual validation
- Open Web Admin Portal > Payment Settings, upload a known-good PromptPay QR image, press **บันทึก QR**, then reload and verify it persists.
- Open LIVE ORDERS > **QR Payment** and verify all transaction rows display.
- Create one new test order, confirm **รอชำระเงิน** appears in LIVE ORDERS, send the transfer slip in LINE OA, and confirm it appears in the payment queue as **รอตรวจสอบสลิป**. Staff must still verify the real bank credit before marking Paid.

---

## 8 ธ.ค. 2569 — เมนูย่อย QR Payment กางออกแล้วมองไม่เห็น (iPad แนวนอน)

**อาการ**: กด "QR Payment Transactions" ในแถบซ้าย ลูกศรเปลี่ยนเป็น ⌃ แล้ว แต่เมนูย่อย
(Dashboard Overview · Transactions · Payment Settings · Payment Recovery) โผล่มาแค่ตัวแรกครึ่งตัว
เลื่อนหน้าเว็บก็ไม่ช่วย

**ต้นเหตุ**: `cafe-international-theme.css` ตั้ง `.sidebar{height:100vh;position:sticky;top:0}`
แต่ไม่มีใครให้ `.nav` ข้างในเลื่อนได้ (`overflow:visible`)
→ แถบซ้ายสูงเท่าจอพอดีและติดหนึบกับจอ · เนื้อหาเมนูที่ยาวเกินจึงตกใต้ขอบและเข้าไม่ถึงเลย

วัดจริงที่ 1180×744 (iPad แนวนอน): เมนูสูง 649px + หัวแบรนด์ → ปุ่มสุดท้ายอยู่ที่ y≈756 คือเลยขอบจอ 12px
ที่ 1366×820 ขึ้นไปพอดีจอ จึงไม่เจอบนเครื่องที่จอสูงกว่า — **เป็นบั๊กที่โผล่เฉพาะจอเตี้ย**

**แก้** — ไฟล์ใหม่ `assets/sidebar-nav-fix.css` (โหลดต่อท้ายธีม ใน `index.html` + `orders.html`)
- `.sidebar .nav{flex:1 1 auto;min-height:0;overflow-y:auto}` — ต้องมี `min-height:0` ด้วย
  ไม่งั้น flex item ไม่ยอมหดให้เล็กกว่าเนื้อหา แล้วจะไม่เกิดแถบเลื่อน
- ผลพลอยได้: ป้ายสาขาด้านล่าง (`.side-foot`) กลับมาเห็นแล้ว เดิมโดนดันตกจอไปด้วย
- `app.js` เพิ่ม `scrollIntoView({block:'nearest'})` ตอนกาง — จอเตี้ยจะเลื่อนมาให้เลย ไม่ต้องหาเอง

**สี** (เจ้าของร้านสั่งให้ดูด้วย): `app.css` ตั้งสีกลุ่ม QR Payment ไว้ตั้งแต่สมัยแถบซ้ายพื้นขาว
เมนูย่อยที่เลือกอยู่เป็น `#dff0e5` + `!important` → กลายเป็นปุ่มเขียวอ่อนโดดอยู่บนพื้นเขียวเข้ม
เปลี่ยนให้ใช้ชุดเดียวกับเมนูหลัก (พื้นขาวจาง 20% + ขีดส้ม `--ca-coral`) · ปุ่มหัวข้อมีสีตอนกางออก
· เมนูย่อยมีเส้นแนวตั้งบอกลำดับชั้น

เทสต์ `side-test.js` 17 เคส × 4 ขนาดจอ — พิสูจน์ย้อนกลับแล้วว่าถ้าไม่โหลดไฟล์แก้ **ตก 15 เคส**

---

## 8 ธ.ค. 2569 (รอบสอง) — กดเมนูย่อย QR Payment แล้ว "จอเด้ง เมนูหุบกลับ"

**เมนูไม่ได้หุบจริง** — `state.paymentNavExpanded` ยังเป็น `true` ตลอด พิสูจน์ด้วยเทสต์กับโค้ดเดิมแล้ว
เคส "กดเมนูย่อยแล้วกลุ่มไม่หุบ" **ผ่าน** ตั้งแต่ก่อนแก้

ที่หุบคือสายตา: `renderApp()` เขียน `#app.innerHTML` ใหม่ทั้งก้อน → `.sidebar .nav` เป็น element ใหม่
`scrollTop` กลับเป็น 0 ทุกครั้ง · พอเมนูย่อยอยู่ใต้ขอบแถบ (หลังแก้ให้แถบเลื่อนได้เมื่อ 12:07)
มันเลยเลื่อนพ้นสายตาไป **ดูเหมือนหุบ** · วัดได้ว่า `navTop` 80 → 0

**แก้ใน `renderApp()`** — จำ `.nav` scrollTop + `window.scrollY` ไว้ก่อนวาด แล้วคืนให้ทันทีหลังวาด
- `window.scrollY` คืนเฉพาะตอน**วาดหน้าเดิมซ้ำ** (`state.__drawnPage`) · เปลี่ยนหน้าจริงยังขึ้นบนสุดตามปกติ
- แก้อาการที่หนักกว่า: หน้า Payment รีเฟรชเองทุก **5 วินาที** พอข้อมูลเปลี่ยนจะ `renderApp()`
  เดิมหน้าเว็บจึงดีดขึ้นบนสุดกลางคัน ระหว่างที่คนกำลังอ่านรายการอยู่

**เลิกใช้ `scrollIntoView`** ที่ใส่ไว้รอบก่อน — มันลากทุก scroll container รวมหน้าเว็บทั้งหน้าเลื่อนตาม (อาการจอเด้ง)
เปลี่ยนเป็น `navReveal()` ที่ขยับ `nav.scrollTop` อย่างเดียว ไม่แตะหน้าเว็บ

**เจอของเสียอีกอย่าง**: เมนูย่อย 4 รายการเขียนตายตัวใน HTML **ไม่มี class `active` เลย**
กดเข้าไปแล้วไม่รู้ว่าอยู่หน้าไหน (CSS `.payment-nav-sub button.active` มีอยู่แต่ไม่เคยถูกใช้)
→ สร้างจาก `PAY_SUB` พร้อม active · และกลุ่มกางเองเมื่ออยู่ในหน้า Payment หรือเปิดลิงก์ `#payment-*` ตรงมา

**วิธีเทสต์ที่ใช้** (`live-test.js`): ดึง `renderApp` ตัวจริงจาก `assets/app.js` มารันใน Chromium
โดยแทรกแค่บรรทัดส่งออกตัวแปร (`window.__T={state,renderApp}`) ไม่คัดลอกมาร์กอัปมาทำใหม่ — จะได้ไม่เทสต์คนละของกับที่ใช้จริง
11 เคสผ่าน · รันกับ `app.js` ตัวเดิมจาก origin/main แล้ว **ตก 4 เคส**

---

## 8 ธ.ค. 2569 (รอบสาม) — LIVE ORDERS เห็นได้ทุกสาขา

**คำถามของเจ้าของร้าน**: เข้า Live Orders จากแอป Owner แล้วเห็นสาขาเดียว

**ของจริงหนักกว่าที่คิด — มี 3 ชั้น**

1. **RLS ในฐานข้อมูลไม่ยอมให้ Owner อ่านออเดอร์สาขาอื่นเลย** (ชั้นที่สำคัญที่สุด)
   policy ของ `orders`, `order_items`, `order_status_history`, `customers`, `customer_location_shares`
   เขียนว่า `branch_id = private.current_staff_branch_id()` เฉยๆ **ไม่มีข้อยกเว้นให้ super_admin**
   ต่างจาก `branches` / `branch_products` / `products` ที่มี `private.is_super_admin() OR` อยู่แล้ว
   → migration `super_admin_read_all_branch_orders` เติมข้อยกเว้นให้ทั้ง 5 ตัว
   `is_super_admin()` ไม่ได้อ่าน `branch_id` จึงยังทำงานได้ตอน CMS เลิกผูก Owner กับสาขา (branch_id = null)

   ตรวจด้วยการสวมสิทธิ์จริงใน Postgres: Owner เห็น 101 ออเดอร์ · Manager สาขา B0002 เห็น 0 (ถูกต้อง สาขานั้นยังไม่มีออเดอร์)

2. **หน้าเว็บผูกกับ `currentStaff.branch_id` ทุกจุด** — query ออเดอร์ · รายการชำระเงิน · realtime · หมุดร้านบนแผนที่
   เปลี่ยนเป็นแนวคิด "ขอบเขตสาขา" (`visibleBranches` + `branchFilter`) อ่านรายชื่อสาขาจากตาราง `branches` ทุกครั้ง
   **ไม่มีรหัสสาขาเขียนตายตัว** สาขาใหม่จาก CMS จึงโผล่ในตัวเลือกเองภายใน 1 นาที

3. **ด่านตอนเข้าสู่ระบบเตะคนไม่ประจำสาขาออก** — `if(!staff.branch_id) throw` → ปล่อยผ่านสำหรับ super_admin
   (ต้องมีข้อนี้ก่อน ไม่งั้นพอแก้ CMS ให้ Owner ไม่สังกัดสาขา Owner จะเปิด Live Orders ไม่ได้เลย)

**จุดที่ตัดสินใจไม่แตะเซิร์ฟเวอร์**: `payment-portal` บังคับให้ระบุสาขาทีละแห่ง (`BRANCH_REQUIRED`)
เดิมคิดจะแก้ Edge Function ให้รับ "ทุกสาขา" แต่เปลี่ยนเป็นยิงทีละสาขาพร้อมกันแล้วรวมผลฝั่งหน้าเว็บแทน
— ไม่ต้อง deploy ฟังก์ชันที่หน้าอื่นใช้ร่วมกัน และสาขาเดียวล่มไม่ทำให้ทั้งหน้าว่าง

**realtime**: `filter` ของ `postgres_changes` รับได้ค่าเดียว ใช้กับหลายสาขาพร้อมกันไม่ได้
จึงฟังทั้งตารางแล้วกรองด้วย `scopeIds()` เอง — ปลอดภัยเพราะ RLS ส่งมาเฉพาะแถวที่มีสิทธิ์อ่าน และสาขาใหม่ไม่ต้องรื้อช่องทาง

**แผนที่**: หมุดร้านวาดทุกสาขาในขอบเขต · เส้นทาง/ระยะทางของแต่ละออเดอร์วิ่งไป **สาขาของออเดอร์นั้น** ไม่ใช่สาขาที่เลือกอยู่

เทสต์ `orders-test.js` 21 เคส — รันสคริปต์จริงจาก `orders.html` โดยสตับเฉพาะ Supabase/Leaflet

### งานที่ยังค้างจากเรื่องนี้
- `server/order-link.js` ของ CMS: `branchFor()` คืน `B[0]` เมื่อไม่พบรหัสสาขา → Owner/HR ถูกผูกกับสาขาแรก ต้องแก้เป็น `null` แล้ว deploy `backoffice`
- สาขา Lotus Krabi (B0002) ซิงก์มาแล้วแต่ **สินค้า 0 · LINE channel 0** เปิดรับออเดอร์จริงไม่ได้ — จะทำปุ่มคัดลอกสินค้าจากสาขาอื่น

---

## 8 ธ.ค. 2569 (รอบห้า) — QR Payment Settings ต้องเป็นของเจ้าของร้านเท่านั้น

ผู้จัดการสาขา (Pae · ตลาดทวีสมาน) เปิด **QR Payment Settings** ได้และแก้ได้
หน้านี้คือ **บัญชี/QR ที่เงินเข้า · คีย์ตรวจสลิป · เปิด-ปิดรับเงิน** ไม่ใช่เรื่องของสาขา

เดิมกั้นแค่ `state.staff?.role!=='staff'` → ผู้จัดการผ่านหมด

**แก้สองชั้น** (ซ่อนเมนูอย่างเดียวไม่พอ เรียก Edge Function ตรงๆ ได้):
- `assets/app.js` — `PAY_SUB_VISIBLE()` ซ่อนเมนู · `renderPage` กันเปิดด้วย URL ตรง · เมนูเพิ่มเติมบนมือถือก็ตัดออก
- `supabase/functions/payment-portal/index.ts` — `OWNER_ONLY` = `admin-save-settings`, `admin-save-slip-verifier`, `admin-upload-qr`
  **ไม่รวม `admin-get-settings`** เพราะหน้า Transactions/Overview อ่านค่านี้ด้วย และมันไม่ได้คืนคีย์ตรวจสลิปออกมา
  (คืนแค่ `slip_verifier_configured`) ถ้ากั้นการอ่านด้วย หน้าที่ผู้จัดการใช้งานจริงจะพังทั้งหน้า

**⚠ ยังไม่ได้ deploy** — ฟังก์ชันนี้ 57 KB การส่งเนื้อไฟล์ผ่านเครื่องมือ deploy ต้องคัดลอกทั้งไฟล์
พิมพ์ผิดตัวเดียวในฟังก์ชันรับเงินคือพัง และการย้อนกลับก็ต้องคัดลอกไฟล์เดิมทั้งไฟล์เหมือนกัน
→ ให้ deploy จาก repo ตรงๆ จะแม่นกว่า: `supabase functions deploy payment-portal`
จนกว่าจะ deploy **ชั้นเซิร์ฟเวอร์ยังไม่มีผล** (เมนูหายแล้ว แต่ยิง API ตรงยังบันทึกได้)

`admin-recovery-confirm` / `admin-review` (ยืนยันรับเงิน · ตรวจสลิป) **ยังเปิดให้ผู้จัดการ** —
เป็นงานหน้าร้านจริง ถ้าเจ้าของร้านอยากให้เป็นของ Owner ด้วย บอกได้

เทสต์ `owner-only-test.js` 8 เคส (ใช้ `renderApp` ตัวจริง)

## 8 ธ.ค. 2569 — Owner กลับหน้า LIVE ORDERS ไม่ได้ (เมนู "ออเดอร์" หายในกรอบ CMS)
**อาการ:** Owner เปิด Live Orders จากเมนูหลังร้าน (CMS) → กดไปหน้าสินค้า → เมนู "ออเดอร์" หายทั้งแถบล่างและแถบซ้าย กลับไม่ได้
**ต้นเหตุ:** `assets/app.js` ซ่อนปุ่มนี้สำหรับ `super_admin` ตั้งแต่ 19 พ.ย. — ตั้งใจ เพราะ `orders.html` ให้ Owner เข้าได้ด้วยตั๋ว SSO ใหม่จาก CMS เท่านั้น (ใช้ครั้งเดียว · 5 นาที) ลิงก์ตรงจะโดนปฏิเสธ
**แก้ (ไม่แตะกติกาความปลอดภัยเดิม):** `liveLink()` ใน `assets/app.js`
- manager / staff → ลิงก์ `orders.html` ตามเดิม
- super_admin ในกรอบ CMS → ปุ่มส่ง `postMessage({source:'line-order',action:'open-orders'})` ให้ CMS ขอตั๋วใหม่แล้วเปิดให้ (CMS `js/order-link.js` รับ ตรวจต้นทาง + ต้องมาจากกรอบของตัวเอง)
- super_admin เปิดแท็บเดี่ยว → ซ่อนเหมือนเดิม
- **ถ้าเปลี่ยนชื่อ message หรือย้ายโดเมน ต้องแก้ `PORTAL_ORIGINS` ใน CMS `js/order-link.js` ด้วย**
เทสต์ `live-test.js` 4 เคส (ดึงโค้ดจริงทั้งสองฝั่ง): Owner ในกรอบ → CMS โหลดหน้าออเดอร์ใหม่ · manager → ลิงก์ปกติ · ข้อความจากโดเมนอื่น → ไม่ทำอะไร · Owner แท็บเดี่ยว → ซ่อน
