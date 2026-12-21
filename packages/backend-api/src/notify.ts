/**
 * Email notifications (optional). Set SMTP_URL (e.g. smtps://user:pass@smtp.example.com:465),
 * MAIL_FROM and ESCALATION_NOTIFY_TO to have mentors emailed when a teacher
 * escalates. Without them nothing is sent; tickets still appear in the admin
 * Mentor queue. WhatsApp can be added later behind the same function.
 */
import nodemailer, { Transporter } from 'nodemailer';
import { config } from './config.js';

let transport: Transporter | null = null;
function mailer() {
  if (!config.smtpUrl || !config.mailFrom) return null;
  transport ??= nodemailer.createTransport(config.smtpUrl);
  return transport;
}

export async function notifyEscalation(session: any, summary: string): Promise<void> {
  const t = mailer();
  if (!t || !config.escalationNotifyTo) return;
  await t.sendMail({
    from: config.mailFrom,
    to: config.escalationNotifyTo,
    subject: 'Guru Sikshan: a teacher asked for a mentor',
    text: `A teacher escalated a conversation.\n\nQuestion: ${session.question}\n\nSummary: ${summary}\n\n` +
      `Open the Mentor queue: ${config.publicAppUrl}/admin/mentor-queue\n`,
  });
}
