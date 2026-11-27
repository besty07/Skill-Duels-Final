import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, Minus, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react';
import { adminApi, errorMessage, isApiError, qk, type QuestionListParams } from '@/api';
import { useToast } from '@/context/ToastContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { InputField, SelectField, TextareaField } from '@/components/ui/Field';
import { EmptyState, Pagination, Skeleton, Tag } from '@/components/ui/Primitives';
import { MAX_OPTIONS, MIN_OPTIONS, hasErrors, validateQuestion, type QuestionFormErrors, type QuestionFormValues } from '@/lib/validation';
import type { Difficulty, Question, QuestionInput } from '@/types';

const LIMIT = 20;

function blankQuestion(categoryId: string): QuestionFormValues {
  return { categoryId, text: '', options: ['', '', '', ''], correctIndex: 0, difficulty: 'medium', explanation: '', timeLimitMs: 15000, isActive: true };
}

function toValues(q: Question): QuestionFormValues {
  return { categoryId: q.categoryId, text: q.text, options: [...q.options], correctIndex: q.correctIndex, difficulty: q.difficulty, explanation: q.explanation ?? '', timeLimitMs: q.timeLimitMs, isActive: q.isActive };
}

function toPayload(v: QuestionFormValues): Partial<QuestionInput> {
  return {
    categoryId: v.categoryId,
    text: v.text.trim(),
    options: v.options.map((o) => o.trim()),
    correctIndex: v.correctIndex,
    difficulty: v.difficulty,
    explanation: v.explanation.trim() || undefined,
    timeLimitMs: v.timeLimitMs,
    isActive: v.isActive,
  };
}

export function AdminQuestions() {
  useDocumentTitle('Admin · Questions');
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const categoryId = searchParams.get('categoryId') ?? '';
  const difficulty = searchParams.get('difficulty') ?? '';
  const isActive = searchParams.get('isActive') ?? '';
  const page = Math.max(1, Number(searchParams.get('page') ?? '1') || 1);
  const search = searchParams.get('search') ?? '';
  const [searchInput, setSearchInput] = useState(search);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setSearchParams(next, { replace: true });
  };

  // Debounce the search box into the URL.
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (searchInput !== search) setParam('search', searchInput.trim());
    }, 350);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  const params: QuestionListParams = useMemo(
    () => ({ categoryId: categoryId || undefined, search: search || undefined, difficulty: difficulty || undefined, isActive: isActive === '' ? '' : isActive === 'true', page, limit: LIMIT }),
    [categoryId, search, difficulty, isActive, page],
  );

  const categories = useQuery({ queryKey: qk.adminCategories, queryFn: adminApi.categories.list });
  const questions = useQuery({ queryKey: qk.adminQuestions(params), queryFn: () => adminApi.questions.list(params), placeholderData: keepPreviousData });
  const categoryName = (id: string) => categories.data?.categories.find((c) => c.id === id)?.name ?? '—';

  /* Editor ---------------------------------------------------------- */
  const [editing, setEditing] = useState<Question | 'new' | null>(null);
  const [values, setValues] = useState<QuestionFormValues>(() => blankQuestion(categoryId));
  const [errors, setErrors] = useState<QuestionFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Question | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'questions'] });
    void queryClient.invalidateQueries({ queryKey: qk.adminCategories });
    void queryClient.invalidateQueries({ queryKey: qk.categories });
    void queryClient.invalidateQueries({ queryKey: qk.adminStats });
  };

  const open = (target: Question | 'new') => {
    setEditing(target);
    setValues(target === 'new' ? blankQuestion(categoryId || categories.data?.categories[0]?.id || '') : toValues(target));
    setErrors({});
    setFormError(null);
  };

  const save = useMutation({
    mutationFn: (v: QuestionFormValues) => (editing && editing !== 'new' ? adminApi.questions.update(editing.id, toPayload(v)) : adminApi.questions.create(toPayload(v))),
    onSuccess: () => {
      invalidate();
      notify({ kind: 'success', title: editing === 'new' ? 'Question added' : 'Question updated', description: editing === 'new' ? 'It is available to the next duel in its category.' : undefined });
      setEditing(null);
    },
    onError: (err) => {
      if (isApiError(err) && err.details) {
        const d = err.details;
        setErrors((prev) => ({ ...prev, text: d.text ?? prev.text, options: d.options ?? prev.options, correctIndex: d.correctIndex ?? prev.correctIndex, categoryId: d.categoryId ?? prev.categoryId, timeLimitMs: d.timeLimitMs ?? prev.timeLimitMs }));
      }
      setFormError(errorMessage(err));
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => adminApi.questions.remove(id),
    onSuccess: () => {
      invalidate();
      notify({ kind: 'success', title: 'Question deleted' });
      setDeleting(null);
    },
    onError: (err) => notify({ kind: 'error', title: 'Could not delete question', description: errorMessage(err) }),
  });

  const toggleActive = useMutation({
    mutationFn: (q: Question) => adminApi.questions.update(q.id, { isActive: !q.isActive }),
    onSuccess: (res) => {
      invalidate();
      notify({ kind: 'success', title: res.question.isActive ? 'Question activated' : 'Question hidden' });
    },
    onError: (err) => notify({ kind: 'error', title: 'Update failed', description: errorMessage(err) }),
  });

  const bulk = useMutation({
    mutationFn: (items: Partial<QuestionInput>[]) => adminApi.questions.bulk(items),
    onSuccess: (res) => {
      invalidate();
      notify({ kind: 'success', title: `${res.inserted} question${res.inserted === 1 ? '' : 's'} imported` });
      setImportOpen(false);
      setImportText('');
    },
    onError: (err) => setImportError(errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next = validateQuestion(values);
    setErrors(next);
    setFormError(null);
    if (hasErrors(next)) return;
    save.mutate(values);
  };

  const submitImport = (e: FormEvent) => {
    e.preventDefault();
    setImportError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      setImportError('That is not valid JSON.');
      return;
    }
    const arr = Array.isArray(parsed) ? parsed : (parsed as { questions?: unknown })?.questions;
    if (!Array.isArray(arr) || arr.length === 0) {
      setImportError('Provide a JSON array of questions (or an object with a "questions" array).');
      return;
    }
    const items = (arr as Partial<QuestionInput>[]).map((q) => ({ ...q, categoryId: q.categoryId || categoryId || undefined }));
    if (items.some((q) => !q.categoryId)) {
      setImportError('Every question needs a categoryId — or filter the list by a category first to apply it to all.');
      return;
    }
    bulk.mutate(items);
  };

  const setOption = (i: number, text: string) => setValues((v) => ({ ...v, options: v.options.map((o, idx) => (idx === i ? text : o)) }));
  const addOption = () => setValues((v) => (v.options.length >= MAX_OPTIONS ? v : { ...v, options: [...v.options, ''] }));
  const removeOption = (i: number) =>
    setValues((v) => {
      if (v.options.length <= MIN_OPTIONS) return v;
      const options = v.options.filter((_, idx) => idx !== i);
      const correctIndex = v.correctIndex === i ? 0 : v.correctIndex > i ? v.correctIndex - 1 : v.correctIndex;
      return { ...v, options, correctIndex };
    });

  const list = questions.data?.questions ?? [];
  const activeFilters = [categoryId, difficulty, isActive, search].filter(Boolean).length;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Questions</h1>
          <p>Players never see the correct answer until the reveal phase of a duel. Edits do not affect matches already in progress.</p>
        </div>
        <div className="row">
          <Button variant="outline" onClick={() => { setImportOpen(true); setImportError(null); }} icon={<Upload size={16} aria-hidden="true" />}>
            Import JSON
          </Button>
          <Button variant="primary" onClick={() => open('new')} icon={<Plus size={16} aria-hidden="true" />} data-testid="button-add-question">
            New question
          </Button>
        </div>
      </header>

      <form className="filters card" onSubmit={(e) => e.preventDefault()} aria-label="Filter questions">
        <div className="card-body filters-row">
          <InputField id="q-search" label="Search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Question text…" trailing={<span className="btn btn-ghost btn-icon btn-sm" aria-hidden="true"><Search size={16} /></span>} data-testid="input-question-search" />
          <SelectField id="q-category" label="Category" value={categoryId} onChange={(e) => setParam('categoryId', e.target.value)}>
            <option value="">All categories</option>
            {(categories.data?.categories ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.isActive ? '' : ' (hidden)'}
              </option>
            ))}
          </SelectField>
          <SelectField id="q-difficulty" label="Difficulty" value={difficulty} onChange={(e) => setParam('difficulty', e.target.value)}>
            <option value="">Any</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </SelectField>
          <SelectField id="q-active" label="Status" value={isActive} onChange={(e) => setParam('isActive', e.target.value)}>
            <option value="">All</option>
            <option value="true">Active</option>
            <option value="false">Hidden</option>
          </SelectField>
          {activeFilters > 0 && (
            <Button variant="ghost" size="sm" onClick={() => { setSearchInput(''); setSearchParams({}, { replace: true }); }} style={{ alignSelf: 'end' }}>
              Clear filters
            </Button>
          )}
        </div>
      </form>

      {questions.isError && <Alert kind="error">{errorMessage(questions.error)}</Alert>}

      {questions.isLoading ? (
        <Skeleton block style={{ height: '20rem' }} />
      ) : list.length === 0 ? (
        <div className="card">
          <EmptyState icon={<ListChecks size={36} aria-hidden="true" />} title={activeFilters ? 'No questions match these filters' : 'No questions yet'} description={activeFilters ? 'Loosen the filters or add a question to this category.' : 'Add the first question to open this category for duels.'} action={<Button variant="primary" onClick={() => open('new')}>Add a question</Button>} />
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table questions-table" aria-busy={questions.isFetching || undefined}>
            <caption className="visually-hidden">Question bank{categoryId ? ` for ${categoryName(categoryId)}` : ''}</caption>
            <thead>
              <tr>
                <th scope="col">Question</th>
                <th scope="col">Category</th>
                <th scope="col">Difficulty</th>
                <th scope="col" className="num">
                  Time
                </th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((q) => (
                <tr key={q.id} data-testid={`row-question-${q.id}`}>
                  <td style={{ maxWidth: '30rem' }}>
                    <div className="strong" style={{ whiteSpace: 'normal' }}>
                      {q.text}
                    </div>
                    <div className="text-xs muted">
                      {q.options.length} options · answer: {q.options[q.correctIndex]}
                    </div>
                  </td>
                  <td>{categoryName(q.categoryId)}</td>
                  <td>
                    <Tag tone={q.difficulty === 'hard' ? 'error' : q.difficulty === 'medium' ? 'gold' : 'success'}>{q.difficulty}</Tag>
                  </td>
                  <td className="num mono">{Math.round(q.timeLimitMs / 1000)}s</td>
                  <td>
                    <button type="button" className={`tag ${q.isActive ? 'tag-success' : ''}`} onClick={() => toggleActive.mutate(q)} aria-label={`${q.isActive ? 'Hide' : 'Activate'} question: ${q.text}`} aria-pressed={q.isActive} title={q.isActive ? 'Click to hide' : 'Click to activate'}>
                      {q.isActive ? 'Active' : 'Hidden'}
                    </button>
                  </td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 'var(--space-1)' }}>
                      <Button variant="ghost" size="sm" iconOnly onClick={() => open(q)} aria-label={`Edit question: ${q.text}`} data-testid={`button-edit-question-${q.id}`}>
                        <Pencil size={16} aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="sm" iconOnly onClick={() => setDeleting(q)} aria-label={`Delete question: ${q.text}`} data-testid={`button-delete-question-${q.id}`}>
                        <Trash2 size={16} aria-hidden="true" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {questions.data && <Pagination page={page} limit={LIMIT} total={questions.data.total} onChange={(p) => setParam('page', String(p))} />}

      {/* Editor dialog ------------------------------------------------ */}
      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'New question' : 'Edit question'}
        size="lg"
        locked={save.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" form="question-form" variant="primary" loading={save.isPending} data-testid="button-save-question">
              {editing === 'new' ? 'Add question' : 'Save changes'}
            </Button>
          </>
        }
      >
        <form id="question-form" className="stack" onSubmit={submit} noValidate>
          {formError && <Alert kind="error">{formError}</Alert>}
          <SelectField id="qf-category" label="Category" value={values.categoryId} onChange={(e) => setValues({ ...values, categoryId: e.target.value })} error={errors.categoryId} data-testid="select-question-category" data-autofocus>
            <option value="">Select a category…</option>
            {(categories.data?.categories ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectField>
          <TextareaField id="qf-text" label="Question" value={values.text} onChange={(e) => setValues({ ...values, text: e.target.value })} error={errors.text} rows={3} placeholder="What does HTTP stand for?" data-testid="input-question-text" required />

          <fieldset className="options-fieldset">
            <legend className="field-label">
              Options <span className="optional">(mark the correct one)</span>
            </legend>
            {errors.options && (
              <div className="field-error" role="alert">
                {errors.options}
              </div>
            )}
            {errors.correctIndex && (
              <div className="field-error" role="alert">
                {errors.correctIndex}
              </div>
            )}
            <div className="stack stack-sm">
              {values.options.map((opt, i) => {
                const err = errors.optionErrors?.[i] ?? null;
                return (
                  <div key={i} className="option-editor">
                    <input type="radio" name="correct" id={`qf-correct-${i}`} className="option-radio" checked={values.correctIndex === i} onChange={() => setValues({ ...values, correctIndex: i })} aria-label={`Option ${i + 1} is the correct answer`} />
                    <div style={{ flex: 1 }}>
                      <label htmlFor={`qf-option-${i}`} className="visually-hidden">
                        Option {i + 1}
                      </label>
                      <input id={`qf-option-${i}`} className="input" value={opt} onChange={(e) => setOption(i, e.target.value)} placeholder={`Option ${i + 1}`} aria-invalid={err ? 'true' : undefined} aria-describedby={err ? `qf-option-${i}-error` : undefined} data-testid={`input-option-${i}`} />
                      {err && (
                        <div id={`qf-option-${i}-error`} className="field-error" role="alert">
                          {err}
                        </div>
                      )}
                    </div>
                    <Button variant="ghost" size="sm" iconOnly onClick={() => removeOption(i)} disabled={values.options.length <= MIN_OPTIONS} aria-label={`Remove option ${i + 1}`}>
                      <Minus size={16} aria-hidden="true" />
                    </Button>
                  </div>
                );
              })}
            </div>
            <Button variant="outline" size="sm" onClick={addOption} disabled={values.options.length >= MAX_OPTIONS} icon={<Plus size={14} aria-hidden="true" />} style={{ alignSelf: 'flex-start', marginTop: 'var(--space-2)' }}>
              Add option
            </Button>
          </fieldset>

          <div className="grid grid-2">
            <SelectField id="qf-difficulty" label="Difficulty" value={values.difficulty} onChange={(e) => setValues({ ...values, difficulty: e.target.value as Difficulty })}>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </SelectField>
            <InputField id="qf-time" label="Time limit (seconds)" type="number" min={5} max={60} step={1} value={Math.round(values.timeLimitMs / 1000)} onChange={(e) => setValues({ ...values, timeLimitMs: Number(e.target.value) * 1000 })} error={errors.timeLimitMs} hint="5–60 seconds." />
          </div>
          <TextareaField id="qf-explanation" label="Explanation" optional hint="Shown to both players after the question closes." value={values.explanation} onChange={(e) => setValues({ ...values, explanation: e.target.value })} rows={2} />
          <label className="checkbox">
            <input type="checkbox" checked={values.isActive} onChange={(e) => setValues({ ...values, isActive: e.target.checked })} />
            Active (eligible for duels)
          </label>
        </form>
      </Dialog>

      {/* Delete dialog ------------------------------------------------ */}
      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this question?"
        description="It disappears from the bank immediately. Matches already in progress keep their copy."
        locked={remove.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)} disabled={remove.isPending}>
              Keep it
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting.id)} data-testid="button-confirm-delete-question">
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm strong">{deleting?.text}</p>
      </Dialog>

      {/* Import dialog ------------------------------------------------ */}
      <Dialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Import questions from JSON"
        description={categoryId ? `Questions without a categoryId are assigned to ${categoryName(categoryId)}.` : 'Each question needs a categoryId, or filter the list by a category first.'}
        size="lg"
        locked={bulk.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setImportOpen(false)} disabled={bulk.isPending}>
              Cancel
            </Button>
            <Button type="submit" form="import-form" variant="primary" loading={bulk.isPending}>
              Import
            </Button>
          </>
        }
      >
        <form id="import-form" className="stack" onSubmit={submitImport}>
          {importError && <Alert kind="error">{importError}</Alert>}
          <TextareaField
            id="import-json"
            label="JSON"
            hint='Array of { "text", "options": [...], "correctIndex", "difficulty"?, "explanation"?, "timeLimitMs"?, "categoryId"? }'
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            rows={10}
            className="mono"
            spellCheck={false}
            data-autofocus
          />
        </form>
      </Dialog>
    </div>
  );
}
