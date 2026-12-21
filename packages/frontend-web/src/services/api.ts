/**
 * api.ts — Backend API Client (SECURED VERSION)
 *
 * Provides type-safe functions for interacting with backend API endpoints.
 * Handles:
 * - All CRUD operations (teachers, issues, modules, feedback, admins)
 * - Dashboard statistics
 * - Module file upload (backend stores it in Supabase Storage)
 * - Lesson planner (backend proxies to the Gemini-based AI service)
 *
 * Security:
 * - All calls require JWT authentication (via getRequestHeaders)
 * - NO direct Supabase access
 * - NO direct Flask AI access
 * - All writes go through backend for auth/middleware
 */

import { getRequestHeaders } from '@/utils/auth';


const API_BASE_URL = import.meta.env.VITE_API_URL || '';


// ─────────────────────────────────────────────────────────────────────────────
// Type Definitions (kept for frontend use)
// ─────────────────────────────────────────────────────────────────────────────


export interface Teacher {
  id: string;
  name: string;
  email: string;
  cluster: string;
  employeeId: string;
  createdAt: string;
  phone?: string;
  school?: string;
  subject?: string;
  status?: 'active' | 'inactive';
  modulesCompleted?: number;
}


export interface Admin {
  id: string;
  name: string;
  email: string;
  role: 'super_admin' | 'admin' | 'viewer';
  permissions: {
    view_feedback: boolean;
    manage_modules: boolean;
    assign_training: boolean;
    manage_teachers: boolean;
  };
  createdAt?: string;
  lastLogin?: string;
  isActive?: boolean;
}


export type IssueStatus = 'pending' | 'reviewed' | 'resolved' | 'training_assigned';
export type IssueCategory = 'academic' | 'infrastructure' | 'administrative' | 'safety' | 'technology' | 'other';


export interface Issue {
  id: string;
  teacherId: string;
  teacherName?: string;
  teacherEmail?: string;
  teacherEmployeeId?: string;
  cluster: string;
  category: IssueCategory;
  description: string;
  status: IssueStatus;
  adminRemarks?: string;
  createdAt: string;
  updatedAt: string;
  trainingRating?: number;
  trainingComment?: string;
  aiAnswerStatus?: 'answered' | 'insufficient_context' | 'error' | null;
  aiConfidence?: number | null;
}


export interface TrainingModuleContextualMetadata {
  [key: string]: any;
}


export type ModuleType =
  | 'student_textbook'
  | 'teacher_training'
  | 'teacher_resource'
  | 'assessment_resource'
  | 'policy_document'
  | 'remedial_resource'
  | 'other';


export type ModuleAudience = 'student' | 'teacher' | 'teacher_educator' | 'admin' | 'mixed';
export type ResourceFormat = 'pdf' | 'epub' | 'video' | 'audio' | 'html' | 'mixed' | 'link';
export type ModuleStatus = 'draft' | 'published' | 'archived';


export interface TrainingModule {
  id: string;
  title: string;
  description?: string | null;
  competencyArea?: string | null;
  moduleType: ModuleType;
  moduleSubtype?: string | null;
  teacherMaterialType?: string | null;
  textbookType?: string | null;
  intendedUse?: string | null;
  audience: ModuleAudience;
  audienceTags: string[];
  resourceFormat: ResourceFormat;
  sourceOrg?: string | null;
  sourcePlatform?: string | null;
  sourceUrl?: string | null;
  educationLevel?: string | null;
  classGrades: string[];
  subjectAreas: string[];
  stateCodes: string[];
  board?: string | null;
  programTags: string[];
  mediumTags: string[];
  language: string;
  tags: string[];
  fullContent?: string | null;
  moduleSource?: string | null;
  targetClusters: string[];
  contextualMetadata?: TrainingModuleContextualMetadata;
  pdfStoragePath?: string | null;
  isNcert: boolean;
  isStateSpecific: boolean;
  fileName?: string | null;
  fileSizeBytes?: number | null;
  editionLabel?: string | null;
  publicationYear?: number | null;
  versionLabel?: string | null;
  status: ModuleStatus;
  uploaderAdminId?: string | null;
  chunkCount?: number;
  pageCount?: number | null;
  embeddingModel?: string | null;
  embeddingStatus?: 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped' | null;
  embeddingError?: string | null;
  fileHash?: string | null;
  ingestionStatus?: 'queued' | 'processing' | 'ready' | 'failed' | null;
  ingestionReport?: IngestionReport | null;
  indexedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

// ─── RAG (module chunks + issue AI answers) ─────────────────────────────────

export interface ModuleChunk {
  id: string;
  chunkIndex: number;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  charCount: number;
  heading?: string | null;
  bookPageStart?: number | null;
  bookPageEnd?: number | null;
  kind?: 'content' | 'contents' | string;
}

export interface IngestionReport {
  pages?: number;
  chunks?: number;
  content_chunks?: number;
  contents_chunks?: number;
  book_page_numbers?: boolean;
  empty_pages?: number[];
  ocr_pages?: number[];
  garbled_pages?: number[];
  duplicate_of?: string | null;
  warnings?: string[];
  source?: string;
  seconds?: number;
  error?: string;
}

export interface ModuleChunksPage {
  module: TrainingModule;
  chunks: ModuleChunk[];
  total: number;
  embeddedCount: number;
  limit: number;
  offset: number;
}

export interface AnswerSource {
  n: number;
  chunk_id: string;
  module_id: string;
  document: string;
  file_name?: string | null;
  chunk_index: number;
  page_start: number | null;
  page_end: number | null;
  content: string;
  similarity: number | null;
  keyword_coverage: number | null;
  matched_terms: string[];
  text_rank: number | null;
  vector_rank: number | null;
  rrf_score: number | null;
  judged_by?: 'similarity' | 'keywords';
}

export interface IssueAiAnswer {
  issue: {
    id: string; category: string; description: string; status: string; cluster: string | null;
    createdAt: string; teacherName?: string; teacherEmail?: string;
  };
  aiAnswer: {
    question: string;
    answer: string;
    status: 'answered' | 'insufficient_context' | 'error';
    confidence: number | null;
    sources: AnswerSource[];
    signals: Record<string, any>;
    model: string | null;
    createdAt: string;
  } | null;
  training: { id: string; moduleId: string | null; status: string; title: string; assignedBy: string | null } | null;
}


export interface TrainingFeedback {
  id: string;
  teacherId: string;
  teacherName: string;
  assignmentId: string;
  moduleId: string;
  rating: number;
  wasHelpful: boolean;
  comment: string | null;
  strengths: string[];
  improvements: string[];
  stillHasIssue: boolean;
  needsAdditionalSupport: boolean;
  createdAt: string;
  module?: { id: string; title: string; competencyArea: string };
}


export interface TeacherTrainingAssignment {
  id: string;
  teacherId: string;
  moduleId: string;
  assignedBy: string;
  assignedReason?: string;
  sourceIssueId?: string;
  status: 'not_started' | 'in_progress' | 'completed' | 'skipped';
  progressPercentage: number;
  assignedDate: string;
  startedAt?: string;
  completedAt?: string;
  dueDate: string;
  videoWatchTimeSeconds: number;
  videoCompleted: boolean;
  module?: TrainingModule;
  personalizedContent?: string;
}


export interface DashboardStats {
  total: number;
  byStatus: {
    pending: number;
    inReview: number;
    resolved: number;
    rejected: number;
  };
  byCategory: {
    academic: number;
    infrastructure: number;
    administrative: number;
    safety: number;
    technology: number;
    other: number;
  };
  byClusters: Record<string, number>;
}


export interface AIResponse {
  suggestion: string;
  inferredGaps?: string[];
  priority?: string;
}


export interface FeedbackIssue extends Issue {
  teacherName: string;
  moduleId?: string;
  moduleName?: string;
  issueType?: string;
  priority?: 'low' | 'medium' | 'high';
}


export interface ModuleUpsertInput {
  title: string;
  description?: string;
  competencyArea?: string;
  moduleType: ModuleType;
  moduleSubtype?: string;
  teacherMaterialType?: string;
  textbookType?: string;
  intendedUse?: string;
  audience: ModuleAudience;
  audienceTags: string[];
  resourceFormat: ResourceFormat;
  sourceOrg?: string;
  sourcePlatform?: string;
  sourceUrl?: string;
  educationLevel?: string;
  classGrades: string[];
  subjectAreas: string[];
  stateCodes: string[];
  board?: string;
  programTags: string[];
  mediumTags: string[];
  language: string;
  tags: string[];
  fullContent?: string;
  targetClusters: string[];
  contextualMetadata?: TrainingModuleContextualMetadata;
  isNcert?: boolean;
  isStateSpecific?: boolean;
  editionLabel?: string;
  publicationYear?: number;
  versionLabel?: string;
  status?: ModuleStatus;
  uploaderAdminId?: string;
}


// ─────────────────────────────────────────────────────────────────────────────
// Row Mapper Functions (utilities - kept for consistency)
// ─────────────────────────────────────────────────────────────────────────────


/**
 * These mappers are kept for potential frontend data transformation,
 * but Supabase rows should no longer reach frontend (backend returns clean objects).
 */

function rowToTeacher(r: any): Teacher {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    cluster: r.cluster,
    employeeId: r.employee_id,
    createdAt: r.created_at,
    status: r.is_active === false ? 'inactive' : 'active',
  };
}

function rowToIssue(r: any): Issue {
  return {
    id: r.id,
    teacherId: r.teacher_id ?? '',
    teacherName: r.teachers?.name ?? r.teacher_name ?? 'Unknown',
    teacherEmail: r.teachers?.email ?? undefined,
    teacherEmployeeId: r.teachers?.employee_id ?? undefined,
    cluster: r.cluster,
    category: r.category,
    description: r.description,
    status: r.status,
    adminRemarks: r.admin_remarks ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    trainingRating: r.training_rating ?? undefined,
    trainingComment: r.training_comment ?? undefined,
  };
}

export function rowToModule(r: any): TrainingModule {
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? '',
    competencyArea: r.competency_area ?? null,
    moduleType: r.module_type ?? 'student_textbook',
    moduleSubtype: r.module_subtype ?? null,
    teacherMaterialType: r.teacher_material_type ?? null,
    textbookType: r.textbook_type ?? null,
    intendedUse: r.intended_use ?? null,
    audience: r.audience ?? 'student',
    audienceTags: r.audience_tags ?? [],
    resourceFormat: r.resource_format ?? 'pdf',
    sourceOrg: r.source_org ?? r.module_source ?? null,
    sourcePlatform: r.source_platform ?? null,
    sourceUrl: r.source_url ?? null,
    educationLevel: r.education_level ?? null,
    classGrades: r.class_grades ?? [],
    subjectAreas: r.subject_areas ?? [],
    stateCodes: r.state_codes ?? [],
    board: r.board ?? null,
    programTags: r.program_tags ?? [],
    mediumTags: r.medium_tags ?? [],
    language: r.language ?? 'English',
    tags: r.tags ?? [],
    fullContent: r.full_content ?? '',
    moduleSource: r.module_source ?? null,
    targetClusters: r.target_clusters ?? [],
    contextualMetadata: r.contextual_metadata ?? {},
    pdfStoragePath: r.pdf_storage_path ?? null,
    isNcert: r.is_ncert ?? false,
    isStateSpecific: r.is_state_specific ?? false,
    fileName: r.file_name ?? null,
    fileSizeBytes: r.file_size_bytes ?? null,
    editionLabel: r.edition_label ?? null,
    publicationYear: r.publication_year ?? null,
    versionLabel: r.version_label ?? null,
    status: r.status ?? 'draft',
    uploaderAdminId: r.uploader_admin_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToFeedback(r: any): TrainingFeedback {
  return {
    id: r.id,
    teacherId: r.teacher_id,
    teacherName: r.teacher_name,
    assignmentId: r.assignment_id,
    moduleId: r.module_id,
    rating: r.rating,
    wasHelpful: r.was_helpful,
    comment: r.comment ?? null,
    strengths: r.strengths ?? [],
    improvements: r.improvements ?? [],
    stillHasIssue: r.still_has_issue,
    needsAdditionalSupport: r.needs_additional_support,
    createdAt: r.created_at,
    module: r.training_modules
      ? {
          id: r.training_modules.id,
          title: r.training_modules.title,
          competencyArea: r.training_modules.competency_area,
        }
      : undefined,
  };
}

function rowToAdmin(r: any): Admin {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    permissions:
      r.permissions ?? {
        view_feedback: true,
        manage_modules: true,
        assign_training: true,
        manage_teachers: true,
      },
    createdAt: r.created_at,
    lastLogin: r.last_login ?? undefined,
    isActive: r.is_active ?? true,
  };
}


// ─────────────────────────────────────────────────────────────────────────────
// API Object (all calls now go through backend)
// ─────────────────────────────────────────────────────────────────────────────


export interface GenerateLessonInput {
  class_name: string;
  subject: string;
  topic: string;
  teacher_id?: string;
  duration_minutes?: number;
  language?: string;
  board?: string;
  learning_objectives?: string[];
  use_module_context?: boolean;
  save?: boolean;
}

export interface LessonSection {
  name: string;
  duration_minutes?: number;
  content?: string;
  activities?: string[];
}

export interface LessonPlanJson {
  title?: string;
  learning_objectives?: string[];
  materials_needed?: string[];
  sections?: LessonSection[];
  differentiation?: { struggling?: string; advanced?: string };
  zero_resource_tips?: string[];
  homework?: string;
  [key: string]: any;
}

export interface AssignmentQuestion {
  type: 'mcq' | 'short_answer' | 'activity' | string;
  question: string;
  options?: string[];
  answer?: string;
}

export interface AssignmentJson {
  title?: string;
  type?: string;
  estimated_minutes?: number;
  questions?: AssignmentQuestion[];
}

export interface GenerateLessonResult {
  success: boolean;
  lesson: LessonPlanJson | null;
  assignment: AssignmentJson | null;
  context_modules: { id: string; title: string }[];
  context_chunks_used: number;
  saved_id: string | null;
}

export interface SaveLessonPlanInput {
  teacher_id: string;
  class_name: string;
  subject: string;
  topic: string;
  lesson_json: LessonPlanJson;
  assignment_json?: AssignmentJson | null;
  board?: string;
  language?: string;
  duration_minutes?: number;
  context_chunks_used?: number;
  notes?: string;
  status?: string;
}

export interface LessonPlanSummary {
  id: string;
  teacher_id: string;
  class_name: string;
  subject: string;
  topic: string;
  board?: string;
  language?: string;
  duration_minutes?: number;
  status?: string;
  created_at: string;
}

export const api = {
  // ─── Dashboard Stats (via backend) ────────────────────────────────────────
  
  async getDashboardStats(): Promise<DashboardStats> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/stats`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch dashboard stats');
    }
    const json = await res.json();
    return json.data?.stats;
  },


  // ─── Teachers (via backend) ───────────────────────────────────────────────
  
  async getTeachers(): Promise<Teacher[]> {
    const res = await fetch(`${API_BASE_URL}/api/admin/teachers`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      throw new Error('Failed to fetch teachers');
    }
    const json = await res.json();
    return json.data?.teachers || [];
  },


  async getTeacher(id: string): Promise<Teacher | null> {
    const res = await fetch(`${API_BASE_URL}/api/admin/teachers/${id}`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json.data?.teacher || null;
  },


  async getClusters(): Promise<string[]> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/clusters`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch clusters');
    }
    const json = await res.json();
    return json.data?.clusters || [];
  },


  async createTeacher(teacher: { name: string; email: string; cluster: string; employeeId: string; password: string }): Promise<Teacher> {
    const res = await fetch(`${API_BASE_URL}/api/admin/teachers`, {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify(teacher),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.error || 'Failed to create teacher');
    }
    const json = await res.json();
    return json.data?.teacher;
  },


  async updateTeacher(
    id: string,
    updates: { name?: string; email?: string; cluster?: string; employeeId?: string; password?: string; isActive?: boolean },
  ): Promise<Teacher> {
    const res = await fetch(`${API_BASE_URL}/api/admin/teachers/${id}`, {
      method: 'PUT',
      headers: getRequestHeaders(),
      body: JSON.stringify(updates),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.error || 'Failed to update teacher');
    }
    const json = await res.json();
    return json.data?.teacher;
  },


  async deleteTeacher(id: string): Promise<void> {
    const res = await fetch(`${API_BASE_URL}/api/admin/teachers/${id}`, {
      method: 'DELETE',
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to delete teacher');
    }
  },


  // ─── Issues (via backend) ─────────────────────────────────────────────────
  
  async getIssues(
    status?: string,
    cluster?: string,
    limit = 50,
    offset = 0,
  ): Promise<{ issues: Issue[]; total: number }> {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (cluster) params.set('cluster', cluster);
    params.set('limit', String(limit));
    params.set('offset', String(offset));

    const res = await fetch(`${API_BASE_URL}/api/dashboard/issues/all?${params}`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch issues');
    }
    const json = await res.json();
    return { issues: json.data?.issues || [], total: json.data?.total || 0 };
  },


  async getAllIssues(): Promise<Issue[]> {
    const { issues } = await api.getIssues();
    return issues;
  },


  async getIssuesByTeacher(teacherId: string): Promise<Issue[]> {
    const res = await fetch(`${API_BASE_URL}/api/admin/teachers/${teacherId}/issues`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch teacher issues');
    }
    const json = await res.json();
    return json.data?.issues || [];
  },


  async getModuleChunks(id: string, opts: { q?: string; limit?: number; offset?: number } = {}): Promise<ModuleChunksPage> {
    const params = new URLSearchParams();
    if (opts.q) params.set('q', opts.q);
    params.set('limit', String(opts.limit ?? 50));
    params.set('offset', String(opts.offset ?? 0));
    const res = await fetch(`${API_BASE_URL}/api/dashboard/modules/${id}/chunks?${params}`, {
      headers: getRequestHeaders(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to load chunks');
    return json.data;
  },

  async reindexModule(id: string): Promise<any> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/modules/${id}/reindex`, {
      method: 'POST',
      headers: getRequestHeaders(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || json.indexing?.error || 'Re-index failed');
    return json;
  },

  async getIssueAiAnswer(id: string): Promise<IssueAiAnswer> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/issues/${id}/ai-answer`, {
      headers: getRequestHeaders(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to load AI answer');
    return json.data;
  },

  async regenerateIssueAiAnswer(id: string): Promise<void> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/issues/${id}/ai-answer/regenerate`, {
      method: 'POST',
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Regenerate failed');
    }
  },

  async getIssueById(id: string): Promise<Issue | null> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/issues/${id}`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json.data?.issue || null;
  },


  async updateIssueStatus(id: string, status: IssueStatus, adminRemarks?: string): Promise<Issue> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/issues/${id}/status`, {
      method: 'PATCH',
      headers: getRequestHeaders(),
      body: JSON.stringify({ status, admin_remarks: adminRemarks }),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.data?.error || 'Failed to update issue status');
    }
    const json = await res.json();
    return json.data?.issue;
  },


  async submitIssue(
    teacherId: string,
    cluster: string,
    category: IssueCategory,
    description: string,
  ): Promise<{ issue: Issue; aiResponse?: AIResponse }> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/issues`, {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify({ teacher_id: teacherId, cluster, category, description }),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.data?.error || 'Failed to submit issue');
    }
    const json = await res.json();
    return json.data?.issue ? { issue: json.data?.issue } : { issue: json.data };
  },


  async deleteIssue(id: string): Promise<void> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/issues/${id}`, {
      method: 'DELETE',
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to delete issue');
    }
  },


  // ─── Training Modules (via backend) ───────────────────────────────────────
  
  async getTrainingModules(): Promise<TrainingModule[]> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/modules`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch modules');
    }
    const json = await res.json();
    return json.data?.modules || [];
  },


  async getModule(id: string): Promise<TrainingModule> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/modules/${id}`, { headers: getRequestHeaders() });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to load module');
    return json.data.module;
  },


  async createModule(moduleData: ModuleUpsertInput): Promise<TrainingModule> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/modules`, {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify(moduleData),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.data?.error || 'Failed to create module');
    }
    const json = await res.json();
    return json.data?.module;
  },


  async updateModule(id: string, moduleData: ModuleUpsertInput): Promise<TrainingModule> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/modules/${id}`, {
      method: 'PUT',
      headers: getRequestHeaders(),
      body: JSON.stringify(moduleData),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.data?.error || 'Failed to update module');
    }
    const json = await res.json();
    return json.data?.module;
  },


  async deleteModule(id: string): Promise<void> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/modules/${id}`, {
      method: 'DELETE',
      headers: getRequestHeaders(),
      credentials: 'include',
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `Failed to delete module: ${res.status}`);
    }
  },


  async uploadModuleWithFile(moduleData: ModuleUpsertInput, file: File): Promise<TrainingModule> {
    const formData = new FormData();
    formData.append('metadata', JSON.stringify(moduleData));
    formData.append('file', file);

    const headers = getRequestHeaders();
    delete headers['Content-Type']; // <-- Let the browser set the multipart boundary!

    const res = await fetch(`${API_BASE_URL}/api/dashboard/modules/upload`, {
      method: 'POST',
      headers: headers,
      body: formData,
    });

    if (!res.ok) {
      const errorJson = await res.json().catch(() => ({}));
      throw new Error(errorJson.error || (res.status === 413 ? 'The file is too large.' : 'Upload failed'));
    }

    const json = await res.json();
    return json.data?.module || json.module; // Unwrap safely
  },


  // ─── Training Feedback (via backend) ──────────────────────────────────────
  
  async getAllTrainingFeedback(): Promise<TrainingFeedback[]> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/training-feedback`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch feedback');
    }
    const json = await res.json();
    return json.data?.feedbacks || [];
  },


  async getTrainingFeedbackByModule(moduleId: string): Promise<TrainingFeedback[]> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/training-feedback/module/${moduleId}`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch module feedback');
    }
    const json = await res.json();
    return json.data?.feedbacks || [];
  },


  async getTrainingFeedbackByTeacher(teacherId: string): Promise<TrainingFeedback[]> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/training-feedback/teacher/${teacherId}`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch teacher feedback');
    }
    const json = await res.json();
    return json.data?.feedbacks || [];
  },


  // ─── Admins (via backend) ─────────────────────────────────────────────────
  
  async getAdmins(): Promise<Admin[]> {
    const res = await fetch(`${API_BASE_URL}/api/admin`, {
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to fetch admins');
    }
    const json = await res.json();
    return json.data?.admins || [];
  },


  async createAdmin(admin: { name: string; email: string; password: string; role?: string }): Promise<Admin> {
    const res = await fetch(`${API_BASE_URL}/api/admin`, {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify(admin),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.data?.error || 'Failed to create admin');
    }
    const json = await res.json();
    return json.data?.admin;
  },


  async updateAdmin(id: string, updates: Partial<Admin>): Promise<Admin> {
    const res = await fetch(`${API_BASE_URL}/api/admin/${id}`, {
      method: 'PUT',
      headers: getRequestHeaders(),
      body: JSON.stringify(updates),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.data?.error || 'Failed to update admin');
    }
    const json = await res.json();
    return json.data?.admin;
  },


  async deleteAdmin(id: string): Promise<void> {
    const res = await fetch(`${API_BASE_URL}/api/admin/${id}`, {
      method: 'DELETE',
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Failed to delete admin');
    }
  },


  async changeAdminPassword(id: string, _currentPassword: string, newPassword: string): Promise<void> {
    const res = await fetch(`${API_BASE_URL}/api/admin/${id}/change-password`, {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify({ currentPassword: _currentPassword, newPassword }),
    });
    if (!res.ok) {
      const json = await res.json();
      throw new Error(json.data?.error || 'Failed to change password');
    }
  },


  // ─── Lesson Planner (backend → AI service, Gemini) ────────────────────────

  async generateLesson(input: GenerateLessonInput): Promise<GenerateLessonResult> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/lessons/generate`, {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify(input),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      throw new Error(json.error || 'Failed to generate lesson plan');
    }
    return json as GenerateLessonResult;
  },

  async saveLessonPlan(plan: SaveLessonPlanInput): Promise<{ plan_id: string }> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/lessons/plans`, {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify(plan),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(json.error || 'Failed to save lesson plan');
    return json;
  },

  async getLessonPlans(params: { teacherId?: string; limit?: number; offset?: number } = {}): Promise<LessonPlanSummary[]> {
    const qs = new URLSearchParams();
    if (params.teacherId) qs.set('teacher_id', params.teacherId);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const res = await fetch(`${API_BASE_URL}/api/dashboard/lessons/plans?${qs}`, { headers: getRequestHeaders() });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(json.error || 'Failed to fetch lesson plans');
    return json.plans ?? json.data?.plans ?? [];
  },

  async getLessonPlan(planId: string): Promise<any> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/lessons/plans/${planId}`, { headers: getRequestHeaders() });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(json.error || 'Failed to fetch lesson plan');
    return json.plan ?? json.data?.plan ?? json;
  },

  async deleteLessonPlan(planId: string): Promise<void> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/lessons/plans/${planId}`, {
      method: 'DELETE',
      headers: getRequestHeaders(),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Failed to delete lesson plan');
    }
  },

  async regenerateAssignment(planId: string, counts: { num_mcq?: number; num_short_answer?: number; num_activity?: number } = {}): Promise<any> {
    const res = await fetch(`${API_BASE_URL}/api/dashboard/lessons/plans/${planId}/assignment`, {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify(counts),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(json.error || 'Failed to regenerate assignment');
    return json.assignment;
  },


  // ─── Health Check ─────────────────────────────────────────────────────────
  
  async healthCheck(): Promise<{ status: string; timestamp: string }> {
    const res = await fetch(`${API_BASE_URL}/health`, { 
      headers: getRequestHeaders() 
    });
    if (!res.ok) {
      throw new Error('Backend unavailable');
    }
    return res.json();
  },
};


export default api;