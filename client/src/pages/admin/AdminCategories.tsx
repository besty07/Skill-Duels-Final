import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderCog, Pencil, Plus, Trash2 } from 'lucide-react';
import { adminApi, errorMessage, isApiError, qk } from '@/api';
import { useToast } from '@/context/ToastContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { InputField, TextareaField } from '@/components/ui/Field';
import { EmptyState, Skeleton } from '@/components/ui/Primitives';
import { hasErrors, validateCategory, type CategoryFormValues } from '@/lib/validation';
import type { Category } from '@/types';

const blank: CategoryFormValues = { name: '', description: '', icon: '', isActive: true };

export function AdminCategories() {
  useDocumentTitle('Admin · Categories');
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const list = useQuery({ queryKey: qk.adminCategories, queryFn: adminApi.categories.list });

  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const [values, setValues] = useState<CategoryFormValues>(blank);
  const [errors, setErrors] = useState<Partial<Record<keyof CategoryFormValues, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.adminCategories });
    void queryClient.invalidateQueries({ queryKey: qk.categories });
    void queryClient.invalidateQueries({ queryKey: qk.adminStats });
  };

  const save = useMutation({
    mutationFn: async (payload: CategoryFormValues) => {
      const body = { name: payload.name.trim(), description: payload.description.trim(), icon: payload.icon.trim(), isActive: payload.isActive };
      if (editing && editing !== 'new') return adminApi.categories.update(editing.id, body);
      return adminApi.categories.create(body);
    },
    onSuccess: (res) => {
      invalidate();
      notify({ kind: 'success', title: editing === 'new' ? `Category “${res.category.name}” created` : 'Category updated' });
      setEditing(null);
    },
    onError: (err) => {
      if (isApiError(err) && err.details) setErrors(err.details as Partial<Record<keyof CategoryFormValues, string>>);
      setFormError(isApiError(err) && err.status === 409 ? 'A category with that name already exists.' : errorMessage(err));
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => adminApi.categories.remove(id),
    onSuccess: (res, id) => {
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ['admin', 'questions'] });
      const name = list.data?.categories.find((c) => c.id === id)?.name ?? 'Category';
      notify({ kind: 'success', title: `${name} deleted`, description: res.questionsDeleted ? `${res.questionsDeleted} question${res.questionsDeleted === 1 ? '' : 's'} removed with it.` : undefined });
      setDeleting(null);
    },
    onError: (err) => notify({ kind: 'error', title: 'Could not delete category', description: errorMessage(err) }),
  });

  const open = (target: Category | 'new') => {
    setEditing(target);
    setValues(target === 'new' ? blank : { name: target.name, description: target.description ?? '', icon: target.icon ?? '', isActive: target.isActive });
    setErrors({});
    setFormError(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next = validateCategory(values);
    setErrors(next);
    setFormError(null);
    if (hasErrors(next)) return;
    save.mutate(values);
  };

  const categories = list.data?.categories ?? [];

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Categories</h1>
          <p>Hidden categories stay out of matchmaking but keep their questions.</p>
        </div>
        <Button variant="primary" onClick={() => open('new')} icon={<Plus size={16} aria-hidden="true" />} data-testid="button-add-category">
          New category
        </Button>
      </header>

      {list.isError && <Alert kind="error">{errorMessage(list.error)}</Alert>}

      {list.isLoading ? (
        <Skeleton block style={{ height: '16rem' }} />
      ) : categories.length === 0 ? (
        <div className="card">
          <EmptyState icon={<FolderCog size={36} aria-hidden="true" />} title="No categories" description="Create one to start building the question bank." action={<Button variant="primary" onClick={() => open('new')}>Create category</Button>} />
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">All categories, including hidden ones</caption>
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col">Description</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Questions
                </th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id} data-testid={`row-category-${c.id}`}>
                  <td>
                    <span className="row">
                      <span aria-hidden="true" style={{ fontSize: '1.2em' }}>
                        {c.icon}
                      </span>
                      <span>
                        <span className="strong">{c.name}</span>
                        <br />
                        <span className="text-xs muted mono">{c.slug}</span>
                      </span>
                    </span>
                  </td>
                  <td className="muted" style={{ maxWidth: '26rem' }}>
                    {c.description || '—'}
                  </td>
                  <td>
                    <span className={`tag ${c.isActive ? 'tag-success' : ''}`}>{c.isActive ? 'Active' : 'Hidden'}</span>
                  </td>
                  <td className="num mono">
                    <Link to={`/admin/questions?categoryId=${c.id}`} className="btn-link">
                      {c.questionCount}
                    </Link>
                  </td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 'var(--space-1)' }}>
                      <Button variant="ghost" size="sm" iconOnly onClick={() => open(c)} aria-label={`Edit ${c.name}`} data-testid={`button-edit-category-${c.id}`}>
                        <Pencil size={16} aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="sm" iconOnly onClick={() => setDeleting(c)} aria-label={`Delete ${c.name}`} data-testid={`button-delete-category-${c.id}`}>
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

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'New category' : `Edit ${editing?.name ?? 'category'}`}
        locked={save.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" form="category-form" variant="primary" loading={save.isPending} data-testid="button-save-category">
              {editing === 'new' ? 'Create category' : 'Save changes'}
            </Button>
          </>
        }
      >
        <form id="category-form" className="stack" onSubmit={submit} noValidate>
          {formError && <Alert kind="error">{formError}</Alert>}
          <InputField id="cat-name" label="Name" value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} error={errors.name} placeholder="Logical Reasoning" data-testid="input-category-name" required data-autofocus />
          <TextareaField id="cat-desc" label="Description" optional value={values.description} onChange={(e) => setValues({ ...values, description: e.target.value })} error={errors.description} placeholder="Patterns, sequences and deduction." rows={3} />
          <InputField id="cat-icon" label="Icon" optional hint="A single emoji or short symbol shown on the category card." value={values.icon} onChange={(e) => setValues({ ...values, icon: e.target.value })} placeholder="🧠" maxLength={4} style={{ maxWidth: '8rem' }} />
          <label className="checkbox">
            <input type="checkbox" checked={values.isActive} onChange={(e) => setValues({ ...values, isActive: e.target.checked })} />
            Visible to players (active)
          </label>
        </form>
      </Dialog>

      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'category'}?`}
        description="This permanently removes the category and every question in it. Finished matches keep their snapshots."
        locked={remove.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)} disabled={remove.isPending}>
              Keep it
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting.id)} data-testid="button-confirm-delete-category">
              Delete category
            </Button>
          </>
        }
      >
        <p className="text-sm">
          {deleting?.questionCount ?? 0} active question{deleting?.questionCount === 1 ? '' : 's'} will be deleted. Consider hiding the category instead if you may need them later.
        </p>
      </Dialog>
    </div>
  );
}
