export const EDUSMART_SUPPORT_EMAIL = 'ebenkeys0000@gmail.com';
export const EDUSMART_SUPPORT_PHONE_DISPLAY = '+229 01 95 44 16 02';
export const EDUSMART_SUPPORT_PHONE_E164 = '+2290195441602';
export const EDUSMART_WHATSAPP_DIGITS = '2290195441602';

export interface SupportInquiryPayload {
  source: 'landing_page' | 'school_portal';
  fullName: string;
  schoolName?: string;
  email: string;
  phone?: string;
  subject: string;
  message: string;
  ticketId?: number;
}

export interface SupportDispatchInfo {
  targetEmail: string;
  targetWhatsapp: string;
  emailSentServerSide: boolean;
  whatsappSentServerSide: boolean;
  mailtoUrl: string;
  whatsappUrl: string;
}

export function formatSupportPlainText(payload: SupportInquiryPayload): string {
  const originLabel =
    payload.source === 'landing_page'
      ? "Page d'accueil EDUSMART (Demande d'assistance / démo)"
      : 'Portail École EDUSMART (Support technique)';

  const lines = [
    `[EDUSMART] ${payload.subject}`,
    payload.ticketId ? `Ticket #${payload.ticketId}` : null,
    `Origine : ${originLabel}`,
    `Nom : ${payload.fullName || 'Non précisé'}`,
    `Établissement : ${payload.schoolName || 'Non précisé'}`,
    `Email demandeur : ${payload.email}`,
    `Téléphone / WhatsApp demandeur : ${payload.phone || 'Non précisé'}`,
    '',
    'Message :',
    payload.message,
  ].filter((line): line is string => line !== null);

  return lines.join('\n');
}

export function buildSupportMailtoUrl(
  payload: SupportInquiryPayload,
  targetEmail: string = EDUSMART_SUPPORT_EMAIL
): string {
  const subject = `[EDUSMART] ${payload.subject}${payload.schoolName ? ` — ${payload.schoolName}` : ''}`;
  const body = formatSupportPlainText(payload);
  return `mailto:${encodeURIComponent(targetEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function buildSupportWhatsAppUrl(
  payload: SupportInquiryPayload,
  targetDigits: string = EDUSMART_WHATSAPP_DIGITS
): string {
  const digits = targetDigits.replace(/\D/g, '') || EDUSMART_WHATSAPP_DIGITS;
  const text = formatSupportPlainText(payload);
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
