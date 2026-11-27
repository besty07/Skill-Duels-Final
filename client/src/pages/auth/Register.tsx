import { useState, type FormEvent } from 'react';
import { focusFirstInvalid } from '@/lib/validation';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { errorMessage, isApiError } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { InputField } from '@/components/ui/Field';
import { validateConfirmPassword, validateEmail, validatePassword, validateUsername } from '@/lib/validation';
import { AuthLayout } from './AuthLayout';

type Errors = Partial<Record<'username' | 'email' | 'password' | 'confirm', string | null>>;

export function Register() {
  useDocumentTitle('Create account');
  const { register } = useAuth();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const next: Errors = {
      username: validateUsername(username),
      email: validateEmail(email),
      password: validatePassword(password),
      confirm: validateConfirmPassword(password, confirm),
    };
    setErrors(next);
    setFormError(null);
    if (Object.values(next).some(Boolean)) {
      focusFirstInvalid(e.currentTarget as HTMLElement);
      return;
    }
    setPending(true);
    try {
      await register(username, email, password);
      navigate('/dashboard', { replace: true, state: { welcome: true } });
    } catch (err) {
      if (isApiError(err) && (err.status === 409 || err.status === 400) && err.details) {
        setErrors((prev) => ({ ...prev, username: err.details?.username ?? prev.username, email: err.details?.email ?? prev.email, password: err.details?.password ?? prev.password }));
        if (!err.details.username && !err.details.email && !err.details.password) setFormError(err.message);
      } else if (isApiError(err) && err.status === 409) {
        setFormError('That username or email is already taken.');
      } else {
        setFormError(errorMessage(err));
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Pick a name your rivals will remember."
      footer={
        <>
          Already duelling?{' '}
          <Link to="/login" className="btn-link" data-testid="link-login">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate>
        {formError && <Alert kind="error">{formError}</Alert>}
        <InputField
          id="register-username"
          label="Username"
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          error={errors.username}
          hint="3–20 characters. Letters, numbers, underscores."
          placeholder="ada_lovelace"
          data-testid="input-username"
          required
        />
        <InputField id="register-email" label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.email} placeholder="ada@example.com" data-testid="input-email" required />
        <InputField
          id="register-password"
          label="Password"
          type={showPassword ? 'text' : 'password'}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
          hint="At least 8 characters."
          data-testid="input-password"
          required
          trailing={
            <button type="button" className="btn btn-ghost btn-icon" onClick={() => setShowPassword((s) => !s)} aria-label="Show password" aria-pressed={showPassword}>
              {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            </button>
          }
        />
        <InputField id="register-confirm" label="Confirm password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={errors.confirm} data-testid="input-confirm-password" required />
        <Button type="submit" variant="primary" size="lg" block loading={pending} data-testid="button-submit">
          {pending ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
    </AuthLayout>
  );
}
