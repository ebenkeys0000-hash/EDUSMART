import {
  EDUSMART_SUPPORT_EMAIL,
  EDUSMART_WHATSAPP_DIGITS,
  SupportDispatchInfo,
  SupportInquiryPayload,
  buildSupportMailtoUrl,
  buildSupportWhatsAppUrl,
  formatSupportPlainText,
} from '../lib/supportContacts.ts';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function dispatchSupportNotification(
  payload: SupportInquiryPayload
): Promise<SupportDispatchInfo> {
  const targetEmail =
    (process.env.SUPPORT_NOTIFICATION_EMAIL || '').trim() || EDUSMART_SUPPORT_EMAIL;
  const rawWhatsapp =
    (process.env.WHATSAPP_RECIPIENT_NUMBER || '').trim() || EDUSMART_WHATSAPP_DIGITS;
  const targetWhatsapp = rawWhatsapp.replace(/\D/g, '') || EDUSMART_WHATSAPP_DIGITS;

  const mailtoUrl = buildSupportMailtoUrl(payload, targetEmail);
  const whatsappUrl = buildSupportWhatsAppUrl(payload, targetWhatsapp);
  const plainText = formatSupportPlainText(payload);

  let emailSentServerSide = false;
  let whatsappSentServerSide = false;

  const tasks: Promise<void>[] = [];

  // 1. Resend Email API (automatic unattended delivery to ebenkeys0000@gmail.com)
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) {
    const fromEmail =
      (process.env.SUPPORT_FROM_EMAIL || '').trim() ||
      'EDUSMART Support <onboarding@resend.dev>';
    const subjectLine = `[EDUSMART] ${payload.subject}${payload.schoolName ? ` — ${payload.schoolName}` : ''}`;
    const safeHtml = `
      <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;color:#0F2744;">
        <div style="background:#0F2744;color:#ffffff;padding:18px 24px;border-radius:12px 12px 0 0;">
          <h2 style="margin:0;font-size:18px;">EDUSMART — Nouvelle demande d'assistance</h2>
          ${payload.ticketId ? `<p style="margin:4px 0 0;font-size:12px;opacity:0.85;">Ticket #${escapeHtml(String(payload.ticketId))}</p>` : ''}
        </div>
        <div style="border:1px solid #E2E8F0;border-top:none;padding:20px 24px;border-radius:0 0 12px 12px;background:#ffffff;">
          <p style="margin:0 0 8px;"><strong>Objet :</strong> ${escapeHtml(payload.subject)}</p>
          <p style="margin:0 0 8px;"><strong>Demandeur :</strong> ${escapeHtml(payload.fullName || 'Non précisé')}</p>
          <p style="margin:0 0 8px;"><strong>Établissement :</strong> ${escapeHtml(payload.schoolName || 'Non précisé')}</p>
          <p style="margin:0 0 8px;"><strong>Email :</strong> ${escapeHtml(payload.email)}</p>
          <p style="margin:0 0 16px;"><strong>Téléphone / WhatsApp :</strong> ${escapeHtml(payload.phone || 'Non précisé')}</p>
          <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:14px;white-space:pre-wrap;line-height:1.5;">${escapeHtml(payload.message)}</div>
        </div>
      </div>
    `;

    tasks.push(
      (async () => {
        try {
          const response = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${resendKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: fromEmail,
              to: [targetEmail],
              reply_to: payload.email,
              subject: subjectLine,
              text: plainText,
              html: safeHtml,
            }),
            signal: AbortSignal.timeout(6000),
          });
          if (response.ok) {
            emailSentServerSide = true;
          } else {
            const errBody = await response.text().catch(() => '');
            console.error('Resend email dispatch failed:', response.status, errBody);
          }
        } catch (err) {
          console.error('Resend email dispatch error:', err);
        }
      })()
    );
  }

  // 2. Meta WhatsApp Cloud API (official automated WhatsApp push to +229 01 95 44 16 02)
  const waToken = (process.env.WHATSAPP_CLOUD_API_TOKEN || '').trim();
  const waPhoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  if (waToken && waPhoneId) {
    tasks.push(
      (async () => {
        try {
          const response = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(waPhoneId)}/messages`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${waToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                messaging_product: 'whatsapp',
                recipient_type: 'individual',
                to: targetWhatsapp,
                type: 'text',
                text: {
                  preview_url: false,
                  body: plainText.slice(0, 4000),
                },
              }),
              signal: AbortSignal.timeout(6000),
            }
          );
          if (response.ok) {
            whatsappSentServerSide = true;
          } else {
            const errBody = await response.text().catch(() => '');
            console.error('WhatsApp Cloud API dispatch failed:', response.status, errBody);
          }
        } catch (err) {
          console.error('WhatsApp Cloud API dispatch error:', err);
        }
      })()
    );
  }

  // 3. CallMeBot WhatsApp API (optional simple WhatsApp push for personal WhatsApp numbers)
  const callMeBotKey = (process.env.CALLMEBOT_API_KEY || '').trim();
  if (callMeBotKey && !whatsappSentServerSide) {
    tasks.push(
      (async () => {
        try {
          const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(
            targetWhatsapp
          )}&text=${encodeURIComponent(plainText.slice(0, 1500))}&apikey=${encodeURIComponent(
            callMeBotKey
          )}`;
          const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
          if (response.ok) {
            whatsappSentServerSide = true;
          } else {
            const errBody = await response.text().catch(() => '');
            console.error('CallMeBot WhatsApp dispatch failed:', response.status, errBody);
          }
        } catch (err) {
          console.error('CallMeBot WhatsApp dispatch error:', err);
        }
      })()
    );
  }

  // 4. Optional automation webhook (Zapier / Make / n8n / custom SMTP relay)
  const webhookUrl = (process.env.SUPPORT_WEBHOOK_URL || '').trim();
  if (webhookUrl) {
    tasks.push(
      (async () => {
        try {
          const response = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event: 'edusmart.support_request',
              targetEmail,
              targetWhatsapp: `+${targetWhatsapp}`,
              ...payload,
              formattedMessage: plainText,
              createdAt: new Date().toISOString(),
            }),
            signal: AbortSignal.timeout(6000),
          });
          if (!response.ok) {
            console.error('Support webhook dispatch failed:', response.status);
          }
        } catch (err) {
          console.error('Support webhook dispatch error:', err);
        }
      })()
    );
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return {
    targetEmail,
    targetWhatsapp: `+${targetWhatsapp}`,
    emailSentServerSide,
    whatsappSentServerSide,
    mailtoUrl,
    whatsappUrl,
  };
}
