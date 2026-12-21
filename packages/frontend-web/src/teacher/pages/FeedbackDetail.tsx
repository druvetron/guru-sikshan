import { useParams, useNavigate } from 'react-router-dom';
import { useState, useEffect } from 'react';
import { useFeedback } from '@/teacher/contexts/FeedbackContext';
import { MobileLayout } from '@/teacher/components/TeacherLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { CategoryBadge } from '@/components/ui/category-badge';
import { ArrowLeft, MapPin, Calendar, Sparkles, PlayCircle, MessageSquareText, Info, BookOpen } from 'lucide-react';
import { format } from 'date-fns';
import { API_URL, authHeaders } from '@/lib/api';
import { plainAnswer } from '@/lib/plainAnswer';

/** [document, sorted unique pages] for the "From" list */
function groupSources(sources: { document: string; pageStart: number | null }[]): [string, number[]][] {
  const byDoc = new Map<string, Set<number>>();
  for (const s of sources) {
    if (!byDoc.has(s.document)) byDoc.set(s.document, new Set());
    if (s.pageStart) byDoc.get(s.document)!.add(s.pageStart);
  }
  return [...byDoc].map(([doc, pages]) => [doc, [...pages].sort((a, b) => a - b)]);
}

export default function FeedbackDetail() {
  const { id } = useParams<{ id: string }>();
  const { getFeedbackById } = useFeedback();
  const navigate = useNavigate();
  const [aiResponse, setAiResponse] = useState<any>(null);
  const [loadingAI, setLoadingAI] = useState(false);

  const feedback = id ? getFeedbackById(id) : undefined;

  useEffect(() => {
    if (id) fetchAIResponse(id);
  }, [id]);

  const fetchAIResponse = async (feedbackId: string) => {
    setLoadingAI(true);
    try {
      const response = await fetch(`${API_URL}/api/teacher/issues/${feedbackId}/ai-response`, {
        headers: authHeaders(),
      });
      if (response.ok) {
        const data = await response.json();
        setAiResponse(data.aiResponse ?? null);
      }
    } catch (error) {
      console.warn('Could not load the recommended training:', error);
    } finally {
      setLoadingAI(false);
    }
  };

  if (!feedback) return null;

  return (
    <MobileLayout>
      <div className="px-4 py-6">
        {/* Header */}
        <div className="mb-6 flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-xl font-bold text-foreground">Issue Details</h1>
        </div>

        {/* Status & Category */}
        <div className="mb-6 flex flex-wrap items-center gap-2">
          <CategoryBadge category={feedback.category} />
          <StatusBadge status={feedback.status} />
        </div>

        {/* AI answer from the uploaded modules */}
        <Card className={`mb-4 ${aiResponse?.answerStatus === 'answered'
          ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-900/20'
          : 'border-amber-200 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-900/20'}`}>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              {aiResponse?.answerStatus === 'answered'
                ? <><MessageSquareText className="h-5 w-5 text-emerald-700" /> Answer</>
                : <><Info className="h-5 w-5 text-amber-700" /> Answer</>}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {loadingAI ? (
              <div className="text-sm text-muted-foreground">Looking in the training material...</div>
            ) : !aiResponse?.answer ? (
              <div className="text-sm text-muted-foreground">No answer yet. Check back later.</div>
            ) : (
              <>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                  {plainAnswer(aiResponse.answer)}
                </p>
                {aiResponse.sources?.length > 0 && (
                  <div className="border-t border-emerald-200/70 pt-2 text-xs text-muted-foreground">
                    <p className="mb-1 font-medium">From</p>
                    <ul className="space-y-0.5">
                      {groupSources(aiResponse.sources).map(([doc, pages]) => (
                        <li key={doc} className="flex items-start gap-1.5">
                          <BookOpen className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>{doc}{pages.length ? `, p. ${pages.join(', ')}` : ''}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>

        {/* Training assigned for this issue */}
        {aiResponse?.assigned_module && (
          <Card className="mb-6 border-blue-200 bg-blue-50/50 dark:border-blue-800 dark:bg-blue-900/20">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base text-blue-700 dark:text-blue-300">
                <Sparkles className="h-5 w-5" />
                Recommended Training
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-foreground font-medium">{aiResponse.assigned_module}</p>
              <Button
                className="w-full bg-blue-600 hover:bg-blue-700 text-white"
                onClick={() => navigate(aiResponse.training_id ? `/assistant/training/${aiResponse.training_id}` : '/assistant/training')}
              >
                <PlayCircle className="mr-2 h-4 w-4" />
                Start Training Module
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Original Description */}
        <Card className="mb-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Your Report</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-foreground">{feedback.description}</p>
          </CardContent>
        </Card>

        {/* Details */}
        <div className="text-xs text-muted-foreground flex gap-4 px-1">
          <div className="flex items-center gap-1">
            <MapPin className="h-3 w-3" /> {feedback.cluster}
          </div>
          <div className="flex items-center gap-1">
            <Calendar className="h-3 w-3" /> {format(new Date(feedback.createdAt), 'MMM d, yyyy')}
          </div>
        </div>
      </div>
    </MobileLayout>
  );
}