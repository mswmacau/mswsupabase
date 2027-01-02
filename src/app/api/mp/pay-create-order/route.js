// app/api/mp/pay-create-order/route.js
// 下单 —— 双模式
//
// WECHAT_PAY_DEMO=true  → 演示模式：只建单，返回 mode:'demo'，前端弹自制支付面板
// 其余（未设／空字串／其他值）→ 正式模式：调微信支付 V3 JSAPI 统一下单，返回 payParams
//
// 【fail-closed（ISSUE-05）】演示模式只认「明确等于 'true'」。
//   旧写法 `process.env.WECHAT_PAY_DEMO || 'true'` 在「忘记设」时会**预设开演示**，
//   等于任何人都能用自制面板把订单标成已付——这正是线上最危险的 fail-open。
//   现在与 pay-mock-confirm 同口径：没设＝正式模式；正式模式缺任何 WXPAY_* 组态，
//   在**建单之前**就回 400，不会留下 orphan 订单。
//
// ⚠️ 安全铁律：paySign 只能在服务端用商戶私鑰生成，前端永不接触私鑰（E-04）
// 官方文档：https://pay.weixin.qq.com/docs/merchant/apis/mini-program-payment/direct-jsons/jsapi-prepay.html
// 需以微信支付商户平台最新文档核实

import crypto from 'node:crypto';
import { requireMember } from '@/lib/mp/auth.js';
import { db } from '@/lib/mp/db.js';
import { T, F, toEvent } from '@/lib/mp/schema.js';
import { createOrder } from '@/lib/mp/orders.js';
import { ok, fail, failFromError, bizError } from '@/lib/mp/respond.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const isDemoMode = () => process.env.WECHAT_PAY_DEMO === 'true';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request) {
  try {
    const { member, row } = await requireMember(request);
    const body = await request.json().catch(() => ({}));
    const { eventId, requestId, orderId: existOrderId } = body || {};

    const sb = db();
    let order = null;
    let subject = 'MSW 活動報名費';
    let amount = 0;

    /*
     * 正式模式的前置檢查（必須在 createOrder 之前）：
     *   ① 支付組態齊全（缺 MP_APPID／WXPAY_* → 400，不建单）
     *   ② openid 有值（沒有就無法 JSAPI 下單）
     * 這兩項原本都在建单之后才检查，导致「设定没齐」时会先产生一笔 pending 订单，
     * 会员重试就多一笔——对帐最讨厌的那种脏数据。
     */
    const demo = isDemoMode();
    let cfg = null;
    let openid = null;
    if (!demo) {
      cfg = readPayConfig();
      openid = row[F.member.openid];
      if (!openid) {
        throw bizError('INVALID_PARAM', '缺少 openid，請重新登入後再試', 400);
      }
    }

    // ---------- 情况一：已有订单（报名后再来支付）----------
    if (existOrderId) {
      const { data } = await sb.from('mp_orders').select('*').eq('id', existOrderId).maybeSingle();
      if (!data) throw bizError('INVALID_PARAM', '訂單不存在', 404);
      if (String(data.member_id) !== String(member.id)) {
        throw bizError('UNAUTHORIZED', '無權操作此訂單', 403);
      }
      if (data.status === 'paid') throw bizError('INVALID_PARAM', '此訂單已支付', 400);
      order = data;
      subject = data.subject || subject;
      amount = data.amount;
    } else {
      // ---------- 情况二：按活动下单 ----------
      const eventIdStr = typeof eventId === 'string' ? eventId.trim() : '';
      if (!eventIdStr) throw bizError('INVALID_PARAM', '缺少 eventId 或 orderId');
      if (!UUID_RE.test(eventIdStr)) throw bizError('INVALID_PARAM', '活動參數不正確', 400);

      const { data: ev, error: eErr } = await sb
        .from(T.events)
        .select('*')
        .eq(F.event.id, eventIdStr)
        .maybeSingle();
      if (eErr) throw eErr;
      if (!ev) throw bizError('INVALID_PARAM', '活動不存在', 404);
      if (ev[F.event.status] !== 'published' || ev.series === 'race') {
        throw bizError('EVENT_CLOSED', '此活動暫未開放報名', 409);
      }

      const event = toEvent(ev);
      if (event.capacity > 0) {
        const { count, error: countErr } = await sb
          .from(T.registrations)
          .select('*', { count: 'exact', head: true })
          .eq('event_id', eventIdStr)
          .in('status', ['registered', 'cancel_requested']);
        if (countErr) throw countErr;
        if ((count ?? 0) >= event.capacity) {
          throw bizError('EVENT_FULL', '名額已滿', 409);
        }
      }

      /*
       * ISSUE-95：演示模式原本也會呼叫 createOrder → 在 mp_orders 留下一筆
       * 永遠不會付款的 pending 訂單（孤兒單）。對帳時最難解釋的就是這種。
       * 演示模式只需要「看起來像一張單」給前端走流程，不需要真的寫 DB。
       */
      if (demo) {
        subject = `${event.title} 報名費`;
        amount = event.fee;
        order = { id: `demo_${Date.now()}`, subject, amount };
      } else {
        order = await createOrder({
          memberId: member.id,
          eventId: eventIdStr,
          amount: event.fee,
          subject: `${event.title} 報名費`,
          requestId: requestId || `pay_${member.id}_${eventIdStr}`,
        });
        subject = order.subject;
        amount = order.amount;
      }
    }

    // ---------- 演示模式 ----------
    if (demo) {
      return ok({
        mode: 'demo',
        orderId: order.id,
        amount,
        subject,
      });
    }

    // ---------- 正式模式：微信支付 V3 JSAPI ----------
    // 组态与 openid 已在上方检查过（cfg / openid 一定非空）
    const outTradeNo = String(order.id).replace(/-/g, '').slice(0, 32);
    const path = '/v3/pay/transactions/jsapi';
    const reqBody = {
      appid: cfg.appid,
      mchid: cfg.mchid,
      description: subject.slice(0, 127),
      out_trade_no: outTradeNo,
      notify_url: cfg.notifyUrl,
      amount: { total: amount, currency: 'CNY' },
      payer: { openid },
    };
    const bodyStr = JSON.stringify(reqBody);

    const authHeader = buildAuthHeader({
      method: 'POST',
      path,
      body: bodyStr,
      mchid: cfg.mchid,
      serialNo: cfg.serialNo,
      privateKey: cfg.privateKey,
    });

    const wxRes = await fetch(`https://api.mch.weixin.qq.com${path}`, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: bodyStr,
    });

    const wxData = await wxRes.json();
    if (!wxData.prepay_id) {
      console.error('[mp-pay] 統一下單失敗', wxData);
      return fail('INTERNAL', `下單失敗：${wxData.message || wxData.code || '未知錯誤'}`, 400);
    }

    // 生成前端调起支付所需参数
    const timeStamp = String(Math.floor(Date.now() / 1000));
    const nonceStr = crypto.randomBytes(16).toString('hex');
    const pkg = `prepay_id=${wxData.prepay_id}`;
    const paySign = rsaSign(
      `${cfg.appid}\n${timeStamp}\n${nonceStr}\n${pkg}\n`,
      cfg.privateKey
    );

    // 记录 prepay_id，便于对账
    await sb.from('mp_orders').update({ transaction_id: wxData.prepay_id }).eq('id', order.id);

    return ok({
      mode: 'real',
      orderId: order.id,
      amount,
      subject,
      payParams: {
        timeStamp,
        nonceStr,
        package: pkg,
        signType: 'RSA',
        paySign,
      },
    });
  } catch (e) {
    return failFromError(e);
  }
}

// ---------- 微信支付 V3 签名工具 ----------

function readPayConfig() {
  const env = process.env;
  const missing = [];
  if (!env.MP_APPID) missing.push('MP_APPID');
  if (!env.WXPAY_MCHID) missing.push('WXPAY_MCHID');
  if (!env.WXPAY_SERIAL_NO) missing.push('WXPAY_SERIAL_NO');
  if (!env.WXPAY_PRIVATE_KEY) missing.push('WXPAY_PRIVATE_KEY');
  if (!env.WXPAY_NOTIFY_URL) missing.push('WXPAY_NOTIFY_URL');
  if (missing.length) {
    // 400 而不是 500：这是「站方尚未完成设定」，不是伺服器故障；
    // 而且必须在建单之前抛出，才不会留下没办法付的订单。
    throw bizError('PAY_NOT_CONFIGURED', `支付設定未完成：缺少 ${missing.join('、')}`, 400);
  }
  return {
    appid: env.MP_APPID,
    mchid: env.WXPAY_MCHID,
    serialNo: env.WXPAY_SERIAL_NO,
    notifyUrl: env.WXPAY_NOTIFY_URL,
    privateKey: String(env.WXPAY_PRIVATE_KEY).replace(/\\n/g, '\n'),
  };
}

function rsaSign(message, privateKey) {
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(message);
  return sign.sign(privateKey, 'base64');
}

function buildAuthHeader({ method, path, body, mchid, serialNo, privateKey }) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonceStr = crypto.randomBytes(16).toString('hex');
  const message = `${method}\n${path}\n${timestamp}\n${nonceStr}\n${body}\n`;
  const signature = rsaSign(message, privateKey);
  return (
    'WECHATPAY2-SHA256-RSA2048 ' +
    `mchid="${mchid}",` +
    `nonce_str="${nonceStr}",` +
    `signature="${signature}",` +
    `timestamp="${timestamp}",` +
    `serial_no="${serialNo}"`
  );
}
