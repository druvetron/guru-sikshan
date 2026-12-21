# Guru Sikshan — DIET admin guide

Sign in at the app address, choose **DIET admin**. The left menu:

| Page | What it is for |
|---|---|
| **Dashboard** | Totals at a glance. |
| **Library** | Upload books (PDF), see how each was read, test retrieval, re-index. |
| **Sessions** | Every assistant chat: question, the passages used, answer, the exact prompt, verdict, helpful/resolved. CSV export. |
| **Insights** | Usage by week, cluster, subject and book; helpful and resolution rates; **questions we couldn't answer**; Gemini use today. |
| **Evaluation** | Golden questions and one-click quality runs (Hit@1/3, MRR, out-of-context accuracy, groundedness, latency). |
| **Mentor queue** | Chats teachers sent to a mentor. Take one, read the conversation, write advice, mark resolved. |
| **Reports** | Cluster/DIET table for review meetings (sessions, resolution, CPD hours, escalations), CSV; certificates issued. |
| **Users / Admins** | Add teachers and admins, reset passwords, deactivate. |
| Issues, Feedback, Lesson Planner | Earlier tools, unchanged. Every assistant question also appears in Issues. |

## Adding a book

1. **Library → New Resource**. Fill title, class, subject, language, board, state.
   These help reports and filtering. Attach the PDF (max 50 MB).
2. Save. The card shows **Queued → Processing → Ready** (it refreshes by itself).
   Reading a 300-page book takes about a minute; "meaning search: building…" can take a few more.
3. Open **Report** on the card:
   - *Pages, chunks*: how much text was found.
   - *Printed page numbers*: if found, answers cite the **book's** page numbers; otherwise PDF pages.
   - *Empty pages*: pages with no text (pictures, blank pages). Many empty pages = a scanned book;
     those pages are read with OCR.
   - *Garbled pages*: text that came out broken (old Hindi fonts). They are OCR'd too; if many
     remain, get a Unicode PDF of the book.
   - *Duplicate*: the same file is already in the library.
4. Type a teacher-style question in **Retrieval test** at the top. You see the top three passages
   with match % and scores, and whether the assistant would answer or decline.

**Re-index** re-reads a book (after a better PDF, or an upgrade). Teachers keep getting answers
from the old passages until the new ones are ready; if re-reading fails, the old ones stay.

**View chunks** shows every passage with its heading and pages. Contents pages are marked and not searched.

## How answers work (what teachers see)

1. The first question searches the whole library. The best three passages are **pinned** to the chat.
2. If nothing matches well enough, the teacher sees a fixed "not in the library" message — no guessing.
3. Every answer starts with the book, pages and heading (the blue bar), built from the passages, not from the AI.
4. Follow-ups use **only the pinned passages**. Anything else gets the fixed message
   *"Out of context. This is not covered by the sources above."* and a button to search the library again (a new chat).
5. Lesson plans, worksheets and translations must cite the pinned passages, or they are declined.
6. **End chat** makes the chat read-only and records helpful / resolved / note.

## Weekly routine (15 minutes)

1. **Mentor queue**: nothing open for more than 2 days.
2. **Insights → Questions we couldn't answer**: big groups show missing books or sections.
   Add a book, or tell the State team what is missing.
3. **Sessions**, filter *Helpful: No*: read two or three. Is the right book there? Is the answer wrong?
   Add the question to **Evaluation** as a golden question.
4. **Evaluation → Run evaluation** after adding books. Hit@3 should stay high and
   out-of-context accuracy should stay near 100%.

## Golden questions

Add 20–50 real questions. For **in scope**, choose the book and the page range where the answer is
(book page numbers or PDF pages both work). For **out of scope**, add questions the library must decline
(e.g. salary rules, transfer policy). *Also write answers* uses Gemini and checks every sentence is supported.

## Teachers' accounts

**Users → Add**: name, email, employee ID, cluster, a first password. Give the password privately.
Deactivate a teacher who leaves; they are signed out within 15 minutes. To erase a teacher's data
on request, see PRIVACY.md.
