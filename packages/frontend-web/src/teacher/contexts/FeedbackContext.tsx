import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { API_URL, authHeaders, handleUnauthorized } from '@/lib/api';

export type IssueCategory = 'academic' | 'infrastructure' | 'administrative' | 'safety' | 'technology' | 'other';
export type IssueStatus = 'pending' | 'in_review' | 'training_assigned' | 'resolved' | 'rejected';

/** Backend stores 'reviewed'; the app shows it as 'in_review'. */
const toStatus = (s: string): IssueStatus => (s === 'reviewed' ? 'in_review' : s) as IssueStatus;

const toFeedback = (f: any): Feedback => ({
  id: f.id,
  teacherId: f.teacherId,
  cluster: f.cluster,
  category: f.category as IssueCategory,
  description: f.description,
  status: toStatus(f.status),
  createdAt: new Date(f.createdAt),
  updatedAt: new Date(f.updatedAt ?? f.createdAt),
  adminRemarks: f.adminRemarks,
  sessionId: f.sessionId ?? null,
});

export interface Feedback {
  id: string;
  teacherId: string;
  cluster: string;
  category: IssueCategory;
  description: string;
  status: IssueStatus;
  createdAt: Date;
  updatedAt: Date;
  adminRemarks?: string;
  sessionId?: string | null;
  aiResponse?: {  
    suggestion: string;
    inferredGaps: string[];
    priority: string;
  };
}

interface FeedbackContextType {
  feedbacks: Feedback[];
  isLoading: boolean;
  submitFeedback: (data: Omit<Feedback, 'id' | 'status' | 'createdAt' | 'updatedAt'>) => Promise<{
    success: boolean;
    aiResponse?: {
      suggestion: string;
      inferredGaps: string[];
      priority: string;
    };
  }>;
  getFeedbackById: (id: string) => Feedback | undefined;
  refreshFeedbacks: () => Promise<void>;
  pendingCount: number;
  inReviewCount: number;
  resolvedCount: number;
  error: string | null;
}

const FeedbackContext = createContext<FeedbackContextType | undefined>(undefined);


export function FeedbackProvider({ children }: { children: ReactNode }) {
  const { teacher, isAuthenticated } = useAuth();
  const [feedbacks, setFeedbacks] = useState<Feedback[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch feedbacks when teacher logs in
  useEffect(() => {
    if (isAuthenticated && teacher?.id) {
      refreshFeedbacks();
    } else {
      setFeedbacks([]);
    }
  }, [isAuthenticated, teacher?.id]);

  const refreshFeedbacks = async () => {
    if (!teacher?.id) return;

    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch(`${API_URL}/api/teacher/issues`, { headers: authHeaders() });
      if (handleUnauthorized(response)) return;
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to fetch issues');
      }

      setFeedbacks((data.issues ?? []).map(toFeedback));
    } catch (err) {
      console.error('❌ Error fetching feedbacks:', err);
      setError(err instanceof Error ? err.message : 'Failed to load feedbacks');
    } finally {
      setIsLoading(false);
    }
  };

  const submitFeedback = async (data: Omit<Feedback, 'id' | 'status' | 'createdAt' | 'updatedAt'>): Promise<{success: boolean; aiResponse?: any}> => {
    if (!teacher?.id) {
      setError('You must be logged in to submit feedback');
      return { success: false };
    }
  
    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch(`${API_URL}/api/teacher/issues`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          cluster: data.cluster,
          category: data.category,
          description: data.description,
        }),
      });
      if (handleUnauthorized(response)) return { success: false };

      const result = await response.json();
      if (!response.ok || !result.success || !result.issue) {
        throw new Error(result.error || 'Failed to submit issue');
      }

      const newFeedback: Feedback = { ...toFeedback(result.issue), aiResponse: result.aiResponse ?? undefined };
      // The AI may already have assigned a training, which changes the status
      if (result.aiResponse?.assignedModule) newFeedback.status = 'training_assigned';

      setFeedbacks(prev => [newFeedback, ...prev]);
      setIsLoading(false);
      return { success: true, aiResponse: result.aiResponse };
    } catch (err) {
      console.error('❌ Error submitting feedback:', err);
      setError(err instanceof Error ? err.message : 'Failed to submit feedback');
      setIsLoading(false);
      return { success: false };
    }
  };

  const getFeedbackById = (id: string) => feedbacks.find(f => f.id === id);

  const pendingCount = feedbacks.filter(f => f.status === 'pending').length;
  const inReviewCount = feedbacks.filter(f => f.status === 'in_review').length;
  const resolvedCount = feedbacks.filter(f => f.status === 'resolved').length;

  return (
    <FeedbackContext.Provider value={{
      feedbacks,
      isLoading,
      submitFeedback,
      getFeedbackById,
      refreshFeedbacks,
      pendingCount,
      inReviewCount,
      resolvedCount,
      error,
    }}>
      {children}
    </FeedbackContext.Provider>
  );
}

export function useFeedback() {
  const context = useContext(FeedbackContext);
  if (context === undefined) {
    throw new Error('useFeedback must be used within a FeedbackProvider');
  }
  return context;
}