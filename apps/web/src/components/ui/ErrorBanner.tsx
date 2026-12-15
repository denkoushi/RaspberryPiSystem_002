import { getApiErrorMessage } from '../../api/errors';

type ErrorBannerProps = {
  error: unknown;
  fallback: string;
};

export function ErrorBanner({ error, fallback }: ErrorBannerProps) {
  if (!error) return null;
  return (
    <p role="alert" className="mb-4 rounded-lg bg-red-600 p-4 text-sm font-semibold text-white">
      {getApiErrorMessage(error, fallback)}
    </p>
  );
}
