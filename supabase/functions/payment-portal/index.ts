import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const QR_IMAGE_URL = "https://cafe-order-web-admin-portal.github.io/Line-Order/assets/promptpay-qr.png";
const ALLOWED_ORIGINS = new Set([
  "https://cafe-order-web-admin-portal.github.io",
  "https://cafe-amazon-web-admin-portal.github.io",
]);
const MAX_SLIP_BYTES = 5 * 1024 * 1024;
const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type Obj = Record<string, unknown>;
const cors = (origin: string | null): HeadersInit => ({
  "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : "null",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
});
const reply = (origin: string | null, status: number, data: Obj) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors(origin), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const str = (v: unknown, max = 500) => String(v ?? "").trim().slice(0, max);
const amount = (v: unknown) => Math.round(Number(v) * 100) / 100;

async function verifyLineToken(idToken: string, channelId: string) {
  const form = new URLSearchParams({ id_token: idToken, client_id: channelId });
  const res = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  if (!res.ok) throw new Error("LINE_ID_TOKEN_INVALID");
  const claims = await res.json();
  if (!claims.sub || claims.aud !== channelId) throw new Error("LINE_ID_TOKEN_INVALID");
  return claims as { sub: string; name?: string };
}


async function resolveLineOaUrl(branchId: string, liffId: string): Promise<string | null> {
  const { data: app } = await admin.from("line_liff_apps").select("line_login_channel_id")
    .eq("liff_id", liffId).eq("is_active", true).maybeSingle();
  if (!app?.line_login_channel_id) return null;
  const { data: configs } = await admin.rpc("get_line_messaging_configs");
  if (!Array.isArray(configs)) return null;
  const config = (configs as Array<Record<string, unknown>>).find(x =>
    String(x.branch_id ?? "") === branchId && String(x.line_login_channel_id ?? "") === String(app.line_login_channel_id)
  );
  if (!config) return null;
  const accessToken = String(config.channel_access_token ?? "").trim()
    || (config.use_legacy_env_credentials === true ? (Deno.env.get("LINE_CHANNEL_ACCESS_TOKEN") ?? "").trim() : "");
  if (!accessToken) return null;
  const response = await fetch("https://api.line.me/v2/bot/info", { headers: { Authorization: "Bearer " + accessToken } });
  if (!response.ok) return null;
  const info = await response.json();
  const basicId = String(info.basicId ?? "").trim();
  return basicId ? "https://line.me/R/ti/p/" + basicId : null;
}

async function customerContext(body: Obj) {
  const idToken = str(body.id_token, 12000);
  const liffId = str(body.liff_id, 80);
  const orderId = str(body.order_id, 80);
  if (!idToken || !/^\d+-[A-Za-z0-9]+$/.test(liffId) || !/^[0-9a-f-]{36}$/i.test(orderId)) {
    throw new Error("ข้อมูลยืนยันตัวตนหรือ Order ไม่ถูกต้อง");
  }

  const { data: app, error: appErr } = await admin.from("line_liff_apps")
    .select("liff_id,line_login_channel_id")
    .eq("liff_id", liffId).eq("is_active", true).maybeSingle();
  if (appErr || !app) throw new Error("LIFF นี้ยังไม่ได้ลงทะเบียนใช้งาน");
  const { data: channel, error: channelErr } = await admin.from("line_channels")
    .select("line_login_channel_id,branch_id")
    .eq("line_login_channel_id", app.line_login_channel_id).eq("is_active", true).maybeSingle();
  if (channelErr || !channel) throw new Error("ไม่พบ LINE Channel ที่ใช้งาน");
  const claims = await verifyLineToken(idToken, channel.line_login_channel_id);

  const { data: order, error: orderErr } = await admin.from("orders")
    .select("id,order_number,branch_id,customer_id,total_amount,order_status,created_at")
    .eq("id", orderId).eq("branch_id", channel.branch_id).maybeSingle();
  if (orderErr || !order) throw new Error("ไม่พบคำสั่งซื้อหรือไม่ตรงกับ LINE สาขานี้");
  if (order.order_status === "cancelled") throw new Error("คำสั่งซื้อนี้ถูกยกเลิกแล้ว");
  const { data: customer, error: customerErr } = await admin.from("customers")
    .select("id,line_user_id,customer_name")
    .eq("id", order.customer_id).maybeSingle();
  if (customerErr || !customer || customer.line_user_id !== claims.sub) {
    throw new Error("ไม่สามารถยืนยันเจ้าของคำสั่งซื้อนี้ได้");
  }
  return { claims, order, customer };
}

async function requireAdmin(req: Request, branchId?: string) {
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) throw new Error("ADMIN_SESSION_REQUIRED");
  const { data: authData, error: authErr } = await admin.auth.getUser(token);
  if (authErr || !authData.user) throw new Error("ADMIN_SESSION_INVALID");
  const { data: staff, error: staffErr } = await admin.from("staff")
    .select("id,auth_user_id,branch_id,staff_name,role,is_active")
    .eq("auth_user_id", authData.user.id).eq("is_active", true).maybeSingle();
  if (staffErr || !staff || !["super_admin", "manager"].includes(staff.role)) {
    throw new Error("PAYMENT_ADMIN_ACCESS_DENIED");
  }
  const selectedBranch = staff.role === "super_admin" ? str(branchId, 80) : String(staff.branch_id ?? "");
  if (!selectedBranch) throw new Error("BRANCH_REQUIRED");
  if (staff.role !== "super_admin" && branchId && branchId !== selectedBranch) {
    throw new Error("BRANCH_SCOPE_DENIED");
  }
  return { user: authData.user, staff, branchId: selectedBranch };
}

async function signedSlip(path: string | null) {
  if (!path) return null;
  const { data, error } = await admin.storage.from("payment-proofs").createSignedUrl(path, 3600);
  if (error) return null;
  return data.signedUrl;
}

// แจ้งลูกค้าทาง LINE ด้วย Push API — ใช้ตอนผลตรวจมาทีหลัง ซึ่ง replyToken ของ webhook หมดอายุไปแล้ว
// กลืน error ทุกกรณีไว้ในนี้ ห้ามให้การส่งข้อความล้มเหลวไปทำให้การยืนยันเงินล้มตาม
// ไม่บันทึก LINE user id ลง log (ข้อมูลส่วนตัวลูกค้า)
async function pushLineText(branchId: string, lineUserId: string, text: string) {
  try {
    if (!branchId || !lineUserId || !text) return false;
    const { data: configs } = await admin.rpc("get_line_messaging_configs");
    if (!Array.isArray(configs)) return false;
    const config = (configs as Array<Record<string, unknown>>)
      .find(x => String(x.branch_id ?? "") === branchId);
    if (!config) return false;
    const accessToken = String(config.channel_access_token ?? "").trim()
      || (config.use_legacy_env_credentials === true ? (Deno.env.get("LINE_CHANNEL_ACCESS_TOKEN") ?? "").trim() : "");
    if (!accessToken) return false;
    const response = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + accessToken },
      body: JSON.stringify({ to: lineUserId, messages: [{ type: "text", text: text.slice(0, 4900) }] }),
    });
    if (!response.ok) {
      console.error("LINE push failed", { http_status: response.status });
      return false;
    }
    return true;
  } catch (e) {
    console.error("LINE push error", String((e as Error)?.message || e).slice(0, 200));
    return false;
  }
}

// แจ้งเตือนพนักงานทาง LINE OA ฝั่งพนักงาน (คนละ OA กับของลูกค้า)
// ผู้รับ = คนที่เจ้าของติ๊กไว้ในหลังร้าน > ผู้ใช้ > "แจ้งเตือน LINE" (อ่านผ่าน view public.cms_staff_notify)
// ไม่ตั้ง STAFF_LINE_TOKEN = ข้ามเงียบ ไม่ถือเป็นความผิดพลาด
// กลืน error ทุกกรณี — การแจ้งเตือนห้ามทำให้การยืนยันเงินล้มเหลว
// ไม่บันทึก LINE user id ลง log (ข้อมูลส่วนตัวพนักงาน) บันทึกแค่ cms_ref
async function notifyStaff(eventKey: string, text: string) {
  try {
    const token = (Deno.env.get("STAFF_LINE_TOKEN") ?? "").trim();
    if (!token) return { sent: 0, skipped: "no_token" };
    const { data: rows, error } = await admin.from("cms_staff_notify")
      .select("cms_ref,line_user_id,events,is_active").eq("is_active", true);
    if (error) throw error;
    const targets = (rows || []).filter((r: Record<string, any>) => {
      const ev = Array.isArray(r.events) ? r.events.map((x: unknown) => String(x)) : [];
      return ev.includes(eventKey) || ev.includes("*");
    });
    if (!targets.length) return { sent: 0, skipped: "no_subscriber" };
    let sent = 0;
    await Promise.all(targets.map(async (r: Record<string, any>) => {
      try {
        const res = await fetch("https://api.line.me/v2/bot/message/push", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify({ to: String(r.line_user_id), messages: [{ type: "text", text: text.slice(0, 4900) }] }),
        });
        if (res.ok) sent++;
        else console.error("staff notify failed", { cms_ref: String(r.cms_ref), http_status: res.status });
      } catch (_e) {
        console.error("staff notify error", { cms_ref: String(r.cms_ref) });
      }
    }));
    return { sent, of: targets.length };
  } catch (e) {
    console.error("staff notify lookup failed", String((e as Error)?.message || e).slice(0, 200));
    return { sent: 0, skipped: "error" };
  }
}


async function runAutoSlipVerification(tx: Record<string, any>, bytes: Uint8Array, mime: string) {
  const branchId = String(tx.branch_id ?? "");
  const { data: settings, error: settingsErr } = await admin.from("payment_settings")
    .select("slip_auto_verify_enabled").eq("branch_id", branchId).maybeSingle();
  if (settingsErr) throw settingsErr;
  if (settings?.slip_auto_verify_enabled !== true) {
    return { status: "submitted", message: "รับสลิปแล้ว ระบบรอตั้งค่าการตรวจสอบอัตโนมัติ", auto_verified: false };
  }

  if (bytes.length > 4 * 1024 * 1024) {
    const note = "EasySlip รองรับภาพสลิปไม่เกิน 4 MB";
    const now = new Date().toISOString();
    await admin.from("payment_transactions").update({
      status: "rejected", verification_note: note, paid_amount: null,
      verified_by: null, verified_at: now, updated_at: now,
    }).eq("id", tx.id).eq("status", "submitted");
    await admin.from("payment_audit_logs").insert({
      transaction_id: tx.id, order_id: tx.order_id, branch_id: branchId,
      actor_ref: "system:easyslip", action_key: "payment_auto_rejected",
      before_state: { status: "submitted" }, after_state: { status: "rejected", note },
    });
    await admin.from("orders").update({ payment_status: "unpaid" }).eq("id", tx.order_id);
    return { status: "rejected", message: "ไฟล์สลิปมีขนาดเกิน 4 MB กรุณาลดขนาดภาพแล้วส่งใหม่", auto_verified: false };
  }

  const { data: credential, error: credentialErr } = await admin.from("payment_provider_credentials")
    .select("api_key").eq("branch_id", branchId).eq("provider", "easyslip").maybeSingle();
  if (credentialErr) throw credentialErr;
  const apiKey = String(credential?.api_key ?? "").trim();
  if (!apiKey) {
    return { status: "needs_review", message: "ระบบตรวจสอบสลิปยังไม่มี API Key กรุณาส่งสลิปอีกครั้งหลังตั้งค่าระบบ", auto_verified: false };
  }

  let response: Response | null = null;
  let payload: Record<string, any> = {};
  let requestError = "";
  // EasySlip may return SLIP_PENDING while the receiving bank is still publishing
  // the transaction. Retry the SAME uploaded image a few times before asking the
  // customer to do anything. Never treat SLIP_PENDING as an invalid slip.
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const form = new FormData();
      const ext = mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : "webp";
      form.append("image", new Blob([bytes], { type: mime }), "payment-slip." + ext);
      form.append("remark", String(tx.order_number ?? "").slice(0, 255));
      form.append("matchAccount", "true");
      form.append("matchAmount", String(Math.round(Number(tx.expected_amount) * 100) / 100));
      form.append("checkDuplicate", "true");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6500);
      try {
        response = await fetch("https://api.easyslip.com/v2/verify/bank", {
          method: "POST",
          headers: { Authorization: "Bearer " + apiKey },
          body: form,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      payload = await response.json().catch(() => ({}));
      const providerCode = String(payload?.error?.code ?? payload?.code ?? "").toUpperCase();
      const providerMessage = String(payload?.error?.message ?? payload?.message ?? "").toLowerCase();
      // Bangkok Bank and some other banks may publish a valid transfer slip
      // several seconds after the customer submits it. EasySlip can report
      // SLIP_NOT_FOUND / pending during that propagation window.
      const isPending = ["SLIP_PENDING", "TRANSACTION_PENDING", "BANK_PENDING", "PENDING", "SLIP_NOT_FOUND"].includes(providerCode)
        || /pending|not found yet|not available yet|processing|กำลังประมวลผล|ยังไม่พบรายการ/.test(providerMessage);
      const isRetryable = isPending || response.status === 429 || response.status >= 500 || response.status === 404;
      console.info("EasySlip verify attempt", { attempt, http_status: response.status, provider_code: providerCode || null, pending: isPending });
      if (!isRetryable || attempt === maxAttempts) break;
      await new Promise(resolve => setTimeout(resolve, attempt * 2500));
    } catch (error) {
      requestError = error instanceof Error && error.name === "AbortError"
        ? "EasySlip verification timed out"
        : "EasySlip connection failed";
      if (attempt === maxAttempts) break;
      await new Promise(resolve => setTimeout(resolve, attempt * 1200));
    }
  }
  if (!response) {
    const note = requestError || "EasySlip connection failed";
    await admin.from("payment_transactions").update({
      status: "needs_review", verification_note: note, verified_by: null,
      verified_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq("id", tx.id).eq("status", "submitted");
    await admin.from("payment_audit_logs").insert({
      transaction_id: tx.id, order_id: tx.order_id, branch_id: branchId,
      actor_ref: "system:easyslip", action_key: "payment_auto_verification_error",
      before_state: { status: "submitted" }, after_state: { status: "needs_review", note },
    });
    return { status: "needs_review", message: "EasySlip เชื่อมต่อไม่สำเร็จชั่วคราว ระบบเก็บสลิปไว้แล้ว กรุณาลองตรวจสอบอีกครั้งภายหลัง", auto_verified: false };
  }

  const data = payload?.data ?? {};
  const rawSlip = data?.rawSlip ?? {};
  // บันทึกว่า EasySlip ส่งอะไรกลับมาบ้าง (เฉพาะชื่อคีย์ ไม่เก็บข้อมูลลูกค้า)
  // ไว้ดูว่าทำไม matchedAccount ไม่มา จะได้ไม่ต้องเดาอีก
  try {
    console.info("EasySlip payload keys", {
      data: Object.keys(data || {}),
      rawSlip: Object.keys(rawSlip || {}),
      receiver: Object.keys((rawSlip as any)?.receiver ?? {}),
      hasMatchedAccount: !!(data as any)?.matchedAccount,
      isAccountMatched: (data as any)?.isAccountMatched ?? null,
    });
  } catch (_e) { /* log อย่างเดียว ห้ามทำให้การตรวจล้ม */ }
  const verifiedAmount = Number(data?.amountInSlip ?? rawSlip?.amount?.amount);
  const expectedAmount = Math.round(Number(tx.expected_amount) * 100) / 100;
  const transferRef = String(rawSlip?.transRef ?? "").trim();
  const receiverMatch = data?.matchedAccount;
  const transferDate = rawSlip?.date ? new Date(rawSlip.date) : null;
  const currency = String(rawSlip?.amount?.local?.currency ?? "").toUpperCase();
  const countryCode = String(rawSlip?.countryCode ?? "").toUpperCase();

  let rejectionReason = "";
  let transientReason = "";
  let reviewReason = "";   // ตรวจไม่ได้เพราะข้อมูลไม่ครบ — ไม่ใช่ตรวจแล้วไม่ผ่าน
  if (!response.ok || payload?.success !== true) {
    const code = String(payload?.error?.code ?? payload?.code ?? "").toUpperCase();
    const providerMessage = String(payload?.error?.message ?? payload?.message ?? "").toLowerCase();
    const pendingCodes = ["SLIP_PENDING", "TRANSACTION_PENDING", "BANK_PENDING", "PENDING", "SLIP_NOT_FOUND"];
    const terminalCodes = ["DUPLICATE_SLIP", "AMOUNT_MISMATCH", "ACCOUNT_NOT_MATCHED", "INVALID_SLIP", "INVALID_QR"];
    const isPendingResult = pendingCodes.includes(code)
      || /pending|not found yet|not available yet|processing|กำลังประมวลผล|ยังไม่พบรายการ/.test(providerMessage);
    if (isPendingResult) {
      transientReason = String(payload?.error?.message ?? payload?.message ?? "ธนาคารกำลังประมวลผลรายการโอน");
    } else if (terminalCodes.includes(code)) {
      rejectionReason = String(payload?.error?.message ?? "สลิปไม่ถูกต้อง");
    } else if (response.status === 429 || response.status >= 500 || [408, 425].includes(response.status)) {
      transientReason = String(payload?.error?.message ?? ("EasySlip HTTP " + response.status));
    } else if ([400, 404, 422].includes(response.status)) {
      rejectionReason = String(payload?.error?.message ?? "สลิปไม่ถูกต้อง");
    } else {
      transientReason = String(payload?.error?.message ?? ("EasySlip HTTP " + response.status));
    }
  } else if (data?.isDuplicate === true) {
    rejectionReason = "สลิปนี้ถูกใช้ตรวจสอบแล้ว";
  } else if (Number.isFinite(verifiedAmount) && Math.abs(verifiedAmount - expectedAmount) > 0.004) {
    rejectionReason = "ยอดเงินในสลิปไม่ตรงกับยอดคำสั่งซื้อ";
  } else if (data?.isAmountMatched === false) {
    rejectionReason = "ยอดเงินไม่ผ่านการจับคู่";
  } else if (data?.isAccountMatched === false) {
    rejectionReason = "บัญชีผู้รับไม่ตรงกับบัญชีที่ลงทะเบียนไว้ใน EasySlip";
  } else if (transferDate && Number.isFinite(transferDate.getTime())
    && Number.isFinite(Date.parse(String(tx.created_at ?? "")))
    && transferDate.getTime() < Date.parse(String(tx.created_at)) - 5 * 60 * 1000) {
    rejectionReason = "วันเวลาโอนเกิดก่อนสร้างคำสั่งซื้อ";
  } else if (transferDate && Number.isFinite(transferDate.getTime()) && transferDate.getTime() > Date.now() + 5 * 60 * 1000) {
    rejectionReason = "วันเวลาโอนอยู่ในอนาคต";
  } else if (currency && currency !== "THB") {
    rejectionReason = "สกุลเงินในสลิปไม่ใช่ THB";
  } else if (countryCode && countryCode !== "TH") {
    rejectionReason = "รองรับเฉพาะสลิปโอนเงินบาทภายในประเทศไทย";
  }
  // ---- ข้อมูลไม่ครบ ≠ สลิปปลอม ----
  // EasySlip ตอบสำเร็จแปลว่าสลิปจริง สิ่งที่ "ไม่มีข้อมูล" จึงเป็นเรื่องที่ระบบยืนยันแทนคนไม่ได้
  // ไม่ใช่เหตุให้ปฏิเสธเงินของลูกค้าที่โอนมาแล้ว → พักไว้ให้เจ้าของร้านกดยืนยันเอง
  // (matchedAccount จะมีก็ต่อเมื่อผูกบัญชีรับเงินไว้ในแดชบอร์ด EasySlip แล้วเท่านั้น)
  if (!rejectionReason && !transientReason) {
    if (!Number.isFinite(verifiedAmount)) {
      reviewReason = "EasySlip ไม่ได้ส่งยอดเงินในสลิปกลับมา ระบบยืนยันยอดอัตโนมัติไม่ได้";
    } else if (!receiverMatch || !String(receiverMatch?.bankNumber ?? "").trim()) {
      reviewReason = "ยอดเงินตรงแล้ว แต่ EasySlip ยังไม่มีบัญชีผู้รับที่ลงทะเบียนไว้ จึงยืนยันปลายทางอัตโนมัติไม่ได้ · ตั้งค่าบัญชีรับเงินในแดชบอร์ด EasySlip แล้วรายการถัดไปจะผ่านอัตโนมัติ";
    } else if (!transferRef) {
      reviewReason = "สลิปไม่มีเลขอ้างอิงธุรกรรม ระบบกันสลิปซ้ำอัตโนมัติไม่ได้";
    } else if (!transferDate || !Number.isFinite(transferDate.getTime())) {
      reviewReason = "สลิปไม่มีวันเวลาโอนที่อ่านได้";
    }
  }

  if (!rejectionReason && !transientReason && !reviewReason && transferRef) {
    const { data: duplicateRef, error: duplicateErr } = await admin.from("payment_transactions")
      .select("id,order_number").eq("transfer_reference", transferRef).neq("id", tx.id).limit(1).maybeSingle();
    if (duplicateErr) throw duplicateErr;
    if (duplicateRef) rejectionReason = "เลขอ้างอิงธุรกรรมนี้ถูกใช้กับ Order " + duplicateRef.order_number + " แล้ว";
  }

  const now = new Date().toISOString();
  const passed = !rejectionReason && !transientReason && !reviewReason;
  const nextStatus = passed ? "matched" : rejectionReason ? "rejected" : "needs_review";
  const note = passed
    ? "ตรวจสอบอัตโนมัติผ่าน EasySlip: ยอด " + verifiedAmount.toFixed(2) + " บาท / Receiver matched / Duplicate check passed"
    : rejectionReason || reviewReason || ("[AUTO_RETRY] ระบบตรวจสอบอัตโนมัติยังไม่จบ รอตรวจซ้ำ: " + transientReason);
  const updates: Record<string, any> = {
    status: nextStatus, verification_note: note, verified_by: null, verified_at: now, updated_at: now,
    paid_amount: passed ? verifiedAmount : null,
    transfer_reference: passed ? transferRef : null,
    transfer_at: passed ? transferDate!.toISOString() : null,
  };
  const { data: updated, error: updateErr } = await admin.from("payment_transactions")
    .update(updates).eq("id", tx.id).eq("status", "submitted").select("id").maybeSingle();
  if (updateErr) throw updateErr;
  if (!updated) {
    const { data: current } = await admin.from("payment_transactions").select("status").eq("id", tx.id).maybeSingle();
    return { status: current?.status ?? "needs_review", message: "ระบบรับสลิปนี้ไว้แล้ว", auto_verified: current?.status === "matched" };
  }
  const { error: orderErr } = await admin.from("orders")
    .update({ payment_status: passed ? "paid" : rejectionReason ? "unpaid" : "pending_verification" })
    .eq("id", tx.order_id);
  if (orderErr) throw orderErr;
  const { error: auditErr } = await admin.from("payment_audit_logs").insert({
    transaction_id: tx.id, order_id: tx.order_id, branch_id: branchId,
    actor_ref: "system:easyslip",
    action_key: passed ? "payment_auto_verified" : rejectionReason ? "payment_auto_rejected" : "payment_auto_verification_error",
    before_state: { status: "submitted" },
    after_state: {
      status: nextStatus, provider: "easyslip", amount: passed ? verifiedAmount : null,
      transfer_reference: passed ? transferRef : null,
      receiver_bank: passed ? String(receiverMatch?.bank?.shortCode ?? receiverMatch?.bank?.code ?? "") : null,
      receiver_account_last4: passed ? String(receiverMatch?.bankNumber ?? "").replace(/\D/g, "").slice(-4) : null,
      note,
    },
  });
  if (auditErr) throw auditErr;

  if (passed) {
    const paidText = "ได้รับเงินเรียบร้อยแล้วครับ ✅\n"
      + "Order " + String(tx.order_number ?? "") + "\n"
      + "ยอด " + verifiedAmount.toFixed(2) + " บาท\n"
      + "ร้านกำลังเตรียมสินค้าให้ ขอบคุณครับ ☕";
    const pushed = await pushLineText(branchId, String(tx.customer_line_user_id ?? ""), paidText);
    const staff = await notifyStaff("pay",
      "\u2705 \u0e25\u0e39\u0e01\u0e04\u0e49\u0e32\u0e0a\u0e33\u0e23\u0e30\u0e40\u0e07\u0e34\u0e19\u0e41\u0e25\u0e49\u0e27\n"
      + "Order " + String(tx.order_number ?? "") + "\n"
      + "\u0e22\u0e2d\u0e14 " + verifiedAmount.toFixed(2) + " \u0e1a\u0e32\u0e17\n"
      + "\u0e23\u0e30\u0e1a\u0e1a\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e25\u0e34\u0e1b\u0e1c\u0e48\u0e32\u0e19\u0e2d\u0e31\u0e15\u0e42\u0e19\u0e21\u0e31\u0e15\u0e34 \u0e44\u0e21\u0e48\u0e15\u0e49\u0e2d\u0e07\u0e01\u0e14\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19\u0e0b\u0e49\u0e33");
    console.info("payment paid notice", { order_number: String(tx.order_number ?? ""), pushed, staff });
    return { status: "matched", message: "ตรวจสอบสลิปสำเร็จ ระบบยืนยันการชำระเงินแล้ว", auto_verified: true };
  }
  if (rejectionReason) {
    await notifyStaff("pay",
      "\u26a0\ufe0f \u0e2a\u0e25\u0e34\u0e1b\u0e44\u0e21\u0e48\u0e1c\u0e48\u0e32\u0e19\u0e01\u0e32\u0e23\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a\n"
      + "Order " + String(tx.order_number ?? "") + "\n"
      + "\u0e40\u0e2b\u0e15\u0e38\u0e1c\u0e25: " + rejectionReason + "\n"
      + "\u0e40\u0e07\u0e34\u0e19\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e40\u0e02\u0e49\u0e32 \u0e15\u0e49\u0e2d\u0e07\u0e15\u0e34\u0e14\u0e15\u0e48\u0e2d\u0e25\u0e39\u0e01\u0e04\u0e49\u0e32");
    return { status: "rejected", message: "สลิปไม่ผ่านการตรวจสอบ: " + rejectionReason + " กรุณาตรวจสอบและส่งสลิปที่ถูกต้อง", auto_verified: false };
  }
  if (reviewReason) {
    await notifyStaff("pay",
      "\ud83d\udd0e \u0e23\u0e2d\u0e23\u0e49\u0e32\u0e19\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19\u0e01\u0e32\u0e23\u0e0a\u0e33\u0e23\u0e30\u0e40\u0e07\u0e34\u0e19\n"
      + "Order " + String(tx.order_number ?? "") + "\n"
      + (Number.isFinite(verifiedAmount) ? "\u0e22\u0e2d\u0e14 " + verifiedAmount.toFixed(2) + " \u0e1a\u0e32\u0e17\n" : "")
      + reviewReason + "\n"
      + "\u0e40\u0e1b\u0e34\u0e14\u0e2b\u0e25\u0e31\u0e07\u0e23\u0e49\u0e32\u0e19 > QR Payment \u0e40\u0e1e\u0e37\u0e48\u0e2d\u0e15\u0e23\u0e27\u0e08\u0e41\u0e25\u0e30\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19");
    return { status: "needs_review", message: "ระบบได้รับสลิปแล้วและยอดเงินตรงกับคำสั่งซื้อ · รอร้านกดยืนยันอีกครั้ง ไม่ต้องส่งสลิปใหม่", auto_verified: false };
  }
  return { status: "needs_review", message: transientReason.toUpperCase().includes("PENDING") || transientReason.includes("ประมวลผล") ? "ธนาคารยังประมวลผลรายการอยู่ ระบบเก็บสลิปไว้แล้ว กรุณารอสักครู่แล้วกดตรวจสอบอีกครั้ง โดยไม่ต้องส่งสลิปใหม่" : "ระบบตรวจสอบขัดข้องชั่วคราว ระบบเก็บสลิปไว้แล้ว กรุณาลองตรวจสอบอีกครั้งภายหลัง", auto_verified: false };
}

async function handle(body: Obj, req: Request): Promise<Obj> {
  const action = str(body.action, 80);

  if (action === "customer-init") {
    const { claims, order, customer } = await customerContext(body);
    const { data: settings, error: settingsErr } = await admin.from("payment_settings")
      .select("*").eq("branch_id", order.branch_id).maybeSingle();
    if (settingsErr || !settings) throw new Error("ยังไม่ได้ตั้งค่าการรับชำระเงินของสาขา");
    if (!settings.qr_payment_enabled) {
      return { success: true, enabled: false, message: settings.offline_message || "ยืนยันคำสั่งซื้อเรียบร้อยแล้ว กรุณาชำระเงินที่หน้าร้านเมื่อมารับสินค้า" };
    }

    let { data: tx, error: txErr } = await admin.from("payment_transactions")
      .select("*").eq("order_id", order.id).maybeSingle();
    if (txErr) throw txErr;
    if (!tx) {
      const { data: inserted, error: insertErr } = await admin.from("payment_transactions")
        .insert({
          order_id: order.id, branch_id: order.branch_id, order_number: order.order_number,
          customer_name: customer.customer_name || claims.name || "LINE Customer",
          customer_line_user_id: claims.sub, expected_amount: amount(order.total_amount),
          status: "awaiting_payment",
        }).select("*").single();
      if (insertErr) throw insertErr;
      tx = inserted;
      await admin.from("payment_audit_logs").insert({
        transaction_id: tx.id, order_id: order.id, branch_id: order.branch_id,
        actor_ref: "customer:" + claims.sub, action_key: "payment_session_created",
        after_state: { status: tx.status, expected_amount: tx.expected_amount },
      });
    }
    if (tx.status === "matched") {
      return { success: true, enabled: true, already_paid: true, transaction_id: tx.id, amount: tx.expected_amount };
    }
    const lineOaUrl = await resolveLineOaUrl(order.branch_id, str(body.liff_id, 80));
    return {
      success: true, enabled: true, transaction_id: tx.id, amount: tx.expected_amount,
      qr_image_url: settings.qr_image_url || QR_IMAGE_URL,
      customer_message: settings.customer_message || "กรุณาสแกน QR PromptPay และชำระเงินตามยอดคำสั่งซื้อ",
      require_slip: settings.require_slip !== false,
      status: tx.status, line_oa_url: lineOaUrl,
      offline_message: settings.offline_message || "ยืนยันคำสั่งซื้อเรียบร้อยแล้ว กรุณาชำระเงินที่หน้าร้านเมื่อมารับสินค้า",
      note: "ร้านจะตรวจสอบการชำระเงินก่อนยืนยันสถานะ Paid",
    };
  }

  if (action === "customer-update-order") {
    const { claims, order } = await customerContext(body);
    const rawItems = body.items;
    if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 30) {
      throw new Error("กรุณาเลือกสินค้า 1 ถึง 30 รายการ");
    }
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const items = rawItems.map((raw) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("รายการสินค้าไม่ถูกต้อง");
      const item = raw as Obj;
      const productId = str(item.product_id, 80);
      const quantity = Number(item.quantity);
      const optionIds = item.option_ids === undefined ? [] : item.option_ids;
      if (!uuidPattern.test(productId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
        throw new Error("รหัสสินค้าหรือจำนวนสินค้าไม่ถูกต้อง");
      }
      if (!Array.isArray(optionIds) || optionIds.length > 12 || !optionIds.every((id) => typeof id === "string" && uuidPattern.test(id))) {
        throw new Error("ตัวเลือกสินค้าไม่ถูกต้อง");
      }
      return { product_id: productId, quantity, option_ids: optionIds as string[] };
    });
    const { data: updated, error: updateError } = await admin.rpc("update_liff_order_before_payment", {
      p_order_id: order.id,
      p_line_user_id: claims.sub,
      p_items: items,
    });
    if (updateError || !updated?.success) {
      throw new Error(updateError?.message || "ไม่สามารถแก้ไขคำสั่งซื้อได้ กรุณาตรวจสอบสถานะการชำระเงิน");
    }
    const [{ data: tx, error: txError }, { data: settings, error: settingsError }] = await Promise.all([
      admin.from("payment_transactions").select("*").eq("order_id", order.id)
        .eq("customer_line_user_id", claims.sub).maybeSingle(),
      admin.from("payment_settings").select("*").eq("branch_id", order.branch_id).maybeSingle(),
    ]);
    if (txError || !tx || tx.status !== "awaiting_payment") throw new Error("สถานะการชำระเงินเปลี่ยนแปลงแล้ว กรุณารีเฟรชหน้า");
    if (settingsError || !settings || settings.qr_payment_enabled !== true) throw new Error("สาขานี้ปิดรับชำระเงิน QR แล้ว");
    const lineOaUrl = await resolveLineOaUrl(order.branch_id, str(body.liff_id, 80));
    return {
      success: true,
      order: updated,
      payment: {
        success: true, enabled: true, transaction_id: tx.id, amount: tx.expected_amount,
        qr_image_url: settings.qr_image_url || QR_IMAGE_URL,
        customer_message: settings.customer_message || "กรุณาสแกน QR PromptPay และชำระเงินตามยอดคำสั่งซื้อ",
        require_slip: settings.require_slip !== false, status: tx.status, line_oa_url: lineOaUrl,
        offline_message: settings.offline_message || "ยืนยันคำสั่งซื้อเรียบร้อยแล้ว กรุณาชำระเงินที่หน้าร้านเมื่อมารับสินค้า",
        note: "ร้านจะตรวจสอบการชำระเงินก่อนยืนยันสถานะ Paid",
      },
    };
  }

  if (action === "customer-submit-proof") {
    const { claims, order } = await customerContext(body);
    const transactionId = str(body.transaction_id, 80);
    const mime = str(body.mime_type, 80).toLowerCase();
    const base64 = str(body.file_base64, 7_000_000);
    const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (!allowed.has(mime) || !base64) throw new Error("กรุณาแนบสลิปเป็น JPG, PNG หรือ WebP");
    const { data: tx, error: txErr } = await admin.from("payment_transactions")
      .select("*").eq("id", transactionId).eq("order_id", order.id).maybeSingle();
    if (txErr || !tx || tx.customer_line_user_id !== claims.sub) throw new Error("ไม่พบรายการชำระเงินนี้");
    if (tx.status === "matched") throw new Error("รายการนี้ตรวจสอบและยืนยันการชำระเงินแล้ว");
    const bytes = Uint8Array.from(atob(base64.replace(/^data:[^,]+,/, "")), c => c.charCodeAt(0));
    if (!bytes.length || bytes.length > MAX_SLIP_BYTES) throw new Error("ไฟล์สลิปต้องมีขนาดไม่เกิน 5 MB");
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const slipHash = Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2, "0")).join("");
    const { data: duplicateSlip, error: duplicateSlipErr } = await admin.from("payment_transactions")
      .select("id,order_number").eq("slip_sha256", slipHash).neq("id", tx.id).limit(1).maybeSingle();
    if (duplicateSlipErr) throw duplicateSlipErr;
    if (duplicateSlip) throw new Error("ภาพสลิปนี้ถูกส่งใช้กับ Order " + duplicateSlip.order_number + " แล้ว");
    const ext = mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : "webp";
    const path = order.branch_id + "/" + order.id + "/" + crypto.randomUUID() + "." + ext;
    const { error: uploadErr } = await admin.storage.from("payment-proofs").upload(path, bytes, {
      contentType: mime, upsert: false, cacheControl: "3600",
    });
    if (uploadErr) throw uploadErr;
    const before = { status: tx.status, slip_path: tx.slip_path };
    const submittedAt = new Date().toISOString();
    const { error: updateErr } = await admin.from("payment_transactions").update({
      status: "submitted", slip_path: path, slip_sha256: slipHash, transfer_reference: null,
      transfer_at: null, submitted_at: submittedAt, updated_at: submittedAt,
      verification_note: null, paid_amount: null, verified_by: null, verified_at: null,
    }).eq("id", tx.id);
    if (updateErr) throw updateErr;
    const { error: orderUpdateErr } = await admin.from("orders").update({ payment_status: "pending_verification" }).eq("id", order.id);
    if (orderUpdateErr) throw orderUpdateErr;
    const { error: auditErr } = await admin.from("payment_audit_logs").insert({
      transaction_id: tx.id, order_id: order.id, branch_id: order.branch_id,
      actor_ref: "customer:" + claims.sub, action_key: "proof_submitted",
      before_state: before, after_state: { status: "submitted", slip_sha256: slipHash },
    });
    if (auditErr) throw auditErr;
    const result = await runAutoSlipVerification({ ...tx, branch_id: order.branch_id, order_id: order.id, slip_path: path, expected_amount: tx.expected_amount }, bytes, mime);
    return { success: true, status: result.status, auto_verified: result.auto_verified === true, message: result.message };
  }

  const branchIdInput = str(body.branch_id, 80);
  const ctx = await requireAdmin(req, branchIdInput || undefined);

  /* การ "แก้" ตั้งค่ารับชำระเงิน (บัญชี/QR ที่เงินเข้า · คีย์ตรวจสลิป · เปิด-ปิดรับเงิน) = เรื่องของเจ้าของร้าน
     ห้ามกั้นแค่ซ่อนเมนูในหน้าเว็บ เพราะเรียกฟังก์ชันนี้ตรงๆ ได้
     admin-get-settings ยังเปิดให้ผู้จัดการ เพราะหน้า Transactions/Overview อ่านค่านี้ด้วย
     และไม่ได้คืนคีย์ตรวจสลิปออกมา (คืนแค่ว่าตั้งไว้แล้วหรือยัง) */
  const OWNER_ONLY = new Set(["admin-save-settings", "admin-save-slip-verifier", "admin-upload-qr"]);
  if (OWNER_ONLY.has(action) && ctx.staff.role !== "super_admin") throw new Error("ตั้งค่าการรับชำระเงินได้เฉพาะเจ้าของร้าน (Owner)");

  if (action === "admin-upload-qr") {
    const ctx = await requireAdmin(req, str(body.branch_id, 80) || undefined);
    const mime = str(body.mime_type, 80).toLowerCase();
    if (!["image/png", "image/jpeg", "image/webp"].includes(mime)) throw new Error("รองรับไฟล์ PNG / JPG / WebP เท่านั้น");
    const encoded = str(body.file_base64, 8 * 1024 * 1024);
    if (!encoded || encoded.length > 7 * 1024 * 1024) throw new Error("ไฟล์ QR ใหญ่เกิน 5 MB");
    const binary = atob(encoded);
    if (!binary.length || binary.length > MAX_SLIP_BYTES) throw new Error("ไฟล์ QR ใหญ่เกิน 5 MB");
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const ext = mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : "webp";
    const path = ctx.branchId + "/" + crypto.randomUUID() + "." + ext;
    const { error: uploadError } = await admin.storage.from("payment-qr").upload(path, bytes, { contentType: mime, upsert: false, cacheControl: "3600" });
    if (uploadError) throw uploadError;
    const { data: publicData } = admin.storage.from("payment-qr").getPublicUrl(path);
    const qrUrl = publicData.publicUrl;
    const { data: before } = await admin.from("payment_settings").select("*").eq("branch_id", ctx.branchId).maybeSingle();
    const payload = {
      branch_id: ctx.branchId, qr_payment_enabled: before?.qr_payment_enabled === true,
      qr_image_url: qrUrl, customer_message: before?.customer_message || "กรุณาสแกน QR PromptPay และชำระเงินตามยอดคำสั่งซื้อ",
      offline_message: "ยืนยันคำสั่งซื้อเรียบร้อยแล้ว กรุณาชำระเงินที่หน้าร้านเมื่อมารับสินค้า",
      payment_timeout_minutes: before?.payment_timeout_minutes || 20, require_slip: before?.require_slip !== false,
      updated_by: ctx.user.id, updated_at: new Date().toISOString(),
    };
    const { data, error } = await admin.from("payment_settings").upsert(payload, { onConflict: "branch_id" }).select("*").single();
    if (error) throw error;
    await admin.from("payment_audit_logs").insert({
      transaction_id: null, order_id: null, branch_id: ctx.branchId,
      actor_ref: ctx.user.id, action_key: "payment_qr_image_updated",
      before_state: before, after_state: { qr_image_url: qrUrl },
    });
    return { success: true, qr_image_url: qrUrl, settings: data };
  }

  if (action === "admin-get-settings") {
    const { data, error } = await admin.from("payment_settings").select("*").eq("branch_id", ctx.branchId).maybeSingle();
    if (error) throw error;
    const { data: credential, error: credentialErr } = await admin.from("payment_provider_credentials")
      .select("provider,updated_at").eq("branch_id", ctx.branchId).maybeSingle();
    if (credentialErr) throw credentialErr;
    return { success: true, settings: {
      ...(data || {
        branch_id: ctx.branchId, qr_payment_enabled: false, qr_image_url: QR_IMAGE_URL,
        customer_message: "กรุณาสแกน QR PromptPay และชำระเงินตามยอดคำสั่งซื้อ",
        offline_message: "ยืนยันคำสั่งซื้อเรียบร้อยแล้ว กรุณาชำระเงินที่หน้าร้านเมื่อมารับสินค้า",
        payment_timeout_minutes: 20, require_slip: true,
      }),
      slip_auto_verify_enabled: data?.slip_auto_verify_enabled === true,
      slip_verifier_configured: !!credential,
      slip_verifier_provider: credential?.provider || null,
      slip_verifier_updated_at: credential?.updated_at || null,
    } };
  }

  if (action === "admin-save-slip-verifier") {
    const apiKeyInput = str(body.api_key, 500);
    const enabled = body.enabled === true;
    const { data: currentCredential, error: currentCredentialErr } = await admin.from("payment_provider_credentials")
      .select("api_key").eq("branch_id", ctx.branchId).eq("provider", "easyslip").maybeSingle();
    if (currentCredentialErr) throw currentCredentialErr;
    const apiKey = apiKeyInput || String(currentCredential?.api_key || "");
    if (enabled && !apiKey) throw new Error("กรุณาใส่ EasySlip API Key ก่อนเปิดตรวจสอบอัตโนมัติ");
    let providerInfo = null;
    if (apiKey && (apiKeyInput || enabled)) {
      const infoResponse = await fetch("https://api.easyslip.com/v2/info", {
        headers: { Authorization: "Bearer " + apiKey },
      });
      const info = await infoResponse.json().catch(() => ({}));
      if (!infoResponse.ok || info.success !== true || info.data?.branch?.isActive !== true) {
        throw new Error("ตรวจสอบ EasySlip API Key ไม่ผ่าน: " + String(info.error?.message || "API Key ไม่ถูกต้องหรือ Branch ไม่ Active"));
      }
      providerInfo = {
        application_name: info.data?.application?.name || null,
        branch_name: info.data?.branch?.name || null,
        quota_remaining: info.data?.application?.quota?.remaining ?? null,
        product_name: info.data?.product?.name || null,
        expires_at: info.data?.application?.autoRenew?.expiresAt || null,
      };
      if (apiKeyInput) {
        const { error: saveCredentialErr } = await admin.from("payment_provider_credentials").upsert({
          branch_id: ctx.branchId, provider: "easyslip", api_key: apiKey,
          updated_by: ctx.user.id, updated_at: new Date().toISOString(),
        }, { onConflict: "branch_id" });
        if (saveCredentialErr) throw saveCredentialErr;
      }
    }
    const { data: before } = await admin.from("payment_settings").select("*").eq("branch_id", ctx.branchId).maybeSingle();
    const payload = {
      branch_id: ctx.branchId,
      qr_payment_enabled: before?.qr_payment_enabled === true,
      qr_image_url: before?.qr_image_url || QR_IMAGE_URL,
      customer_message: before?.customer_message || "กรุณาสแกน QR PromptPay และชำระเงินตามยอดคำสั่งซื้อ",
      offline_message: before?.offline_message || "ยืนยันคำสั่งซื้อเรียบร้อยแล้ว กรุณาชำระเงินที่หน้าร้านเมื่อมารับสินค้า",
      payment_timeout_minutes: before?.payment_timeout_minutes || 20,
      require_slip: before?.require_slip !== false,
      slip_auto_verify_enabled: enabled,
      updated_by: ctx.user.id, updated_at: new Date().toISOString(),
    };
    const { data: saved, error: saveErr } = await admin.from("payment_settings")
      .upsert(payload, { onConflict: "branch_id" }).select("*").single();
    if (saveErr) throw saveErr;
    await admin.from("payment_audit_logs").insert({
      transaction_id: null, order_id: null, branch_id: ctx.branchId,
      actor_ref: ctx.user.id, action_key: "payment_auto_verification_settings_updated",
      before_state: { enabled: before?.slip_auto_verify_enabled === true },
      after_state: { enabled, provider: "easyslip", provider_info: providerInfo, api_key_updated: !!apiKeyInput },
    });
    const { data: credentialInfo } = await admin.from("payment_provider_credentials")
      .select("provider,updated_at").eq("branch_id", ctx.branchId).maybeSingle();
    return { success: true, settings: {
      ...saved, slip_auto_verify_enabled: enabled,
      slip_verifier_configured: !!credentialInfo,
      slip_verifier_provider: credentialInfo?.provider || null,
      slip_verifier_updated_at: credentialInfo?.updated_at || null,
      slip_verifier_info: providerInfo,
    } };
  }

  if (action === "admin-save-settings") {
    const qrEnabled = body.qr_payment_enabled === true;
    const qrUrl = str(body.qr_image_url || QR_IMAGE_URL, 1000);
    const allowedQrPrefix = SUPABASE_URL + "/storage/v1/object/public/payment-qr/";
    if (!qrUrl.startsWith("https://cafe-order-web-admin-portal.github.io/Line-Order/") && !qrUrl.startsWith(allowedQrPrefix)) {
      throw new Error("QR image URL ไม่ใช่ไฟล์ QR ที่ระบบอนุญาต");
    }
    const { data: before } = await admin.from("payment_settings").select("*").eq("branch_id", ctx.branchId).maybeSingle();
    const payload = {
      branch_id: ctx.branchId, qr_payment_enabled: qrEnabled, qr_image_url: qrUrl,
      customer_message: str(body.customer_message || "กรุณาสแกน QR PromptPay และชำระเงินตามยอดคำสั่งซื้อ", 500),
      offline_message: "ยืนยันคำสั่งซื้อเรียบร้อยแล้ว กรุณาชำระเงินที่หน้าร้านเมื่อมารับสินค้า",
      payment_timeout_minutes: Math.min(240, Math.max(5, Number(body.payment_timeout_minutes || 20))),
      require_slip: body.require_slip !== false, updated_by: ctx.user.id, updated_at: new Date().toISOString(),
    };
    const { data, error } = await admin.from("payment_settings").upsert(payload, { onConflict: "branch_id" }).select("*").single();
    if (error) throw error;
    await admin.from("payment_audit_logs").insert({
      transaction_id: null, order_id: null, branch_id: ctx.branchId,
      actor_ref: ctx.user.id, action_key: "payment_settings_updated",
      before_state: before, after_state: data,
    });
    return { success: true, settings: data };
  }

  if (action === "admin-list") {
    const status = str(body.status, 40);
    let query = admin.from("payment_transactions").select("*,orders:orders(order_status,payment_status,total_amount,created_at)")
      .eq("branch_id", ctx.branchId).order("created_at", { ascending: false }).limit(250);
    if (status && status !== "all") query = query.eq("status", status);
    const { data, error } = await query;
    if (error) throw error;
    const transactionRows = data || [];
    const transactionIds = transactionRows.map(row => row.id);
    let lineSubmittedIds = new Set<string>();
    if (transactionIds.length) {
      const { data: lineEvents, error: lineEventsErr } = await admin.from("payment_audit_logs")
        .select("transaction_id").in("transaction_id", transactionIds)
        .eq("action_key", "proof_submitted_via_line");
      if (lineEventsErr) throw lineEventsErr;
      lineSubmittedIds = new Set((lineEvents || []).map(event => String(event.transaction_id)));
    }
    const rows = await Promise.all(transactionRows.map(async row => ({
      ...row,
      submission_source: lineSubmittedIds.has(String(row.id)) ? "line_oa" : row.slip_path ? "web_upload" : null,
      slip_url: await signedSlip(row.slip_path),
    })));
    return { success: true, transactions: rows };
  }

  if (action === "admin-detail") {
    const id = str(body.transaction_id, 80);
    const { data: row, error } = await admin.from("payment_transactions").select("*")
      .eq("id", id).eq("branch_id", ctx.branchId).maybeSingle();
    if (error || !row) throw new Error("ไม่พบ Transaction");
    const [{ data: audit, error: auditErr }, slipUrl] = await Promise.all([
      admin.from("payment_audit_logs").select("*").eq("transaction_id", id).order("created_at", { ascending: false }),
      signedSlip(row.slip_path),
    ]);
    if (auditErr) throw auditErr;
    const submittedViaLine = (audit || []).some(event => event.action_key === "proof_submitted_via_line");
    return {
      success: true,
      transaction: {
        ...row,
        submission_source: submittedViaLine ? "line_oa" : row.slip_path ? "web_upload" : null,
        slip_url: slipUrl,
      },
      audit: audit || [],
    };
  }

  if (action === "admin-recovery-confirm") {
    const id = str(body.transaction_id, 80);
    const actualPaid = amount(body.paid_amount);
    const transferRef = str(body.transfer_reference, 140);
    const note = str(body.note, 1000);
    const bankConfirmed = body.bank_confirmed === true;
    if (!id || !transferRef || !note || !bankConfirmed) {
      throw new Error("กรุณายืนยันการตรวจสอบเงินเข้าบัญชีจริง พร้อมยอด เลขอ้างอิง และเหตุผลให้ครบถ้วน");
    }
    if (!Number.isFinite(actualPaid) || actualPaid <= 0) throw new Error("ยอดเงินที่ได้รับไม่ถูกต้อง");
    const { data: tx, error: txErr } = await admin.from("payment_transactions").select("*")
      .eq("id", id).eq("branch_id", ctx.branchId).maybeSingle();
    if (txErr || !tx) throw new Error("ไม่พบ Transaction ในสาขาที่รับผิดชอบ");
    if (tx.status === "matched") throw new Error("รายการนี้ยืนยัน Paid แล้ว ไม่อนุญาตให้ยืนยันซ้ำ");
    if (!["submitted", "needs_review", "rejected"].includes(tx.status)) throw new Error("รายการนี้ไม่มีหลักฐานให้กู้คืน");
    if (actualPaid !== amount(tx.expected_amount)) throw new Error("ยอดเงินจริงต้องตรงกับยอด Order ทุกสตางค์");
    const { data: duplicate, error: duplicateErr } = await admin.from("payment_transactions")
      .select("id,order_number").eq("transfer_reference", transferRef).neq("id", id).limit(1).maybeSingle();
    if (duplicateErr) throw duplicateErr;
    if (duplicate) throw new Error("เลขอ้างอิงธุรกรรมนี้ถูกใช้กับ Order " + duplicate.order_number + " แล้ว");
    const before = { status: tx.status, paid_amount: tx.paid_amount, transfer_reference: tx.transfer_reference, verification_note: tx.verification_note };
    const now = new Date().toISOString();
    const recoveryNote = "MANUAL_RECOVERY · ตรวจสอบเงินเข้าบัญชีจริงแล้ว · " + note;
    const { data: updated, error: updateErr } = await admin.from("payment_transactions").update({
      status: "matched", paid_amount: actualPaid, transfer_reference: transferRef,
      verification_note: recoveryNote, verified_by: ctx.user.id, verified_at: now, updated_at: now,
    }).eq("id", id).eq("branch_id", ctx.branchId).neq("status", "matched").select("id").maybeSingle();
    if (updateErr) throw updateErr;
    if (!updated) throw new Error("รายการถูกเปลี่ยนสถานะโดยผู้ใช้อื่นแล้ว กรุณาโหลดข้อมูลใหม่");
    const { error: orderErr } = await admin.from("orders").update({ payment_status: "paid", updated_at: now }).eq("id", tx.order_id);
    if (orderErr) throw orderErr;
    const { error: auditErr } = await admin.from("payment_audit_logs").insert({
      transaction_id: id, order_id: tx.order_id, branch_id: tx.branch_id,
      actor_ref: ctx.user.id, action_key: "payment_manual_recovery_confirmed",
      before_state: before,
      after_state: { status: "matched", paid_amount: actualPaid, transfer_reference: transferRef, note, bank_confirmed: true, recovery_by_role: ctx.staff.role },
    });
    if (auditErr) throw auditErr;
    return { success: true, status: "matched", payment_status: "paid", recovered: true };
  }

  if (action === "admin-review") {
    const id = str(body.transaction_id, 80);
    const decision = str(body.decision, 30);
    const note = str(body.note, 1000);
    if (decision === "matched") throw new Error("การยืนยัน Paid ต้องผ่านระบบตรวจสอบสลิปอัตโนมัติเท่านั้น");
    const actualPaid = amount(body.paid_amount);
    const transferRef = str(body.transfer_reference, 140);
    if (!["matched", "rejected", "needs_review"].includes(decision)) throw new Error("สถานะตรวจสอบไม่ถูกต้อง");
    const { data: tx, error: txErr } = await admin.from("payment_transactions").select("*")
      .eq("id", id).eq("branch_id", ctx.branchId).maybeSingle();
    if (txErr || !tx) throw new Error("ไม่พบ Transaction");
    if (!["submitted", "needs_review", "rejected"].includes(tx.status)) throw new Error("รายการนี้ยังไม่มีสลิปให้ตรวจสอบ");
    if (decision === "matched") {
      if (!Number.isFinite(actualPaid) || actualPaid <= 0 || actualPaid !== amount(tx.expected_amount)) {
        throw new Error("ยอดเงินจริงต้องตรงกับยอด Order ทุกสตางค์ก่อนยืนยัน Paid");
      }
      if (transferRef) {
        const { data: duplicate, error: duplicateErr } = await admin.from("payment_transactions")
          .select("id,order_number").eq("transfer_reference", transferRef).neq("id", id).maybeSingle();
        if (duplicateErr) throw duplicateErr;
        if (duplicate) throw new Error("เลขอ้างอิงธุรกรรมนี้ถูกใช้กับ Order " + duplicate.order_number + " แล้ว");
      }
    }
    const before = { status: tx.status, paid_amount: tx.paid_amount, verification_note: tx.verification_note };
    const updates: Obj = {
      status: decision, verification_note: note || null, updated_at: new Date().toISOString(),
      verified_by: ctx.user.id, verified_at: new Date().toISOString(),
    };
    if (decision === "matched") {
      updates.paid_amount = actualPaid;
      if (transferRef) updates.transfer_reference = transferRef;
    } else {
      updates.paid_amount = null;
    }
    const { error: updateTxErr } = await admin.from("payment_transactions").update(updates).eq("id", id);
    if (updateTxErr) throw updateTxErr;
    const paymentStatus = decision === "matched" ? "paid" : decision === "rejected" ? "unpaid" : "pending_verification";
    const { error: updateOrderErr } = await admin.from("orders").update({ payment_status: paymentStatus }).eq("id", tx.order_id);
    if (updateOrderErr) throw updateOrderErr;
    await admin.from("payment_audit_logs").insert({
      transaction_id: id, order_id: tx.order_id, branch_id: tx.branch_id,
      actor_ref: ctx.user.id, action_key: "payment_" + decision,
      before_state: before, after_state: { status: decision, paid_amount: decision === "matched" ? actualPaid : null, note },
    });
    return { success: true, status: decision, payment_status: paymentStatus };
  }

  throw new Error("UNKNOWN_ACTION");
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  // Internal scheduled retry worker. Authenticate with the existing server-side CRON_KEY;
  // never expose this route to browser-origin requests.
  const url = new URL(req.url);
  if (req.method === "POST" && url.searchParams.get("__retry") === "1") {
    try {
      const body = JSON.parse(await req.text() || "{}");
      const { data: authorized, error: cronErr } = await admin.rpc("verify_backoffice_cron_key", { p_key: String(body.k || "") });
      if (cronErr || authorized !== true) return reply(null, 403, { success: false, error: "cron_unauthorized" });
      const { data: candidates, error: listErr } = await admin.from("payment_transactions")
        .select("*,orders!inner(order_status)").eq("status", "needs_review")
        .not("orders.order_status", "in", "(cancelled,completed)")
        .or("verification_note.ilike.%AUTO_RETRY%,verification_note.ilike.%SLIP_PENDING%,verification_note.ilike.%TRANSACTION_PENDING%,verification_note.ilike.%BANK_PENDING%,verification_note.ilike.%SLIP_NOT_FOUND%,verification_note.ilike.%EasySlip connection%,verification_note.ilike.%timed out%")
        .lt("updated_at", new Date(Date.now() - 45000).toISOString())
        .order("updated_at", { ascending: true }).limit(20);
      if (listErr) throw listErr;
      let checked = 0, paid = 0, stillPending = 0, errors = 0;
      for (const candidate of candidates || []) {
        // Cap retries to avoid endless provider calls; every retry is auditable.
        const { count: attempts, error: countErr } = await admin.from("payment_audit_logs")
          .select("id", { count: "exact", head: true }).eq("transaction_id", candidate.id)
          .in("action_key", ["payment_auto_verification_error"]);
        if (countErr) throw countErr;
        if ((attempts || 0) >= 8) continue;
        const { data: claimed, error: claimErr } = await admin.from("payment_transactions")
          .update({ status: "submitted", updated_at: new Date().toISOString() })
          .eq("id", candidate.id).eq("status", "needs_review").select("*").maybeSingle();
        if (claimErr) throw claimErr;
        if (!claimed) continue;
        // ออเดอร์อาจถูกยกเลิกระหว่างที่ธนาคารยังไม่เผยแพร่รายการ
        // ห้ามบันทึกว่าได้รับเงินและห้ามส่ง LINE บอกลูกค้าให้กับออเดอร์ที่ยกเลิกไปแล้ว
        const { data: orderRow } = await admin.from("orders")
          .select("order_status").eq("id", claimed.order_id).maybeSingle();
        const orderStatus = String(orderRow?.order_status ?? "");
        if (["cancelled", "completed"].includes(orderStatus)) {
          const stopNote = "ออเดอร์" + (orderStatus === "cancelled" ? "ถูกยกเลิก" : "ปิดงานแล้ว")
            + "ก่อนระบบตรวจสลิปเสร็จ · ระบบหยุดตรวจและไม่บันทึกรับเงิน";
          await admin.from("payment_transactions").update({
            status: "expired", verification_note: stopNote, paid_amount: null,
            updated_at: new Date().toISOString(),
          }).eq("id", claimed.id).eq("status", "submitted");
          await admin.from("payment_audit_logs").insert({
            transaction_id: claimed.id, order_id: claimed.order_id, branch_id: claimed.branch_id,
            actor_ref: "system:easyslip-retry", action_key: "payment_expired_order_cancelled",
            before_state: { status: "needs_review" },
            after_state: { status: "expired", order_status: orderStatus, note: stopNote },
          });
          continue;
        }
        checked++;
        try {
          if (!claimed.slip_path) throw new Error("missing_slip_path");
          const { data: file, error: fileErr } = await admin.storage.from("payment-proofs").download(claimed.slip_path);
          if (fileErr || !file) throw fileErr || new Error("slip_download_failed");
          const bytes = new Uint8Array(await file.arrayBuffer());
          const ext = String(claimed.slip_path).split(".").pop()?.toLowerCase();
          const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
          const result = await runAutoSlipVerification(claimed, bytes, mime);
          if (result.status === "matched") paid++;
          else if (result.status === "needs_review") stillPending++;
        } catch (e) {
          errors++;
          const note = "[AUTO_RETRY] Background retry error: " + String((e as Error).message || e).slice(0, 250);
          await admin.from("payment_transactions").update({ status: "needs_review", verification_note: note, updated_at: new Date().toISOString() })
            .eq("id", claimed.id).eq("status", "submitted");
          await admin.from("payment_audit_logs").insert({
            transaction_id: claimed.id, order_id: claimed.order_id, branch_id: claimed.branch_id,
            actor_ref: "system:easyslip-retry", action_key: "payment_auto_verification_error",
            before_state: { status: "submitted" }, after_state: { status: "needs_review", note },
          });
        }
      }
      console.info("payment background retry", { checked, paid, stillPending, errors });
      return reply(null, 200, { success: true, checked, paid, still_pending: stillPending, errors });
    } catch (e) {
      console.error("payment background retry failed", e);
      return reply(null, 500, { success: false, error: "retry_worker_failed" });
    }
  }
  if (req.method !== "POST" || !origin || !ALLOWED_ORIGINS.has(origin)) {
    return reply(origin, 403, { success: false, error: "origin_not_allowed" });
  }
  try {
    const raw = await req.text();
    if (raw.length > 8_000_000) return reply(origin, 413, { success: false, error: "request_too_large" });
    const body = JSON.parse(raw) as Obj;
    const result = await handle(body, req);
    return reply(origin, 200, result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "payment_service_error";
    const status = message.includes("SESSION") || message.includes("ACCESS_DENIED") || message.includes("SCOPE_DENIED") || message.includes("LINE_ID_TOKEN_INVALID") ? 401 : 400;
    console.error("payment-portal:", message);
    return reply(origin, status, { success: false, error: message });
  }
});
