import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { plainAnswer } from '@/lib/plainAnswer';
import { API_URL, authHeaders, handleUnauthorized } from '@/lib/api';

export type TrainingStatus = 'not_started' | 'in_progress' | 'completed';

export interface TrainingModule {
  id: string;
  title: string;
  description: string;
  category: string;
  totalLessons: number;
  completedLessons: number;
  status: TrainingStatus;
  dueDate: Date;
  assignedAt: Date;
  completedAt?: Date;
  downloadUrl?: string;
  materials: TrainingMaterial[];
}

export interface TrainingMaterial {
  id: string;
  name: string;
  type: 'pdf' | 'video' | 'document' | 'presentation';
  size: string;
  downloadUrl: string;
}

export interface TrainingFeedback {
  id: string;
  trainingId: string;
  rating: number;
  comment: string;
  submittedAt: Date;
}

interface TrainingContextType {
  trainings: TrainingModule[];
  feedbacks: TrainingFeedback[];
  isLoading: boolean;
  getTrainingById: (id: string) => TrainingModule | undefined;
  reload: () => void;
  updateProgress: (trainingId: string, completedLessons: number) => void;
  submitTrainingFeedback: (trainingId: string, rating: number, comment: string) => Promise<boolean>;
  getFeedbackByTrainingId: (trainingId: string) => TrainingFeedback | undefined;
  notStartedCount: number;
  inProgressCount: number;
  completedCount: number;
}

const TrainingContext = createContext<TrainingContextType | undefined>(undefined);

const TOTAL_LESSONS = 10; // progress is stored as a percentage; shown as 10 steps
const DUE_DAYS = 14;

const pretty = (s?: string | null) =>
  s ? s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'General';

function toTraining(t: any): TrainingModule {
  const pct = Math.max(0, Math.min(100, Number(t.completionPercentage) || 0));
  const completedLessons = Math.round((pct / 100) * TOTAL_LESSONS);
  const status: TrainingStatus =
    pct >= 100 || t.status === 'completed' ? 'completed' : pct > 0 ? 'in_progress' : 'not_started';
  const assignedAt = new Date(t.createdAt);
  return {
    id: t.id,
    title: t.title,
    description: plainAnswer(t.personalizedContent || t.description || ''),
    category: pretty(t.competencyArea),
    totalLessons: TOTAL_LESSONS,
    completedLessons,
    status,
    dueDate: new Date(assignedAt.getTime() + DUE_DAYS * 24 * 60 * 60 * 1000),
    assignedAt,
    completedAt: status === 'completed' ? new Date() : undefined,
    materials: [],
  };
}

export function TrainingProvider({ children }: { children: ReactNode }) {
  const { teacher, isAuthenticated } = useAuth();
  const [trainings, setTrainings] = useState<TrainingModule[]>([]);
  const [moduleIds, setModuleIds] = useState<Record<string, string | null>>({});
  const [feedbacks, setFeedbacks] = useState<TrainingFeedback[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey((k) => k + 1);

  const feedbackKey = teacher ? `trainingFeedbacks:${teacher.id}` : '';

  useEffect(() => {
    if (!isAuthenticated || !teacher) {
      setTrainings([]);
      setFeedbacks([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    fetch(`${API_URL}/api/teacher/trainings`, { headers: authHeaders() })
      .then(async (res) => {
        if (handleUnauthorized(res)) return;
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load trainings');
        const rows = data.trainings ?? [];
        setTrainings(rows.map(toTraining));
        setModuleIds(Object.fromEntries(rows.map((r: any) => [r.id, r.moduleId ?? null])));
      })
      .catch((err) => console.error('Error loading trainings:', err))
      .finally(() => setIsLoading(false));

    // Submitted ratings are remembered locally so the UI can show "already rated"
    const stored = localStorage.getItem(`trainingFeedbacks:${teacher.id}`);
    setFeedbacks(stored ? JSON.parse(stored).map((f: any) => ({ ...f, submittedAt: new Date(f.submittedAt) })) : []);
  }, [isAuthenticated, teacher?.id, reloadKey]);

  const getTrainingById = (id: string) => trainings.find(t => t.id === id);

  const updateProgress = (trainingId: string, completedLessons: number) => {
    const training = trainings.find(t => t.id === trainingId);
    if (!training) return;
    const clamped = Math.max(0, Math.min(completedLessons, training.totalLessons));
    const pct = Math.round((clamped / training.totalLessons) * 100);
    const newStatus: TrainingStatus = clamped === 0 ? 'not_started' : clamped >= training.totalLessons ? 'completed' : 'in_progress';

    setTrainings(prev => prev.map(t => t.id === trainingId
      ? { ...t, completedLessons: clamped, status: newStatus, completedAt: newStatus === 'completed' ? new Date() : undefined }
      : t));

    fetch(`${API_URL}/api/teacher/trainings/${trainingId}/progress`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({
        completionPercentage: pct,
        status: newStatus === 'not_started' ? 'assigned' : newStatus,
      }),
    }).then(handleUnauthorized).catch((err) => console.error('Error saving progress:', err));
  };

  const submitTrainingFeedback = async (trainingId: string, rating: number, comment: string): Promise<boolean> => {
    const res = await fetch(`${API_URL}/api/teacher/training-feedback`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        assignmentId: trainingId,
        moduleId: moduleIds[trainingId] ?? null,
        rating,
        comment,
        wasHelpful: rating >= 3,
      }),
    });
    if (handleUnauthorized(res) || !res.ok) return false;

    const newFeedback: TrainingFeedback = { id: Date.now().toString(), trainingId, rating, comment, submittedAt: new Date() };
    const updated = [...feedbacks, newFeedback];
    setFeedbacks(updated);
    if (feedbackKey) localStorage.setItem(feedbackKey, JSON.stringify(updated));
    return true;
  };
  const getFeedbackByTrainingId = (trainingId: string) => feedbacks.find(f => f.trainingId === trainingId);

  const notStartedCount = trainings.filter(t => t.status === 'not_started').length;
  const inProgressCount = trainings.filter(t => t.status === 'in_progress').length;
  const completedCount = trainings.filter(t => t.status === 'completed').length;

  return (
    <TrainingContext.Provider value={{
      trainings,
      feedbacks,
      isLoading,
      getTrainingById,
      reload,
      updateProgress,
      submitTrainingFeedback,
      getFeedbackByTrainingId,
      notStartedCount,
      inProgressCount,
      completedCount,
    }}>
      {children}
    </TrainingContext.Provider>
  );
}

export function useTraining() {
  const context = useContext(TrainingContext);
  if (context === undefined) {
    throw new Error('useTraining must be used within a TrainingProvider');
  }
  return context;
}
