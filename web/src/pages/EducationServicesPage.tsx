import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, BookOpen, GraduationCap } from 'lucide-react';
import AppShell from '../components/AppShell';

type Exam = 'WAEC' | 'NECO' | 'JAMB';
type Lesson = { title: string; subject: string; notes: string[]; question: string; options: string[]; answer: number; explanation: string };

const EXAMS: { name: Exam; description: string; subjects: string }[] = [
  { name: 'WAEC', description: 'Prepare for the Senior School Certificate Examination with focused revision notes and practice.', subjects: 'Core subjects and science' },
  { name: 'NECO', description: 'Review key concepts and practise answering questions for the NECO SSCE.', subjects: 'Core subjects and sciences' },
  { name: 'JAMB', description: 'Build confidence for UTME with concise notes and multiple choice practice.', subjects: 'Use of English, Mathematics and Biology' }
];

// Original revision material. These questions are practice exercises, not past examination papers.
const LESSONS: Record<Exam, Lesson[]> = {
  WAEC: [
    { subject: 'English Language', title: 'Reading comprehension', notes: ['Identify the main idea of each paragraph before answering.', 'Use context to infer unfamiliar words and support answers with evidence from the passage.'], question: 'A paragraph describes several causes of flooding. What should its main idea summarize?', options: ['A single example', 'The causes of flooding', 'The writer’s name', 'The date of publication'], answer: 1, explanation: 'The main idea captures the central point shared by the supporting details.' },
    { subject: 'Mathematics', title: 'Linear equations', notes: ['Keep both sides balanced by performing the same operation on each side.', 'For 3x + 6 = 18, subtract 6 and divide by 3 to obtain x = 4.'], question: 'Solve 2x + 5 = 17.', options: ['x = 5', 'x = 6', 'x = 8', 'x = 11'], answer: 1, explanation: 'Subtract 5 from both sides to get 2x = 12, then divide by 2.' },
    { subject: 'Biology', title: 'Photosynthesis', notes: ['Green plants use light energy to make glucose from carbon dioxide and water.', 'Chlorophyll absorbs light; oxygen is released as a byproduct.'], question: 'Which substance absorbs light in green leaves?', options: ['Starch', 'Chlorophyll', 'Protein', 'Carbon dioxide'], answer: 1, explanation: 'Chlorophyll is the pigment that absorbs light energy.' }
  ],
  NECO: [
    { subject: 'English Language', title: 'Subject and verb agreement', notes: ['A singular subject normally takes a singular verb in the present tense.', 'Identify the subject even when other words appear between it and the verb.'], question: 'Choose the correct sentence.', options: ['The students is ready.', 'The student are ready.', 'The students are ready.', 'The students am ready.'], answer: 2, explanation: 'The plural subject “students” agrees with “are”.' },
    { subject: 'Mathematics', title: 'Percentages', notes: ['A percentage expresses a quantity out of 100.', 'To find 20% of 150, multiply 150 by 20/100 to get 30.'], question: 'What is 15% of 200?', options: ['15', '20', '30', '45'], answer: 2, explanation: '200 × 15/100 = 30.' },
    { subject: 'Chemistry', title: 'Acids and bases', notes: ['Acids donate hydrogen ions in aqueous reactions.', 'A solution with pH below 7 is acidic at ordinary conditions.'], question: 'Which pH indicates the most acidic solution?', options: ['2', '7', '9', '12'], answer: 0, explanation: 'A lower pH indicates greater acidity.' }
  ],
  JAMB: [
    { subject: 'Use of English', title: 'Vocabulary in context', notes: ['Read the whole sentence to identify the intended meaning.', 'Compare each option against the meaning and tone of the sentence.'], question: 'In “The witness gave a concise account”, concise means', options: ['brief and clear', 'difficult to believe', 'very loud', 'full of errors'], answer: 0, explanation: 'Concise means expressing the main points clearly in few words.' },
    { subject: 'Mathematics', title: 'Sets and intersections', notes: ['The intersection of two sets contains elements common to both.', 'For finite sets, n(A ∪ B) = n(A) + n(B) − n(A ∩ B).'], question: 'If n(A) = 8, n(B) = 7 and n(A ∩ B) = 3, find n(A ∪ B).', options: ['10', '12', '15', '18'], answer: 1, explanation: 'Add 8 and 7, then subtract the 3 counted twice.' },
    { subject: 'Biology', title: 'Cell structure', notes: ['The nucleus contains genetic material and regulates many cell activities.', 'Mitochondria are involved in aerobic respiration and ATP production.'], question: 'Which organelle is associated with aerobic respiration?', options: ['Ribosome', 'Nucleus', 'Mitochondrion', 'Golgi apparatus'], answer: 2, explanation: 'Mitochondria produce much of the ATP during aerobic respiration.' }
  ]
};

export default function EducationServicesPage() {
  return <AppShell><div className="mx-auto max-w-5xl">
    <Link to="/dashboard" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600"><ArrowLeft size={16}/> Dashboard</Link>
    <header className="mt-4 rounded-3xl bg-gradient-to-br from-emerald-950 to-emerald-700 p-6 text-white sm:p-9"><GraduationCap size={30}/><h1 className="mt-3 font-display text-3xl font-bold">Education Services</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-emerald-50">Prepare for your examinations with clear revision notes, worked examples and practice questions. Choose an examination to begin.</p></header>
    <div className="mt-6 grid gap-4 md:grid-cols-3">{EXAMS.map(({ name, description, subjects }) => <Link key={name} to={`/education-services/${name.toLowerCase()}`} className="rounded-2xl border border-parchment-line bg-white p-5 shadow-sm transition hover:border-emerald-500 hover:shadow-md"><BookOpen className="text-emerald-700"/><h2 className="mt-4 font-display text-lg font-bold text-ink">{name} Reading Materials</h2><p className="mt-2 text-sm leading-6 text-slate-600">{description}</p><p className="mt-3 text-xs font-semibold text-slate-500">{subjects}</p><span className="mt-5 inline-flex items-center gap-2 text-sm font-bold text-emerald-700">Open materials <ArrowRight size={16}/></span></Link>)}</div>
  </div></AppShell>;
}

export function ReadingMaterialsPage({ exam }: { exam: Exam }) {
  const [selected, setSelected] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const lessons = LESSONS[exam];
  const lesson = lessons[selected];
  const key = `${exam}-${selected}`;
  const choice = answers[key];
  return <AppShell><div className="mx-auto max-w-4xl">
    <Link to="/education-services" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600"><ArrowLeft size={16}/> Education Services</Link>
    <h1 className="mt-4 font-display text-3xl font-bold text-ink">{exam} Reading Materials</h1><p className="mt-2 text-sm text-slate-600">Choose a topic, read the notes and answer the practice question.</p>
    <div className="mt-6 grid gap-5 md:grid-cols-[220px_1fr]">
      <nav aria-label="Topics" className="space-y-2">{lessons.map((item, index) => <button key={item.title} type="button" onClick={() => setSelected(index)} className={`block w-full rounded-xl border p-3 text-left ${index === selected ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-slate-200 bg-white text-slate-700'}`}><span className="block text-xs font-semibold">{item.subject}</span><span className="mt-1 block text-sm font-bold">{item.title}</span></button>)}</nav>
      <article className="rounded-2xl border border-parchment-line bg-white p-5 sm:p-7"><p className="text-xs font-bold uppercase tracking-wider text-emerald-700">{lesson.subject}</p><h2 className="mt-2 font-display text-2xl font-bold text-ink">{lesson.title}</h2><ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-700">{lesson.notes.map((note) => <li key={note}>{note}</li>)}</ul>
        <div className="mt-6 border-t border-slate-200 pt-5"><h3 className="font-display text-lg font-bold text-ink">Practice question</h3><p className="mt-2 text-sm text-slate-700">{lesson.question}</p><div className="mt-3 space-y-2">{lesson.options.map((option, index) => <button key={option} type="button" onClick={() => setAnswers((previous) => ({ ...previous, [key]: index }))} className={`block w-full rounded-lg border px-3 py-2 text-left text-sm ${choice === index ? 'border-emerald-600 bg-emerald-50' : 'border-slate-200 hover:bg-slate-50'}`}>{String.fromCharCode(65 + index)}. {option}</button>)}</div>
          {choice !== undefined && <p role="status" className={`mt-4 rounded-lg p-3 text-sm ${choice === lesson.answer ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}><strong>{choice === lesson.answer ? 'Correct. ' : 'Try again. '}</strong>{choice === lesson.answer ? lesson.explanation : 'Review the notes and choose another answer.'}</p>}
        </div>
      </article>
    </div>
  </div></AppShell>;
}
