import { buildInferenceRuntime } from '../inference/inference-runtime.js';

export function createFeedbackTextCompletionPort() {
  return buildInferenceRuntime(async (input, init) => {
    const response = await fetch(input, { ...init, redirect: 'error' });
    const json = response.json.bind(response);
    // A JSON syntax error can quote the response body in the inference log.
    response.json = () => json().catch((error: unknown) => {
      if (error instanceof SyntaxError) throw new Error('Malformed feedback inference response envelope');
      throw error;
    });
    return response;
  }).createTextCompletionPort();
}
