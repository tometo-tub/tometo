// node garden-host-ask.ts <url>: GET a URL that garden-host.ts built with no token and print its body; exit 1 unless it
// answers 200. Run as a child of garden-host.ts, whose callers are synchronous.
const [url] = process.argv.slice(2);

if (url === undefined) {
  process.exitCode = 1;
} else {
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(15_000),
    });

    if (response.ok) {
      process.stdout.write(await response.text());
    } else {
      process.exitCode = 1;
    }
  } catch {
    process.exitCode = 1;
  }
}
