'use client';

import React, { useEffect, useRef, useState } from 'react';
import { X, Landmark } from 'lucide-react';
import { Modal } from '@/components/Modal';
import { Spinner } from '@/components/lending/ui';
import { DEFAULT_RULES, czPlural, daysWord, formatFee, needsApproval, type LibraryInput } from '@/lib/lending';

interface LibraryFormModalProps {
  open: boolean;
  onClose: () => void;
  // Resolves when saved; a rejection keeps the form open (the caller toasts).
  onSave: (input: LibraryInput) => Promise<boolean>;
  initial?: LibraryInput | null;
}

const EMPTY: LibraryInput = { name: '', city: null, address: null, description: null, ...DEFAULT_RULES };

const inputClass =
  'w-full bg-slate-950/70 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500/80 focus:ring-4 focus:ring-indigo-500/10 transition-all';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 min-w-0">
      <span className="text-xs font-medium text-slate-300">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-slate-500 leading-snug">{hint}</span>}
    </label>
  );
}

function NumberField({
  label,
  hint,
  value,
  min,
  max,
  suffix,
  presets,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  presets?: { value: number; label: string }[];
  onChange: (value: number) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <input
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            value={Number.isFinite(value) ? value : ''}
            onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
            onBlur={() => onChange(Math.min(max, Math.max(min, Number.isFinite(value) ? Math.round(value) : min)))}
            className={`${inputClass} pr-14 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`}
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-500">{suffix}</span>
        </div>
      </div>
      {presets && (
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p.value}
              type="button"
              onClick={() => onChange(p.value)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                value === p.value
                  ? 'bg-indigo-600 border-indigo-500 text-white'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
    </Field>
  );
}

// Found a library or change its rules. The rules are what readers see: loan
// period, renewals, books at once, and the membership fee and its length.
export function LibraryFormModal({ open, onClose, onSave, initial }: LibraryFormModalProps) {
  const [form, setForm] = useState<LibraryInput>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Fill the form when it opens — not on every re-render of the page behind
  // it, which would wipe what is being typed.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setForm(initial ?? EMPTY);
      setError('');
    }
    wasOpen.current = open;
  }, [open, initial]);

  const set = <K extends keyof LibraryInput>(key: K, value: LibraryInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  const paid = form.membershipFee > 0;
  const approval = needsApproval(form);
  const valid = (n: number) => (Number.isFinite(n) ? n : 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setError('Vyplň název knihovny.');
      return;
    }
    setSaving(true);
    const ok = await onSave({ ...form, requiresApproval: approval });
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <Modal open={open} onClose={onClose} label={initial ? 'Pravidla knihovny' : 'Založit knihovnu'} dismissOnBackdrop={false}>
      <form onSubmit={submit} className="flex flex-col gap-5 p-5 pt-2 sm:pt-5">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-indigo-600/15 border border-indigo-500/25 rounded-xl text-indigo-300">
            <Landmark size={20} />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-bold text-slate-50 leading-tight">{initial ? 'Knihovna a pravidla' : 'Založit knihovnu'}</h2>
            <p className="text-xs text-slate-400">
              {initial ? 'Změny platí pro nové výpůjčky.' : 'Budeš její knihovník: spravuješ knihy, členy a lhůty.'}
            </p>
          </div>
          <button type="button" aria-label="Zavřít" onClick={onClose} className="p-2 text-slate-400 hover:text-slate-50 rounded-full hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>

        <div className="flex flex-col gap-3">
          <Field label="Název *">
            <input
              autoFocus={!initial}
              value={form.name}
              onChange={(e) => {
                set('name', e.target.value);
                setError('');
              }}
              placeholder="např. Školní knihovna ZŠ Komenského"
              maxLength={80}
              className={inputClass}
            />
          </Field>
          {error && <p className="-mt-1 text-xs text-red-400">{error}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Město nebo škola">
              <input value={form.city ?? ''} onChange={(e) => set('city', e.target.value)} placeholder="např. Brno" maxLength={80} className={inputClass} />
            </Field>
            <Field label="Kde nás najdeš">
              <input
                value={form.address ?? ''}
                onChange={(e) => set('address', e.target.value)}
                placeholder="např. 2. patro, učebna 204"
                maxLength={160}
                className={inputClass}
              />
            </Field>
          </div>
          <Field label="Pro čtenáře" hint="Otevírací doba, kde vracet knihy, cokoli dalšího.">
            <textarea
              value={form.description ?? ''}
              onChange={(e) => set('description', e.target.value)}
              placeholder="např. Půjčujeme v úterý a ve čtvrtek o velké přestávce."
              rows={2}
              maxLength={600}
              className={`${inputClass} resize-none`}
            />
          </Field>
        </div>

        <fieldset className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-950/40 p-4">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-slate-400">Půjčování</legend>
          <NumberField
            label="Na jak dlouho se půjčuje"
            value={form.loanDays}
            min={1}
            max={365}
            suffix="dní"
            presets={[
              { value: 14, label: '14 dní' },
              { value: 21, label: '3 týdny' },
              { value: 30, label: 'měsíc' },
            ]}
            onChange={(v) => set('loanDays', v)}
          />
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              label="Prodloužení"
              hint="Kolikrát, vždy o celou dobu."
              value={form.maxRenewals}
              min={0}
              max={10}
              suffix="×"
              onChange={(v) => set('maxRenewals', v)}
            />
            <NumberField
              label="Knih najednou"
              hint="Max u jednoho čtenáře."
              value={form.maxLoans}
              min={1}
              max={50}
              suffix="ks"
              onChange={(v) => set('maxLoans', v)}
            />
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-950/40 p-4">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-slate-400">Členství</legend>
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              label="Poplatek"
              hint="0 = zdarma."
              value={form.membershipFee}
              min={0}
              max={100000}
              suffix="Kč"
              onChange={(v) => set('membershipFee', v)}
            />
            <NumberField
              label="Platí"
              hint="0 = bez omezení."
              value={form.membershipMonths}
              min={0}
              max={60}
              suffix="měs."
              presets={[
                { value: 10, label: 'školní rok' },
                { value: 12, label: 'rok' },
              ]}
              onChange={(v) => set('membershipMonths', v)}
            />
          </div>
          <label className={`flex items-start gap-3 rounded-xl p-3 border ${paid ? 'border-slate-800 opacity-80' : 'border-slate-800 hover:border-slate-700 cursor-pointer'}`}>
            <input
              type="checkbox"
              checked={approval}
              disabled={paid}
              onChange={(e) => set('requiresApproval', e.target.checked)}
              className="mt-0.5 size-4 accent-indigo-500"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm text-slate-200">Nové členy potvrzuji já</span>
              <span className="text-[11px] text-slate-500 leading-snug">
                {paid
                  ? 'Placené členství potvrdíš vždy, až ti čtenář zaplatí. V aplikaci se nic neplatí.'
                  : 'Třeba aby se přidali jen žáci tvé školy. Bez potvrzení je člen hned.'}
              </span>
            </span>
          </label>
        </fieldset>

        <fieldset className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-950/40 p-4">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-slate-400">Pokuty za pozdní vrácení</legend>
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              label="Za každý den"
              hint="0 = bez pokut."
              value={form.lateFeePerDay}
              min={0}
              max={100}
              suffix="Kč"
              onChange={(v) => set('lateFeePerDay', v)}
            />
            <NumberField
              label="Nejvýš za knihu"
              hint="0 = bez stropu."
              value={form.lateFeeCap}
              min={0}
              max={5000}
              suffix="Kč"
              onChange={(v) => set('lateFeeCap', v)}
            />
          </div>
          <p className="text-[11px] text-slate-500 leading-snug">
            Čtenář vidí, kolik pokuta dělá, a dokud ji nezaplatí, další knihu si nepůjčí. Zaplacení potvrdíš u člena.
          </p>
        </fieldset>

        <p className="text-xs text-slate-400 leading-relaxed rounded-xl bg-indigo-500/5 border border-indigo-500/15 px-3 py-2.5">
          Čtenář si knihu půjčí na <strong className="text-slate-200">{valid(form.loanDays)} {daysWord(valid(form.loanDays))}</strong>
          {valid(form.maxRenewals) > 0 ? `, může ji ${valid(form.maxRenewals)}× prodloužit` : ', bez prodloužení'} a najednou
          má nejvýš {valid(form.maxLoans)} {czPlural(valid(form.maxLoans), 'knihu', 'knihy', 'knih')}. Členství:{' '}
          {valid(form.membershipFee) > 0
            ? formatFee({ membershipFee: valid(form.membershipFee), membershipMonths: valid(form.membershipMonths) })
            : 'zdarma'}
          {approval ? ', potvrzuješ ho ty.' : ', platí hned.'}
          {valid(form.lateFeePerDay) > 0
            ? ` Za každý den po lhůtě ${valid(form.lateFeePerDay)} Kč${valid(form.lateFeeCap) > 0 ? `, nejvýš ${valid(form.lateFeeCap)} Kč za knihu` : ''}.`
            : ' Pokuty se neplatí.'}
        </p>

        <button
          type="submit"
          disabled={saving}
          className="py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold shadow-lg shadow-indigo-500/20 inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
        >
          {saving && <Spinner />} {initial ? 'Uložit pravidla' : 'Založit knihovnu'}
        </button>
      </form>
    </Modal>
  );
}
