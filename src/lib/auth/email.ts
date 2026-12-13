import "server-only";
import { getEnv } from "@/lib/db/client";

/*
 * Transactional e-mail through Brevo's HTTP API. The API key is a Worker
 * secret (BREVO_API_KEY) — set with `wrangler secret put`, never committed.
 */

export interface Email {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export async function sendEmail(email: Email): Promise<boolean> {
  const env = getEnv();
  const apiKey = env.BREVO_API_KEY;
  if (!apiKey) {
    console.error("sendEmail: BREVO_API_KEY is not configured");
    return false;
  }
  try {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        sender: { email: env.EMAIL_FROM || "no-reply@al-tomoh.com", name: env.EMAIL_FROM_NAME || "مكتبة الطموح" },
        to: [{ email: email.to }],
        subject: email.subject,
        htmlContent: email.html,
        textContent: email.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      console.error("sendEmail: Brevo responded", res.status, (await res.text()).slice(0, 300));
      return false;
    }
    return true;
  } catch (err) {
    console.error("sendEmail failed", err instanceof Error ? err.message : err);
    return false;
  }
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function layout(siteUrl: string, inner: string) {
  return `<!doctype html>
<html dir="rtl" lang="ar">
  <body style="margin:0;padding:0;background:#f9f4ec;font-family:'Segoe UI',Tahoma,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f9f4ec;padding:32px 12px;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden;box-shadow:0 8px 30px rgba(20,28,64,0.08);">
          <tr><td style="background:#141c40;padding:36px 32px;text-align:center;">
            <img src="${siteUrl}/logo.png" width="72" height="72" alt="الطموح" style="display:inline-block;border-radius:18px;" />
            <div style="margin-top:14px;color:#f9f4ec;font-size:22px;font-weight:700;letter-spacing:.5px;">مكتبة الطموح</div>
            <div style="margin-top:4px;color:#ee7124;font-size:12px;letter-spacing:3px;text-transform:uppercase;">Al-Tomoh Bookstore</div>
          </td></tr>
          ${inner}
          <tr><td style="padding:26px 36px 32px;text-align:center;">
            <p style="margin:14px 0 0;color:#c2c7d0;font-size:11px;">© مكتبة الطموح — Al-Tomoh Bookstore</p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

export function verificationEmail(to: string, code: string, siteUrl: string): Email {
  const html = layout(
    siteUrl,
    `<tr><td style="padding:36px 36px 8px;text-align:right;">
        <h1 style="margin:0 0 12px;color:#141c40;font-size:20px;">أهلًا بك في مكتبة الطموح</h1>
        <p style="margin:0 0 8px;color:#3c4a63;font-size:15px;line-height:1.9;">لتفعيل حسابك، أدخِل رمز التأكيد التالي في صفحة إنشاء الحساب:</p>
      </td></tr>
      <tr><td style="padding:8px 36px 20px;text-align:center;">
        <div style="display:inline-block;background:#f9f4ec;border:1px solid #f1e7d8;border-radius:14px;padding:18px 36px;">
          <span dir="ltr" style="color:#141c40;font-size:34px;font-weight:700;letter-spacing:10px;font-family:'Courier New',monospace;">${escapeHtml(code)}</span>
        </div>
        <p style="margin:14px 0 0;color:#8a93a6;font-size:12px;line-height:1.7;">
          الرمز صالح لمدة ساعة واحدة. لا تُشاركه مع أحد.<br />This code expires in one hour — keep it to yourself.
        </p>
      </td></tr>
      <tr><td style="padding:0 36px;"><div style="height:1px;background:#f1e7d8;"></div></td></tr>
      <tr><td style="padding:20px 36px 0;text-align:center;">
        <p style="margin:0;color:#a7adba;font-size:12px;line-height:1.7;">
          لم تُنشئ هذا الحساب؟ يمكنك تجاهل هذه الرسالة بأمان.<br />If you didn't create an account, you can safely ignore this email.
        </p>
      </td></tr>`
  );
  const text = `رمز تأكيد حسابك في مكتبة الطموح: ${code}\nالرمز صالح لمدة ساعة.\n\nYour Al-Tomoh confirmation code: ${code}`;
  return { to, subject: `رمز التأكيد: ${code} — مكتبة الطموح`, html, text };
}

export function resetPasswordEmail(to: string, link: string, siteUrl: string): Email {
  const safe = escapeHtml(link);
  const html = layout(
    siteUrl,
    `<tr><td style="padding:36px 36px 8px;text-align:right;">
        <h1 style="margin:0 0 12px;color:#141c40;font-size:20px;">إعادة تعيين كلمة المرور</h1>
        <p style="margin:0 0 8px;color:#3c4a63;font-size:15px;line-height:1.9;">وصلنا طلب لإعادة تعيين كلمة مرور حسابك. اضغط الزر التالي لاختيار كلمة مرور جديدة (الرابط صالح لمدة ساعة واحدة):</p>
      </td></tr>
      <tr><td style="padding:12px 36px 24px;text-align:center;">
        <a href="${safe}" style="display:inline-block;background:#ee7124;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:13px 38px;border-radius:12px;">اختيار كلمة مرور جديدة</a>
        <p dir="ltr" style="margin:16px 0 0;color:#8a93a6;font-size:11px;line-height:1.6;word-break:break-all;">${safe}</p>
      </td></tr>
      <tr><td style="padding:0 36px;"><div style="height:1px;background:#f1e7d8;"></div></td></tr>
      <tr><td style="padding:20px 36px 0;text-align:center;">
        <p style="margin:0;color:#a7adba;font-size:12px;line-height:1.7;">
          لم تطلب ذلك؟ تجاهل هذه الرسالة وستبقى كلمة مرورك كما هي.<br />Didn't ask for this? Ignore this email — your password stays the same.
        </p>
      </td></tr>`
  );
  const text = `لإعادة تعيين كلمة مرور حسابك في مكتبة الطموح افتح الرابط التالي (صالح لساعة):\n${link}\n\nReset your Al-Tomoh password: ${link}`;
  return { to, subject: "إعادة تعيين كلمة المرور — مكتبة الطموح", html, text };
}
