/**
 * Dashboard Management Routes 
 *
 * Handles:
 * - Issue management (list, update, delete)
 * - Dashboard statistics
 * - Teacher listings
 * - Training modules CRUD + file upload (Supabase Storage, PDF text extraction)
 * - Training feedback endpoints
 * - Lesson plans (generation is proxied to the AI service, Gemini-only)
 *
 * Security:
 * - All routes require JWT authentication
 * - Module write operations require admin+ role
 */

import { Router, Request, Response } from 'express';
import multer from 'multer';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { isPdfSignature } from './security.js';
import { supabase } from './supabaseClient.js';
import { config } from './config.js';
import { requireAuth, requireAdminOrHigher, getUser } from './auth.js';

const router = Router();
// Uploads go to a temp file on disk (not memory), then are streamed to storage.
const upload = multer({
  storage: multer.diskStorage({ destination: os.tmpdir() }),
  limits: { fileSize: config.uploadMaxMb * 1024 * 1024, files: 1 },
});

// Helper: Convert Supabase row to module object
function rowToModule(m: any) {
  return {
    id: m.id,
    title: m.title,
    description: m.description || '',
    competencyArea: m.competency_area || null,
    moduleType: m.module_type || 'student_textbook',
    moduleSubtype: m.module_subtype || null,
    teacherMaterialType: m.teacher_material_type || null,
    textbookType: m.textbook_type || null,
    intendedUse: m.intended_use || null,
    audience: m.audience || 'student',
    audienceTags: m.audience_tags || [],
    resourceFormat: m.resource_format || 'pdf',
    sourceOrg: m.source_org || 'NCERT',
    sourcePlatform: m.source_platform || null,
    sourceUrl: m.source_url || null,
    educationLevel: m.education_level || null,
    classGrades: m.class_grades || [],
    subjectAreas: m.subject_areas || [],
    stateCodes: m.state_codes || [],
    board: m.board || null,
    programTags: m.program_tags || [],
    mediumTags: m.medium_tags || [],
    language: m.language || 'English',
    tags: m.tags || [],
    fullContent: m.full_content || '',
    moduleSource: m.module_source || m.source_org || 'ADMIN_DASHBOARD',
    targetClusters: m.target_clusters || [],
    contextualMetadata: m.contextual_metadata || {},
    pdfStoragePath: m.pdf_storage_path || null,
    isNcert: m.is_ncert ?? false,
    isStateSpecific: m.is_state_specific ?? false,
    fileName: m.file_name || null,
    fileSizeBytes: m.file_size_bytes || null,
    editionLabel: m.edition_label || null,
    publicationYear: m.publication_year || null,
    versionLabel: m.version_label || null,
    status: m.status || 'draft',
    uploaderAdminId: m.uploader_admin_id || null,
    chunkCount: m.chunk_count ?? 0,
    pageCount: m.page_count ?? null,
    embeddingModel: m.embedding_model || null,
    embeddingStatus: m.embedding_status || null,
    embeddingError: m.embedding_error || null,
    indexedAt: m.indexed_at || null,
    fileHash: m.file_hash || null,
    ingestionStatus: m.ingestion_status || (m.chunk_count ? 'ready' : null),
    ingestionReport: m.ingestion_report || {},
    createdAt: m.created_at,
    updatedAt: m.updated_at,
  };
}


// ─────────────────────────────────────────────────────────────────────────────
// Issues Endpoints (AUTHENTICATED)
// ─────────────────────────────────────────────────────────────────────────────

router.get('/issues/all', requireAuth(), async (req: Request, res: Response) => {
  const { status, cluster, limit = '50', offset = '0' } = req.query;

  try {
    let query = supabase
      .from('issues')
      .select('*, teachers!inner(name, email, employee_id), issue_ai_answers(status, confidence)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(Number(offset), Number(offset) + Number(limit) - 1);

    const normalizedStatus = status === 'in_review' ? 'reviewed' : (status as string | undefined);

    if (normalizedStatus) {
      query = query.eq('status', normalizedStatus);
    }

    if (cluster) {
      query = query.eq('cluster', cluster);
    }

    const { data, error, count } = await query;

    if (error) throw error;

    const issues = (data || []).map((item: any) => ({
      id: item.id,
      teacherId: item.teacher_id,
      teacherName: item.teachers.name,
      teacherEmail: item.teachers.email,
      teacherEmployeeId: item.teachers.employee_id,
      cluster: item.cluster,
      category: item.category,
      description: item.description,
      status: item.status,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      adminRemarks: item.admin_remarks,
      aiAnswerStatus: firstRow(item.issue_ai_answers)?.status || null,
      aiConfidence: firstRow(item.issue_ai_answers)?.confidence ?? null,
    }));

    res.json({
      success: true,
      data: { issues, total: count, limit: Number(limit), offset: Number(offset) }
    });
  } catch (error) {
    console.error('Get all issues error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.patch('/issues/:id/status', requireAuth(), requireAdminOrHigher(), async (req: Request, res: Response) => {
  const { id } = req.params;
  const { status, adminRemarks } = req.body as { status?: string; adminRemarks?: string };

  const normalizedStatus = status === 'in_review' ? 'reviewed' : status;
  const allowed = ['pending', 'reviewed', 'resolved', 'training_assigned'] as const;

  if (!normalizedStatus || !allowed.includes(normalizedStatus as any)) {
    return res.status(400).json({ success: false, error: 'Invalid status' });
  }

  try {
    const updateData: any = {
      status: normalizedStatus,
      updated_at: new Date().toISOString(),
    };

    if (adminRemarks !== undefined) {
      updateData.admin_remarks = adminRemarks;
    }

    const { data, error } = await supabase
      .from('issues')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;

    res.json({
      success: true,
      message: 'Issue status updated',
      data: {
        issue: {
          id: data.id,
          teacherId: data.teacher_id,
          cluster: data.cluster,
          category: data.category,
          description: data.description,
          status: data.status,
          createdAt: data.created_at,
          updatedAt: data.updated_at,
          adminRemarks: data.admin_remarks,
        }
      }
    });
  } catch (error) {
    console.error('Update issue status error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.delete('/issues/:id', requireAuth(), requireAdminOrHigher(), async (req: Request, res: Response) => {
  const { id } = req.params;

  try {
    const { data: issue, error: fetchError } = await supabase
      .from('issues')
      .select('status')
      .eq('id', id)
      .single();

    if (fetchError || !issue) {
      return res.status(404).json({ success: false, error: 'Issue not found' });
    }

    if (issue.status !== 'resolved') {
      return res.status(400).json({ success: false, error: 'Only resolved issues can be deleted' });
    }

    console.log(`[Backend] Deleting issue ${id} and related records...`);

    const { error: aiError } = await supabase
      .from('ai_responses')
      .delete()
      .eq('issue_id', id);

    if (!aiError) console.log('  [Backend] Deleted related ai_responses');

    const { error: trainingUpdateError } = await supabase
      .from('personalized_training')
      .update({ issue_id: null })
      .eq('issue_id', id);

    if (!trainingUpdateError) console.log('  [Backend] Unlinked personalized_training from issue');

    const { error: issueError } = await supabase
      .from('issues')
      .delete()
      .eq('id', id);

    if (issueError) throw issueError;

    console.log('[Backend] Issue deleted successfully (training preserved)');
    res.json({ success: true, message: 'Issue deleted successfully. Related training records have been preserved.', data: null });
  } catch (error) {
    console.error('[Backend] Delete issue error:', error);
    res.status(500).json({ success: false, error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard Statistics (AUTHENTICATED)
// ─────────────────────────────────────────────────────────────────────────────

router.get('/stats', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { data: allIssues, error } = await supabase
      .from('issues')
      .select('status, category, cluster');

    if (error) throw error;

    const stats = {
      total: allIssues.length,
      byStatus: {
        pending: allIssues.filter(i => i.status === 'pending').length,
        inReview: allIssues.filter(i => i.status === 'reviewed').length,
        resolved: allIssues.filter(i => i.status === 'resolved').length,
        rejected: 0,
      },
      byCategory: {
        academic: allIssues.filter(i => i.category === 'academic').length,
        infrastructure: allIssues.filter(i => i.category === 'infrastructure').length,
        administrative: allIssues.filter(i => i.category === 'administrative').length,
        safety: allIssues.filter(i => i.category === 'safety').length,
        technology: allIssues.filter(i => i.category === 'technology').length,
        other: allIssues.filter(i => i.category === 'other').length,
      },
      byClusters: allIssues.reduce((acc, i) => {
        acc[i.cluster] = (acc[i.cluster] || 0) + 1;
        return acc;
      }, {} as Record<string, number>),
    };

    res.json({ success: true, data: { stats } });
  } catch (error) {
    console.error('Get stats error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Teachers Endpoints (AUTHENTICATED)
// ─────────────────────────────────────────────────────────────────────────────

router.get('/teachers', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { data, error } = await supabase
      .from('teachers')
      .select('id, name, email, cluster, employee_id, created_at')
      .order('name');

    if (error) throw error;

    const teachers = data.map(t => ({
      id: t.id,
      name: t.name,
      email: t.email,
      cluster: t.cluster,
      employeeId: t.employee_id,
      createdAt: t.created_at,
    }));

    res.json({ success: true, data: { teachers } });
  } catch (error) {
    console.error('Get teachers error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.get('/clusters', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { data, error } = await supabase
      .from('teachers')
      .select('cluster')
      .order('cluster');

    if (error) throw error;

    const uniqueClusters = [...new Set(data.map(t => t.cluster))];

    res.json({ success: true, data: { clusters: uniqueClusters, count: uniqueClusters.length } });
  } catch (error) {
    console.error('Get clusters error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Training Modules Endpoints (AUTHENTICATED, ADMIN+ FOR WRITES)
// ─────────────────────────────────────────────────────────────────────────────

// Every column except full_content: a library of big books would otherwise
// send megabytes of text just to draw the list. GET /modules/:id has the text.
const MODULE_LIST_COLUMNS =
  'id, title, description, competency_area, module_type, module_subtype, teacher_material_type, textbook_type, intended_use, audience, audience_tags, resource_format, source_org, source_platform, source_url, education_level, class_grades, subject_areas, state_codes, board, program_tags, medium_tags, language, tags, module_source, target_clusters, contextual_metadata, pdf_storage_path, is_ncert, is_state_specific, file_name, file_size_bytes, edition_label, publication_year, version_label, status, uploader_admin_id, created_at, updated_at, chunk_count, page_count, embedding_model, indexed_at, embedding_status, embedding_error, file_hash, ingestion_status, ingestion_report';

router.get('/modules', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { data, error } = await supabase
      .from('training_modules')
      .select(MODULE_LIST_COLUMNS)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const modules = (data || []).map((m: any) => ({ ...rowToModule(m), fullContent: undefined }));

    res.json({ success: true, data: { modules } });
  } catch (error) {
    console.error('Get modules error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.get('/modules/:id', requireAuth(), async (req: Request, res: Response) => {
  const { data, error } = await supabase.from('training_modules').select('*').eq('id', req.params.id).maybeSingle();
  if (error) return res.status(500).json({ success: false, error: error.message });
  if (!data) return res.status(404).json({ success: false, error: 'Module not found' });
  res.json({ success: true, data: { module: rowToModule(data) } });
});

router.post('/modules', requireAuth(), requireAdminOrHigher(), async (req: Request, res: Response) => {
  const {
    title, description, competencyArea, moduleType, audience, resourceFormat,
    sourceOrg, sourcePlatform, educationLevel, classGrades, subjectAreas,
    stateCodes, board, programTags, language, tags, fullContent, targetClusters,
    contextualMetadata, isNcert, isStateSpecific, fileName, fileSizeBytes, status
  } = req.body;

  if (!title) {
    return res.status(400).json({ success: false, error: 'Title is required' });
  }

  try {
    const { data, error } = await supabase
      .from('training_modules')
      .insert({
        title,
        description,
        competency_area: competencyArea || null,
        module_type: moduleType || 'student_textbook',
        audience: audience || 'student',
        resource_format: resourceFormat || 'pdf',
        source_org: sourceOrg || 'NCERT',
        source_platform: sourcePlatform || 'ePathshala',
        education_level: educationLevel || null,
        class_grades: classGrades || [],
        subject_areas: subjectAreas || [],
        state_codes: stateCodes || [],
        board: board || null,
        program_tags: programTags || [],
        language: language || 'English',
        tags: tags || [],
        full_content: fullContent || '',
        target_clusters: targetClusters || [],
        contextual_metadata: contextualMetadata || {},
        is_ncert: isNcert ?? false,
        is_state_specific: isStateSpecific ?? false,
        file_name: fileName || null,
        file_size_bytes: fileSizeBytes || null,
        status: status || 'draft',
        module_source: sourceOrg || 'ADMIN_DASHBOARD',
      })
      .select('*')
      .single();

    if (error) throw error;

    if (data.full_content) await ingestModule(req, data.id, 'text');
    const module = rowToModule(data);
    console.log('Module created:', module.title);
    res.status(201).json({ success: true, message: 'Module created', data: { module } });
  } catch (error) {
    console.error('Create module error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.put('/modules/:id', requireAuth(), requireAdminOrHigher(), async (req: Request, res: Response) => {
  const { id } = req.params;
  const {
    title, description, competencyArea, moduleType, audience, resourceFormat,
    sourceOrg, sourcePlatform, educationLevel, classGrades, subjectAreas,
    stateCodes, board, programTags, language, tags, fullContent, targetClusters,
    contextualMetadata, isNcert, isStateSpecific, fileName, fileSizeBytes, status
  } = req.body;

  try {
    const updateData: any = {
      title,
      description,
      competency_area: competencyArea || null,
      module_type: moduleType || 'student_textbook',
      audience: audience || 'student',
      resource_format: resourceFormat || 'pdf',
      source_org: sourceOrg || 'NCERT',
      source_platform: sourcePlatform || 'ePathshala',
      education_level: educationLevel || null,
      class_grades: classGrades || [],
      subject_areas: subjectAreas || [],
      state_codes: stateCodes || [],
      board: board || null,
      program_tags: programTags || [],
      language: language || 'English',
      tags: tags || [],
      target_clusters: targetClusters || [],
      contextual_metadata: contextualMetadata || {},
      is_ncert: isNcert ?? false,
      is_state_specific: isStateSpecific ?? false,
      status: status || 'draft',
      updated_at: new Date().toISOString(),
    };
    // Only touch the text and file fields when the form sent them, so editing a
    // PDF's details never wipes its extracted text or file name.
    if (fileName !== undefined) updateData.file_name = fileName || null;
    if (fileSizeBytes !== undefined) updateData.file_size_bytes = fileSizeBytes || null;
    let textChanged = false;
    if (fullContent !== undefined) {
      const { data: before } = await supabase.from('training_modules').select('full_content').eq('id', id).maybeSingle();
      textChanged = (before?.full_content || '') !== (fullContent || '');
      if (textChanged) updateData.full_content = fullContent || '';
    }

    const { data, error } = await supabase
      .from('training_modules')
      .update(updateData)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw error;

    if (textChanged) await ingestModule(req, data.id, 'text');
    const module = rowToModule(data);
    console.log('[Backend] Module updated:', module.title);
    res.json({ success: true, message: 'Module updated', data: { module } });
  } catch (error) {
    console.error('Update module error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.delete('/modules/:id', requireAuth(), requireAdminOrHigher(), async (req: Request, res: Response) => {
  const { id } = req.params;

  try {
    const { data: module, error: fetchError } = await supabase
      .from('training_modules')
      .select('pdf_storage_path')
      .eq('id', id)
      .single();

    if (fetchError || !module) {
      return res.status(404).json({ success: false, error: 'Module not found' });
    }

    // Remove the stored file, if any (non-fatal)
    if (module.pdf_storage_path) {
      const { error: storageError } = await supabase.storage
        .from(config.storageBucket)
        .remove([module.pdf_storage_path]);
      if (storageError) console.warn('[Backend] Could not remove module file from storage:', storageError.message);
    }

    const { error } = await supabase
      .from('training_modules')
      .delete()
      .eq('id', id);

    if (error) throw error;

    console.log('[Backend] Module deleted safely from DB:', id);
    res.json({ success: true, message: 'Module deleted successfully', data: null });
  } catch (error) {
    console.error('Delete module operation breakdown:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/** First bytes and SHA-256 of a file on disk, read as a stream. */
async function inspectFile(filePath: string): Promise<{ head: Buffer; sha256: string }> {
  const hash = crypto.createHash('sha256');
  let head = Buffer.alloc(0);
  for await (const chunk of fs.createReadStream(filePath)) {
    if (head.length < 8) head = Buffer.concat([head, chunk as Buffer]).subarray(0, 8);
    hash.update(chunk as Buffer);
  }
  return { head, sha256: hash.digest('hex') };
}

/**
 * POST /api/dashboard/modules/upload  (multipart: file + metadata JSON)
 * Checks the PDF, refuses a file that is already in the library, streams it
 * to storage, creates the module and queues ingestion (text extraction, OCR
 * for scanned pages, chunking, embeddings) in the AI service. Returns at once;
 * the library list shows the ingestion status.
 */
router.post('/modules/upload', requireAuth(), requireAdminOrHigher(), (req: Request, res: Response, next) => {
  upload.single('file')(req, res, (err: any) => {
    if (err?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ success: false, error: `The file is larger than ${config.uploadMaxMb} MB.` });
    }
    if (err) return res.status(400).json({ success: false, error: err.message || 'Upload failed' });
    next();
  });
}, async (req: Request, res: Response) => {
  const file = req.file;
  const cleanup = () => { if (file?.path) fs.promises.unlink(file.path).catch(() => {}); };
  try {
    let payload: any;
    try { payload = JSON.parse(req.body.metadata || '{}'); } catch { payload = null; }
    if (!payload) { cleanup(); return res.status(400).json({ success: false, error: 'metadata must be JSON' }); }
    if (!payload.title) { cleanup(); return res.status(400).json({ success: false, error: 'title is required' }); }
    if (!file) return res.status(400).json({ success: false, error: 'file is required' });

    const { head, sha256 } = await inspectFile(file.path);
    if (!isPdfSignature(head)) {
      cleanup();
      return res.status(415).json({ success: false, error: 'This file is not a PDF (its content does not start with %PDF).' });
    }

    const { data: dup } = await supabase.from('training_modules').select('id, title').eq('file_hash', sha256).limit(1);
    if (dup?.length && !payload.allowDuplicate) {
      cleanup();
      return res.status(409).json({
        success: false,
        error: `This exact file is already in the library as "${dup[0].title}".`,
        duplicateOf: dup[0].id,
      });
    }

    // 1. Stream the original file to storage
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `modules/${Date.now()}_${safeName}`;
    const { error: storageError } = await supabase.storage
      .from(config.storageBucket)
      .upload(storagePath, fs.createReadStream(file.path) as any, {
        contentType: 'application/pdf', upsert: false, duplex: 'half',
      } as any);
    cleanup();
    if (storageError) {
      return res.status(500).json({
        success: false,
        error: `File storage failed: ${storageError.message}. Check that the "${config.storageBucket}" bucket exists.`,
      });
    }

    // 2. Create the module row; text comes from ingestion
    const { data: moduleRow, error: createError } = await supabase.from('training_modules').insert({
      title: payload.title,
      description: payload.description || null,
      competency_area: payload.competencyArea || null,
      module_type: payload.moduleType || 'student_textbook',
      module_subtype: payload.moduleSubtype || null,
      teacher_material_type: payload.teacherMaterialType || null,
      textbook_type: payload.textbookType || null,
      intended_use: payload.intendedUse || null,
      audience: payload.audience || 'student',
      audience_tags: payload.audienceTags || [],
      resource_format: payload.resourceFormat || 'pdf',
      source_org: payload.sourceOrg || 'NCERT',
      source_platform: payload.sourcePlatform || null,
      source_url: payload.sourceUrl || null,
      education_level: payload.educationLevel || null,
      class_grades: payload.classGrades || [],
      subject_areas: payload.subjectAreas || [],
      state_codes: payload.stateCodes || [],
      board: payload.board || null,
      program_tags: payload.programTags || [],
      medium_tags: payload.mediumTags || [],
      language: payload.language || 'English',
      tags: payload.tags || [],
      full_content: payload.fullContent || '',
      target_clusters: payload.targetClusters || [],
      contextual_metadata: payload.contextualMetadata || {},
      is_ncert: payload.isNcert ?? false,
      is_state_specific: payload.isStateSpecific ?? false,
      pdf_storage_path: storagePath,
      file_name: file.originalname,
      file_size_bytes: file.size,
      file_hash: sha256,
      ingestion_status: 'queued',
      edition_label: payload.editionLabel || null,
      publication_year: payload.publicationYear || null,
      version_label: payload.versionLabel || null,
      status: payload.status || 'draft',
      uploader_admin_id: getUser(req)?.user_id || payload.uploaderAdminId || null,
      module_source: payload.sourceOrg || 'ADMIN_DASHBOARD',
    }).select('*').single();

    if (createError) {
      await supabase.storage.from(config.storageBucket).remove([storagePath]);
      throw createError;
    }

    // 3. Queue ingestion: pages, OCR, chunks, embeddings (runs in the AI service)
    const ingestion = await ingestModule(req, moduleRow.id, payload.fullContent ? 'text' : 'pdf');
    console.log('[Backend] Module uploaded:', moduleRow.id, ingestion.success === false ? ingestion.error : 'ingestion queued');

    res.status(201).json({
      success: true,
      message: 'Module uploaded; text extraction and indexing are running',
      data: { module: rowToModule({ ...moduleRow, ingestion_status: ingestion.success === false ? 'failed' : 'queued' }), ingestion },
    });
  } catch (error: any) {
    cleanup();
    console.error('Module upload failure:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error processing asset.' });
  }
});

/** One-to-one embeds come back as an object or a one-item array depending on the FK */
function firstRow(x: any) {
  return Array.isArray(x) ? x[0] : x;
}

// ─────────────────────────────────────────────────────────────────────────────
// RAG: module chunks and issue AI answers (admin dashboard)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ask the AI service to (re)ingest a module in the background: 'pdf' re-reads
 * the stored PDF (page text, OCR for scanned pages); 'text' re-chunks the
 * module's current text. Never throws.
 */
async function ingestModule(req: Request, moduleId: string, source: 'pdf' | 'text'): Promise<any> {
  try {
    const aiRes = await fetch(`${config.aiServiceUrl}/api/modules/${moduleId}/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization || '' },
      body: JSON.stringify({ source }),
    });
    const body: any = await aiRes.json().catch(() => ({}));
    if (!aiRes.ok) return { success: false, error: body.error || `AI service returned ${aiRes.status}` };
    return body;
  } catch (err: any) {
    console.warn('[Backend] Ingestion could not start (AI service unreachable):', err?.message);
    await supabase.from('training_modules').update({ ingestion_status: 'failed' }).eq('id', moduleId);
    return { success: false, error: 'AI service unreachable' };
  }
}

/**
 * POST /api/dashboard/modules/:id/reindex
 * Re-ingest the module. A PDF is read again from storage; otherwise its text
 * is re-chunked. The old chunks stay until the new ones are ready.
 */
router.post('/modules/:id/reindex', requireAuth(), requireAdminOrHigher(), async (req: Request, res: Response) => {
  try {
    const { data: m, error } = await supabase
      .from('training_modules').select('id, pdf_storage_path, file_name')
      .eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!m) return res.status(404).json({ success: false, error: 'Module not found' });
    const isPdf = (m.pdf_storage_path || m.file_name || '').toLowerCase().endsWith('.pdf');
    const source = req.body?.source === 'text' || !(m.pdf_storage_path && isPdf) ? 'text' : 'pdf';
    const ingestion = await ingestModule(req, m.id, source);
    res.status(ingestion.success === false ? 502 : 202).json({ success: ingestion.success !== false, ingestion });
  } catch (error: any) {
    console.error('Reindex module error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

/** GET /api/dashboard/modules/:id/ingestion  — latest ingestion job and its report */
router.get('/modules/:id/ingestion', requireAuth(), async (req: Request, res: Response) => {
  const { data, error } = await supabase.from('ingestion_jobs').select('*')
    .eq('module_id', req.params.id).order('created_at', { ascending: false }).limit(5);
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.json({ success: true, data: { jobs: data || [] } });
});

/**
 * GET /api/dashboard/modules/:id/chunks?q=&limit=&offset=
 * The chunks a module was split into (what retrieval searches), in order.
 */
router.get('/modules/:id/chunks', requireAuth(), async (req: Request, res: Response) => {
  const limit = Math.min(Number(req.query.limit) || 50, 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const q = String(req.query.q || '').trim();
  try {
    const { data: m, error: mError } = await supabase
      .from('training_modules').select('*').eq('id', req.params.id).maybeSingle();
    if (mError) throw mError;
    if (!m) return res.status(404).json({ success: false, error: 'Module not found' });

    let query = supabase
      .from('module_chunks')
      .select('id, chunk_index, content, page_start, page_end, char_count, heading, book_page_start, book_page_end, kind', { count: 'exact' })
      .eq('module_id', req.params.id)
      .order('chunk_index', { ascending: true })
      .range(offset, offset + limit - 1);
    if (q) query = query.ilike('content', `%${q.replace(/[%_]/g, ' ')}%`);

    const [{ data, error, count }, { count: embeddedCount }] = await Promise.all([
      query,
      supabase.from('module_chunks').select('id', { count: 'exact', head: true })
        .eq('module_id', req.params.id).not('embedding', 'is', null),
    ]);
    if (error) throw error;

    res.json({
      success: true,
      data: {
        module: rowToModule(m),
        chunks: (data || []).map((c: any) => ({
          id: c.id, chunkIndex: c.chunk_index, content: c.content,
          pageStart: c.page_start, pageEnd: c.page_end, charCount: c.char_count,
          heading: c.heading, bookPageStart: c.book_page_start, bookPageEnd: c.book_page_end, kind: c.kind,
        })),
        total: count ?? 0, embeddedCount: embeddedCount ?? 0, limit, offset,
      },
    });
  } catch (error: any) {
    console.error('Get module chunks error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

/**
 * GET /api/dashboard/issues/:id/ai-answer
 * The teacher's question, the synthesized answer, its source chunks and the
 * confidence / retrieval signals.
 */
router.get('/issues/:id/ai-answer', requireAuth(), requireAdminOrHigher(), async (req: Request, res: Response) => {
  try {
    const { data: issue, error } = await supabase
      .from('issues')
      .select('*, teachers(name, email, cluster), issue_ai_answers(*), personalized_training(id, module_id, training_module, status, adaptation_metadata, training_modules(title))')
      .eq('id', req.params.id)
      .maybeSingle();
    if (error) throw error;
    if (!issue) return res.status(404).json({ success: false, error: 'Issue not found' });

    const a = firstRow(issue.issue_ai_answers);
    const training = firstRow(issue.personalized_training);
    res.json({
      success: true,
      data: {
        issue: {
          id: issue.id, category: issue.category, description: issue.description, status: issue.status,
          cluster: issue.cluster, createdAt: issue.created_at,
          teacherName: issue.teachers?.name, teacherEmail: issue.teachers?.email,
        },
        aiAnswer: a ? {
          question: a.question, answer: a.answer, status: a.status, confidence: a.confidence,
          sources: a.sources || [], signals: a.signals || {}, model: a.model, createdAt: a.created_at,
        } : null,
        training: training ? {
          id: training.id, moduleId: training.module_id, status: training.status,
          title: training.training_modules?.title || training.training_module,
          assignedBy: training.adaptation_metadata?.source || null,
        } : null,
      },
    });
  } catch (error: any) {
    console.error('Get issue AI answer error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

/** POST /api/dashboard/issues/:id/ai-answer/regenerate: run retrieval + answer again */
router.post('/issues/:id/ai-answer/regenerate', requireAuth(), requireAdminOrHigher(), async (req: Request, res: Response) => {
  const { data: issue } = await supabase.from('issues').select('id, teacher_id').eq('id', req.params.id).maybeSingle();
  if (!issue) return res.status(404).json({ success: false, error: 'Issue not found' });
  req.body = { teacher_id: issue.teacher_id, issue_id: issue.id };
  return forwardToAI(req, res, '/api/issue-to-training');
});

// ─────────────────────────────────────────────────────────────────────────────
// Training Feedback Endpoints (AUTHENTICATED)
// ─────────────────────────────────────────────────────────────────────────────

router.get('/training-feedback', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { data, error } = await supabase
      .from('training_feedback')
      .select(`
        *,
        training_modules (
          id, title, competency_area, module_type, audience
        )
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const feedbacks = (data || []).map((item: any) => ({
      id: item.id,
      teacherId: item.teacher_id,
      teacherName: item.teacher_name,
      assignmentId: item.assignment_id,
      moduleId: item.module_id,
      rating: item.rating,
      wasHelpful: item.was_helpful,
      comment: item.comment,
      strengths: item.strengths || [],
      improvements: item.improvements || [],
      stillHasIssue: item.still_has_issue,
      needsAdditionalSupport: item.needs_additional_support,
      createdAt: item.created_at,
      module: item.training_modules ? {
        id: item.training_modules.id,
        title: item.training_modules.title,
        competencyArea: item.training_modules.competency_area,
        moduleType: item.training_modules.module_type,
        audience: item.training_modules.audience
      } : null
    }));

    res.json({ success: true, data: { feedbacks } });
  } catch (error) {
    console.error('Get training feedback error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.get('/training-feedback/module/:moduleId', requireAuth(), async (req: Request, res: Response) => {
  const { moduleId } = req.params;

  try {
    const { data, error } = await supabase
      .from('training_feedback')
      .select('*')
      .eq('module_id', moduleId)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const feedbacks = (data || []).map((item: any) => ({
      id: item.id,
      teacherId: item.teacher_id,
      teacherName: item.teacher_name,
      assignmentId: item.assignment_id,
      moduleId: item.module_id,
      rating: item.rating,
      wasHelpful: item.was_helpful,
      comment: item.comment,
      strengths: item.strengths || [],
      improvements: item.improvements || [],
      stillHasIssue: item.still_has_issue,
      needsAdditionalSupport: item.needs_additional_support,
      createdAt: item.created_at
    }));

    res.json({ success: true, data: { feedbacks } });
  } catch (error) {
    console.error('Get module feedback error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.get('/training-feedback/teacher/:teacherId', requireAuth(), async (req: Request, res: Response) => {
  const { teacherId } = req.params;

  try {
    const { data, error } = await supabase
      .from('training_feedback')
      .select(`
        *,
        training_modules (
          id, title, competency_area, module_type, audience
        )
      `)
      .eq('teacher_id', teacherId)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const feedbacks = (data || []).map((item: any) => ({
      id: item.id,
      teacherId: item.teacher_id,
      teacherName: item.teacher_name,
      assignmentId: item.assignment_id,
      moduleId: item.module_id,
      rating: item.rating,
      wasHelpful: item.was_helpful,
      comment: item.comment,
      strengths: item.strengths || [],
      improvements: item.improvements || [],
      stillHasIssue: item.still_has_issue,
      needsAdditionalSupport: item.needs_additional_support,
      createdAt: item.created_at,
      module: item.training_modules ? {
        id: item.training_modules.id,
        title: item.training_modules.title,
        competencyArea: item.training_modules.competency_area,
        moduleType: item.training_modules.module_type,
        audience: item.training_modules.audience
      } : null
    }));

    res.json({ success: true, data: { feedbacks } });
  } catch (error) {
    console.error('Get teacher training feedback error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Lesson Planner CRUD Operations
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Explicitly save or persist a lesson plan to the database
 * POST /api/dashboard/lessons/plans
 */
router.post('/lessons/plans', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { 
      teacher_id, class_name, subject, topic, lesson_json, 
      assignment_json, board, language, duration_minutes, 
      context_chunks_used, notes, status
    } = req.body;

    // Strict validation matching the Python script
    if (!teacher_id || !class_name || !subject || !topic || !lesson_json) {
      return res.status(400).json({ 
        success: false, 
        error: 'teacher_id, class_name, subject, topic, and lesson_json are required' 
      });
    }

    const { data: record, error } = await supabase
      .from('lesson_plans')
      .insert({
        teacher_id,
        class_name,
        subject,
        topic,
        board: board || 'CBSE',
        language: language || 'English',
        duration_minutes: parseInt(duration_minutes || '45', 10),
        // Supabase handles jsonb natively if passed as objects, or stringified text matching schema
        lesson_json: typeof lesson_json === 'object' ? JSON.stringify(lesson_json) : lesson_json,
        assignment_json: assignment_json ? (typeof assignment_json === 'object' ? JSON.stringify(assignment_json) : assignment_json) : null,
        context_chunks_used: parseInt(context_chunks_used || '0', 10),
        notes: notes || null,
        status: status || 'saved'
      })
      .select('*')
      .single();

    if (error) throw error;

    res.status(201).json({ success: true, plan_id: record.id, plan: record });
  } catch (error: any) {
    console.error('[Dashboard] Save lesson plan error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

/**
 * List lesson plans with pagination and metadata filters
 * GET /api/dashboard/lessons/plans
 */
router.get('/lessons/plans', requireAuth(), async (req: Request, res: Response) => {
  try {
    const teacherId = req.query.teacher_id as string;
    const subject = req.query.subject as string;
    const className = req.query.class_name as string;
    const limit = parseInt(req.query.limit as string || '20', 10);
    const offset = parseInt(req.query.offset as string || '0', 10);

    let query = supabase
      .from('lesson_plans')
      .select('id, teacher_id, class_name, subject, topic, board, language, duration_minutes, status, notes, context_chunks_used, created_at, updated_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (teacherId) query = query.eq('teacher_id', teacherId);
    if (subject) query = query.eq('subject', subject);
    if (className) query = query.eq('class_name', className);

    const { data, error, count } = await query;
    if (error) throw error;

    res.json({
      success: true,
      plans: data || [],
      total: count || 0,
      limit,
      offset
    });
  } catch (error: any) {
    console.error('[Dashboard] List lesson plans error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

/**
 * Retrieve a complete single lesson plan containing full json objects
 * GET /api/dashboard/lessons/plans/:planId
 */
router.get('/lessons/plans/:planId', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { planId } = req.params;

    const { data: plan, error } = await supabase
      .from('lesson_plans')
      .select('*')
      .eq('id', planId)
      .single();

    if (error) throw error;
    if (!plan) return res.status(404).json({ success: false, error: 'Plan not found' });

    // Safeguard parsing stringified JSON text columns back into clean JavaScript objects
    if (typeof plan.lesson_json === 'string') {
      try { plan.lesson_json = JSON.parse(plan.lesson_json); } catch (e) {}
    }
    if (typeof plan.assignment_json === 'string') {
      try { plan.assignment_json = JSON.parse(plan.assignment_json); } catch (e) {}
    }

    res.json({ success: true, plan });
  } catch (error: any) {
    console.error('[Dashboard] Get lesson plan error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

/**
 * Update lightweight statuses or personal text notes on a lesson plan
 * PATCH /api/dashboard/lessons/plans/:planId
 */
router.patch('/lessons/plans/:planId', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { planId } = req.params;
    const { notes, status } = req.body;

    const updatePayload: any = { updated_at: new Date().toISOString() };
    if (notes !== undefined) updatePayload.notes = notes;
    if (status !== undefined) updatePayload.status = status;

    if (Object.keys(updatePayload).length === 1) {
      return res.status(400).json({ success: false, error: "Nothing to update — pass 'notes' or 'status'" });
    }

    const { data: updatedPlan, error } = await supabase
      .from('lesson_plans')
      .update(updatePayload)
      .eq('id', planId)
      .select('*')
      .single();

    if (error) throw error;
    if (!updatedPlan) return res.status(404).json({ success: false, error: 'Plan not found' });

    res.json({ success: true, plan: updatedPlan });
  } catch (error: any) {
    console.error('[Dashboard] Update lesson plan error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

/**
 * Hard delete a lesson plan from storage
 * DELETE /api/dashboard/lessons/plans/:planId
 */
router.delete('/lessons/plans/:planId', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { planId } = req.params;

    const { error } = await supabase
      .from('lesson_plans')
      .delete()
      .eq('id', planId);

    if (error) throw error;

    res.json({ success: true, deleted_id: planId });
  } catch (error: any) {
    console.error('[Dashboard] Delete lesson plan error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

/**
 * Lightweight query optimized for historical views on teacher mobile/web dashboards
 * GET /api/dashboard/lessons/history/:teacherId
 */
router.get('/lessons/history/:teacherId', requireAuth(), async (req: Request, res: Response) => {
  try {
    const { teacherId } = req.params;
    const limit = parseInt(req.query.limit as string || '10', 10);
    const offset = parseInt(req.query.offset as string || '0', 10);

    const { data, error, count } = await supabase
      .from('lesson_plans')
      .select('id, class_name, subject, topic, board, language, duration_minutes, status, created_at', { count: 'exact' })
      .eq('teacher_id', teacherId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) throw error;

    res.json({
      success: true,
      teacher_id: teacherId,
      plans: data || [],
      total: count || 0,
      limit,
      offset
    });
  } catch (error: any) {
    console.error('[Dashboard] Get teacher history error:', error);
    res.status(500).json({ success: false, error: error.message || 'Internal server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Lesson generation (proxied to the AI service, Gemini-only, no RAGFlow)
// ─────────────────────────────────────────────────────────────────────────────

async function forwardToAI(req: Request, res: Response, aiPath: string) {
  try {
    const aiRes = await fetch(`${config.aiServiceUrl}${aiPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: req.headers.authorization || '',
      },
      body: JSON.stringify(req.body || {}),
    });
    const body = await aiRes.json().catch(() => ({ error: 'AI service returned a non-JSON response' }));
    res.status(aiRes.status).json(body);
  } catch (error: any) {
    console.error(`[Dashboard] AI service unreachable at ${aiPath}:`, error?.message);
    res.status(502).json({ success: false, error: 'AI service unreachable' });
  }
}

/** POST /api/dashboard/lessons/generate  → AI /api/lesson/generate */
router.post('/lessons/generate', requireAuth(), requireAdminOrHigher(), (req, res) =>
  forwardToAI(req, res, '/api/lesson/generate'));

/** POST /api/dashboard/lessons/context  → AI /api/lesson/context (preview of module text used) */
router.post('/lessons/context', requireAuth(), (req, res) =>
  forwardToAI(req, res, '/api/lesson/context'));

/** POST /api/dashboard/lessons/plans/:planId/assignment  → AI regenerate worksheet */
router.post('/lessons/plans/:planId/assignment', requireAuth(), requireAdminOrHigher(), (req, res) =>
  forwardToAI(req, res, `/api/lesson/plans/${encodeURIComponent(String(req.params.planId))}/assignment`));

export default router;