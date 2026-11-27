import { useState, type FormEvent } from 'react';
import { focusFirstInvalid } from '@/lib/validation';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { errorMessage, isApiError } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { InputField } from '@/components/ui/Field';
import { validateIdentifier, validatePassword } from '@/lib/validation';
import { AuthLayout } from './AuthLayout';

export function Login() {
  useDocumentTitle('Sign in');
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  const registered = (location.state as { registered?: boolean } | null)?.registered;
  const reason = (location.state as { reason?: 'auth' | 'admin' | 'expired' } | null)?.reason;

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<{ identifier?: string | null; password?: string | null }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const next = { identifier: validateIdentifier(identifier), password: validatePassword(password) };
    setErrors(next);
    setFormError(null);
    if (next.identifier || next.password) {
      focusFirstInvalid(e.currentTarget as HTMLElement);
      return;
    }
    setPending(true);
    try {
      await login(identifier, password);
      navigate(from && from.startsWith('/') ? from : '/dashboard', { replace: true });
    } catch (err) {
      if (isApiError(err) && err.status === 401) setFormError('Email/username or password is incorrect.');
      else if (isApiError(err) && err.status === 429) setFormError('Too many attempts. Wait a minute and try again.');
      else setFormError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Sign in to pick up your streak."
      footer={
        <>
          New here?{' '}
          <Link to="/register" className="btn-link" data-testid="link-register">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate aria-describedby={formError ? 'login-error' : undefined}>
        {registered && !formError && <Alert kind="success">Account created. Sign in to start duelling.</Alert>}
        {reason && !formError && !registered && (
          <Alert kind="info" role="status">
            {reason === 'expired' ? 'Your session expired. Sign in again to continue.' : 'Sign in to continue to that page.'}
          </Alert>
        )}
        {formError && (
          <div id="login-error">
            <Alert kind="error">{formError}</Alert>
          </div>
        )}
        <InputField
          id="login-identifier"
          label="Email or username"
          type="text"
          autoComplete="username"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          error={errors.identifier}
          placeholder="ada@example.com"
          data-testid="input-email"
          required
        />
        <InputField
          id="login-password"
          label="Password"
          type={showPassword ? 'text' : 'password'}
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
          data-testid="input-password"
          required
          trailing={
            <button type="button" className="btn btn-ghost btn-icon" onClick={() => setShowPassword((s) => !s)} aria-label="Show password" aria-pressed={showPassword}>
              {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            </button>
          }
        />
        <Button type="submit" variant="primary" size="lg" block loading={pending} data-testid="button-submit">
          {pending ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </AuthLayout>
  );
}
