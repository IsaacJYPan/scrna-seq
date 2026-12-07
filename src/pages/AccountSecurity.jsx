import React, { useEffect, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import passwordPolicy from '../../shared/passwordPolicyContract.json';

function PasswordField({ id, label, value, onChange, autoComplete }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-text">{label}</label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={autoComplete}
          maxLength={passwordPolicy.maxLength}
          className="w-full rounded-lg border border-border bg-background px-3 py-2.5 pr-11 text-sm text-text outline-none transition-colors focus:border-primary"
        />
        <button
          type="button"
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-textMuted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
        >
          {visible ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </div>
    </div>
  );
}

export default function AccountSecurity({ user, isActive = true, onPasswordChanged, onSessionInvalid }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [status, setStatus] = useState({ phase: 'idle', message: '' });
  // Passwords are not kept once someone leaves this page (shared lab computers).
  useEffect(() => {
    if (isActive) return;
    setCurrentPassword(''); setNewPassword(''); setConfirmation('');
    setStatus(previous => previous.phase === 'saving' ? previous : { phase: 'idle', message: '' });
  }, [isActive]);

  const newPasswordLength = Array.from(newPassword).length;
  const meetsLength = newPasswordLength >= passwordPolicy.minLength;
  const confirmationMatches = confirmation.length > 0 && confirmation === newPassword;
  const canSubmit = currentPassword.length > 0
    && meetsLength
    && confirmationMatches
    && currentPassword !== newPassword
    && status.phase !== 'saving';

  const submit = async (event) => {
    event.preventDefault();
    if (!canSubmit) return;
    setStatus({ phase: 'saving', message: 'Updating password…' });
    const result = await window.electronAPI.changePassword(currentPassword, newPassword);
    if (result?.status === 401) {
      onSessionInvalid?.(result.error);
      return;
    }
    if (result?.error) {
      setStatus({ phase: 'error', message: result.error });
      return;
    }
    setCurrentPassword('');
    setNewPassword('');
    setConfirmation('');
    setStatus({ phase: 'success', message: 'Password updated. Other signed-in sessions were revoked.' });
    onPasswordChanged?.(result);
  };

  return (
    <div className="page-scroll custom-scrollbar">
      <div className="page-column space-y-6">
        <header>
          <h2 className="page-title">Account security</h2>
          <p className="mt-2 text-sm leading-6 text-textMuted">
            Change the password for <span className="font-medium text-text">{user?.email}</span>.
          </p>
        </header>

        <section className="rounded-xl border border-border bg-surface p-5 shadow-sm lg:p-6">
          <div className="mb-5 flex items-start gap-3">
            <div className="rounded-lg bg-primary/10 p-2 text-primary"><KeyRound size={20} /></div>
            <div>
              <h3 className="font-semibold text-text">Change password</h3>
              <p className="mt-1 text-sm leading-5 text-textMuted">
                Use at least {passwordPolicy.minLength} characters, without your name or email username. A long, unique passphrase works well.
              </p>
            </div>
          </div>

          <form className="max-w-xl space-y-4" onSubmit={submit}>
            <PasswordField
              id="current-password"
              label="Current password"
              value={currentPassword}
              onChange={setCurrentPassword}
              autoComplete="current-password"
            />
            <PasswordField
              id="new-password"
              label="New password"
              value={newPassword}
              onChange={setNewPassword}
              autoComplete="new-password"
            />
            <p className="-mt-2 min-h-5 text-sm text-textMuted" aria-live="polite">{newPassword && !meetsLength ? `${passwordPolicy.minLength - newPasswordLength} more characters to go.` : ''}</p>
            <PasswordField
              id="confirm-password"
              label="Confirm new password"
              value={confirmation}
              onChange={setConfirmation}
              autoComplete="new-password"
            />

            {/* Only flag a mismatch once the confirmation has diverged or is complete. */}
            {confirmation && !confirmationMatches && (confirmation.length >= newPassword.length || !newPassword.startsWith(confirmation)) && (
              <p className="text-sm text-danger">The new passwords do not match.</p>
            )}
            {status.message && (
              <div
                role="status"
                className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm ${status.phase === 'success' ? 'border-success/30 bg-success/10 text-success' : status.phase === 'error' ? 'border-danger/30 bg-danger/10 text-danger' : 'border-border bg-background text-textMuted'}`}
              >
                {status.phase === 'success' ? <CheckCircle2 size={17} /> : <ShieldCheck size={17} />}
                {status.message}
              </div>
            )}

            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {status.phase === 'saving' ? 'Updating…' : 'Update password'}
            </button>
            {!canSubmit && status.phase !== 'saving' && !(currentPassword && newPassword && confirmation) && (
              <p className="text-xs text-textMuted">Fill in all three fields to update your password.</p>
            )}
          </form>
        </section>
      </div>
    </div>
  );
}
