// node garden-host-ask.ts <url>: GET a URL that garden-host.ts built with no token and print its body if it answers
// 200; print nothing otherwise. Run as a child of garden-host.ts, whose callers are synchronous.
const [url] = process.argv.slice(2);
// Stryker disable next-line MuirProteusJsNumericLiteral: a millisecond either way changes nothing a test can see
const timeoutMs = 15_000;

try {
  // garden-host.ts always passes the URL; with none, fetch throws on the URL "undefined".
  const response = await fetch(String(url), {
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (response.ok) {
    process.stdout.write(await response.text());
  }
} catch {
  // An unreachable or silent host prints nothing, which garden-host.ts reads as no answer.
}
