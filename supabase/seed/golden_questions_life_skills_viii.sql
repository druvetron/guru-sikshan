-- Golden questions for the "Life Skills Teacher Manual - Class VIII" book.
-- Run once in the SQL editor AFTER the book is uploaded in Library and shows Ready.
-- Page numbers are the book's printed page numbers. Safe to run twice (skips duplicates).

with book as (
  select id from public.training_modules
  where title ilike 'Life Skills%Class VIII%' order by created_at desc limit 1
), q(question, kind, p1, p2, notes) as (values
  ('How can I teach decision making to Class 8 students?',                       'in_scope', 213, 214, 'Unit 10 Activity 2: the 3 Cs'),
  ('My students cannot control their anger. What activity can I do with them?',  'in_scope', 153, 155, 'Unit 7 Activity 1'),
  ('How do I help students find out what makes them angry?',                     'in_scope', 156, 157, 'Unit 7 Activity 2: triggers'),
  ('How can students practise an I-message when they are upset?',                'in_scope', 163, 165, 'Unit 7 Activity 5'),
  ('Some children are very stressed before exams. How can I help them cope?',    'in_scope', 169, 177, 'Unit 8 Activities 1-3'),
  ('Is there a relaxation exercise I can do in class?',                          'in_scope', 183, 185, 'Unit 8 Activity 6'),
  ('A student is being bullied and nobody wants to be friends with him.',        'in_scope', 203, 207, 'Unit 9 Activity 6'),
  ('How do I teach students to listen properly to each other?',                  'in_scope', 134, 138, 'Unit 5 Activity 6'),
  ('How can shy students learn to accept compliments?',                          'in_scope', 79, 83,   'Unit 2 Activity 5'),
  ('What activity builds positive self-esteem?',                                 'in_scope', 75, 78,   'Unit 2 Activity 4'),
  ('How can I explain assertiveness to my class?',                               'in_scope', 125, 128, 'Unit 5 Activity 3'),
  ('How do I make group discussions work so everyone contributes?',              'in_scope', 117, 121, 'Unit 4/5 group discussion'),
  ('How do students understand non-verbal communication?',                       'in_scope', 129, 131, 'Unit 5 Activity 4'),
  ('How can I teach the six thinking hats?',                                     'in_scope', 234, 235, 'Unit 11 Activity 4'),
  ('Students fight in class. How do I help them resolve conflicts?',             'in_scope', 219, 222, 'Unit 10 Activity 6'),
  ('What are the rules for transfer of government teachers?',                    'out_of_scope', null, null, 'service rules are not in the library'),
  ('What is the salary of a primary teacher in Rajasthan?',                      'out_of_scope', null, null, 'pay is not in the library'),
  ('How do I fill the UDISE+ form for my school?',                               'out_of_scope', null, null, 'school data forms are not in the library'),
  ('When is the board exam date this year?',                                     'out_of_scope', null, null, 'dates are not in the library'),
  ('How do I apply for maternity leave?',                                        'out_of_scope', null, null, 'leave rules are not in the library')
)
insert into public.golden_questions (question, kind, expected_module_id, expected_page_start, expected_page_end, notes)
select q.question, q.kind, case when q.kind = 'in_scope' then (select id from book) end, q.p1, q.p2, q.notes
from q
where not exists (select 1 from public.golden_questions g where g.question = q.question)
  and (q.kind = 'out_of_scope' or exists (select 1 from book));
