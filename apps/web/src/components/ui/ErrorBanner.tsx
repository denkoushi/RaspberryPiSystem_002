import { getApiErrorMessage } from '../../api/errors';

type ErrorBannerProps =
  | { error: unknown; fallback: string; message?: never }
  | { message: string | null; error?: never; fallback?: never };

export function ErrorBanner(props: ErrorBannerProps) {
  const text = props.message !== undefined ? props.message : props.error ? getApiErrorMessage(props.error, props.fallback) : null;
  if (!text) return null;
  return (
    <p role="alert" className="mb-4 rounded-lg bg-red-600 p-4 text-sm font-semibold text-white">
      {text}
    </p>
  );
}
