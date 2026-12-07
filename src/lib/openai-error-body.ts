/**
 * Some OpenAI-compatible providers — notably Gemini's `/v1beta/openai/...`
 * endpoints — wrap error bodies in a JSON array (`[{ "error": {...} }]`) instead
 * of the `{ "error": {...} }` object the `openai` SDK expects. `APIError.generate`
 * reads `errorResponse['error']`, which is `undefined` on an array, so the SDK
 * falls back to "<status> status code (no body)" and the provider's reason is
 * lost. This wrapper rewrites only non-2xx responses whose body parses as a
 * JSON array whose first element carries an `error` object, returning an
 * equivalent response with body `{ "error": <first.error> }` and the same status
 * and headers. Every other response — 2xx and SSE streams above all — passes
 * through untouched with its body unread.
 *
 * The returned function matches the `fetch` option of the `openai` SDK
 * (`Core.Fetch`); its parameters are `any` because the SDK's shimmed
 * `RequestInfo`/`RequestInit` differ from the runtime `fetch` types.
 */
export function openAiErrorBodyFetch(
  baseFetch?: typeof fetch,
): (input: any, init?: any) => Promise<any> {
  return async (input, init) => {
    const response = await (baseFetch ?? globalThis.fetch)(input, init);
    if (response.ok) return response;
    try {
      const body: unknown = await response.clone().json();
      const first = Array.isArray(body) ? body[0] : undefined;
      const error =
        first !== null && typeof first === 'object'
          ? (first as { error?: unknown }).error
          : undefined;
      if (error === null || typeof error !== 'object') return response;
      return new Response(JSON.stringify({ error }), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch {
      // Unparseable or non-rewritable body: hand back the original response,
      // whose body was never read (only the clone was).
      return response;
    }
  };
}
