import { cn } from './cn';

export type BankBrand = 'nubank' | 'inter' | 'caju';

const normalize = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Detects the supported bank brands from an account/card name. */
export const bankBrandFor = (accountName?: string | null): BankBrand | null => {
  if (!accountName) return null;
  const name = normalize(accountName);
  if (/\bnubank\b|\bnu\b/.test(name)) return 'nubank';
  if (/\binter\b/.test(name)) return 'inter';
  if (/\bcaju\b/.test(name)) return 'caju';
  return null;
};

const BRANDS: Record<BankBrand, { label: string; mark: string; className: string }> = {
  nubank: { label: 'Nubank', mark: 'nu', className: 'bg-white text-[#820AD1]' },
  inter: { label: 'Inter', mark: 'inter', className: 'bg-white text-[#FF7A00]' },
  caju: { label: 'Caju', mark: 'caju', className: 'bg-white text-[#0B6B3A]' },
};

interface BankLogoProps {
  accountName?: string | null;
  compact?: boolean;
  className?: string;
}

/**
 * Local wordmark badge for known banks. Unknown accounts render nothing here,
 * so callers can keep their generic icon/initial fallback.
 */
export const BankLogo = ({ accountName, compact, className }: BankLogoProps) => {
  const brand = bankBrandFor(accountName);
  if (!brand) return null;
  const { label, mark, className: brandClassName } = BRANDS[brand];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-rounded font-extrabold lowercase leading-none shadow-sm ring-1 ring-black/5',
        compact ? 'h-5 min-w-5 px-1.5 text-[10px]' : 'h-7 min-w-7 px-2 text-xs',
        brandClassName,
        className,
      )}
    >
      {mark}
    </span>
  );
};
