/**
 * CPD hours (Phase 6).
 *
 * What counts (agree this with your DIET; the numbers are env settings):
 *   - assistant sessions: active time only. Gaps between messages longer than
 *     CPD_SESSION_GAP_CAP_MINUTES count as that cap, so a chat left open
 *     overnight does not earn hours.
 *   - completed trainings: CPD_TRAINING_MINUTES each.
 * Each source is logged once (unique source + ref_id), so re-ending a session
 * or re-completing a training updates rather than double counts.
 */
import crypto from 'crypto';
import PDFDocument from 'pdfkit';
import { supabase } from './supabaseClient.js';
import { config } from './config.js';

export async function recordSessionCpd(session: any): Promise<void> {
  if (!session?.ended_at) return;
  const minutes = Math.max(1, Math.round((session.active_seconds || 0) / 60));
  await supabase.from('cpd_log').upsert({
    teacher_id: session.teacher_id, source: 'session', ref_id: session.id, minutes,
    activity_date: String(session.ended_at).slice(0, 10),
    description: `Assistant session: ${String(session.question).slice(0, 120)}`,
  }, { onConflict: 'source,ref_id' });
}

export async function recordTrainingCpd(teacherId: string, trainingId: string, title: string): Promise<void> {
  await supabase.from('cpd_log').upsert({
    teacher_id: teacherId, source: 'training', ref_id: trainingId, minutes: config.cpdTrainingMinutes,
    activity_date: new Date().toISOString().slice(0, 10), description: `Completed training: ${title}`,
  }, { onConflict: 'source,ref_id' });
}

/** Academic year in India runs April-March. */
export function academicYear(d = new Date()): { start: string; end: string; label: string } {
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return { start: `${y}-04-01`, end: `${y + 1}-03-31`, label: `${y}-${String(y + 1).slice(2)}` };
}

export async function cpdSummary(teacherId: string, start: string, end: string) {
  const { data } = await supabase.from('cpd_log').select('*').eq('teacher_id', teacherId)
    .gte('activity_date', start).lte('activity_date', end).order('activity_date', { ascending: false });
  const rows = data || [];
  const minutes = rows.reduce((s, r) => s + (r.minutes || 0), 0);
  const bySource: Record<string, number> = {};
  for (const r of rows) bySource[r.source] = (bySource[r.source] || 0) + r.minutes;
  return {
    hours: Math.round((minutes / 60) * 100) / 100,
    targetHours: config.cpdYearlyTargetHours,
    bySourceHours: Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, Math.round((v / 60) * 100) / 100])),
    entries: rows.map((r) => ({
      id: r.id, source: r.source, minutes: r.minutes, date: r.activity_date, description: r.description,
    })),
  };
}

export function newCertificateCode(): string {
  // 12 characters from an alphabet without look-alikes (0/O, 1/I)
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return `GS-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function certificatePdf(cert: any, teacher: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 50 });
    const parts: Buffer[] = [];
    doc.on('data', (b) => parts.push(b));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);

    const w = doc.page.width;
    doc.rect(25, 25, w - 50, doc.page.height - 50).lineWidth(2).stroke('#1f4e8c');
    doc.moveDown(2).fillColor('#1f4e8c').fontSize(30).text('Certificate of Professional Development', { align: 'center' });
    doc.moveDown(0.5).fillColor('#444').fontSize(14).text('Guru Sikshan Assistant', { align: 'center' });
    doc.moveDown(2).fillColor('#000').fontSize(16).text('This certifies that', { align: 'center' });
    doc.moveDown(0.5).fontSize(26).text(teacher.name, { align: 'center' });
    if (teacher.school || teacher.cluster) {
      doc.moveDown(0.3).fontSize(13).fillColor('#444')
        .text([teacher.school, teacher.cluster && (/^cluster\b/i.test(teacher.cluster) ? teacher.cluster : `Cluster ${teacher.cluster}`)].filter(Boolean).join(' · '), { align: 'center' });
    }
    doc.moveDown(1).fillColor('#000').fontSize(16).text(
      `completed ${Number(cert.hours).toFixed(1)} hours of continuing professional development`, { align: 'center' });
    doc.moveDown(0.3).text(`between ${cert.period_start} and ${cert.period_end}.`, { align: 'center' });
    doc.moveDown(0.5).fontSize(13).fillColor('#444').text(cert.title, { align: 'center' });
    doc.moveDown(3).fontSize(11).fillColor('#444')
      .text(`Issued ${String(cert.issued_at).slice(0, 10)}  ·  Verification code: ${cert.code}`, { align: 'center' });
    doc.text(`Verify at ${config.publicAppUrl}/verify/${cert.code}`, { align: 'center' });
    doc.end();
  });
}
