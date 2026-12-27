<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/config.php';
require_once dirname(__DIR__) . '/src/EdgeCache.php';

/**
 * AI Placement Mentor — Campus PHP 8 Edge Portal & Evidence Verifier.
 * Runs completely standalone on shared Apache/cPanel/LAMP hosting without
 * touching the primary Render Python 3.11.9 deployment.
 */

$config = new PortalConfig();
$cache = new EdgeCache($config);

header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'self'");

$method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
$rawPath = parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
$path = is_string($rawPath) ? ('/' . trim($rawPath, '/')) : '/';
if ($path === '/') {
    $path = '/';
}

function esc(mixed $value): string
{
    return htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function renderLayout(string $title, string $contentHtml, string $cacheState, int $ageSeconds, string $originUrl): void
{
    header('Content-Type: text/html; charset=utf-8');
    header('X-APM-Cache: ' . $cacheState);
    header('Cache-Control: public, max-age=60, stale-while-revalidate=300');
    $safeTitle = esc($title);
    $safeOrigin = esc($originUrl);
    $safeBadge = esc($cacheState . ($ageSeconds > 0 ? " · {$ageSeconds}s old" : ' · fresh'));
    echo <<<HTML
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{$safeTitle} | AI Placement Mentor Edge Portal</title>
<style>
  :root { --bg:#111c26; --panel:#182630; --panel-2:#1f303c; --border:#344650; --text:#f0f2ef; --muted:#b6c2c9; --accent:#e6a47d; --teal:#b9d7d7; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:var(--bg); color:var(--text); line-height:1.6; }
  header { border-bottom:1px solid var(--border); padding:16px 24px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; background:var(--panel); }
  header a { color:var(--text); text-decoration:none; font-weight:600; }
  nav { display:flex; gap:16px; align-items:center; flex-wrap:wrap; font-size:14px; }
  nav a { color:var(--muted); font-weight:500; }
  nav a:hover { color:var(--accent); }
  .pill { font-family:ui-monospace,monospace; font-size:11px; padding:4px 10px; border:1px solid var(--border); border-radius:999px; color:var(--teal); background:var(--bg); }
  main { max-width:1120px; margin:0 auto; padding:32px 24px 64px; }
  h1 { font-size:clamp(26px, 3vw, 38px); letter-spacing:-.03em; margin:0 0 10px; }
  h1 span { color:var(--accent); }
  .lead { color:var(--muted); max-width:65ch; margin:0 0 24px; }
  .stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:14px; margin:24px 0 32px; }
  .card { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:18px; }
  .stat-val { font-size:28px; font-weight:600; display:block; color:var(--text); }
  .stat-lbl { font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.08em; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:14px; }
  .filters { display:flex; flex-wrap:wrap; gap:10px; margin-bottom:20px; }
  input, select, button { height:40px; border-radius:6px; border:1px solid var(--border); background:var(--panel); color:var(--text); padding:0 12px; font-size:13px; }
  button { background:var(--accent); color:#152e36; border-color:var(--accent); font-weight:600; cursor:pointer; }
  table { width:100%; border-collapse:collapse; background:var(--panel); border:1px solid var(--border); border-radius:10px; overflow:hidden; }
  th, td { text-align:left; padding:12px 14px; border-bottom:1px solid var(--border); font-size:13px; vertical-align:top; }
  th { font-size:11px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); background:var(--panel-2); }
  .tag { display:inline-block; padding:2px 8px; border-radius:4px; border:1px solid var(--border); font-size:11px; margin:2px 4px 2px 0; color:var(--teal); }
  .tag.easy { color:#80d5b0; } .tag.medium { color:#e6a47d; } .tag.hard { color:#f87171; }
  .cta { display:inline-block; margin-top:10px; color:var(--accent); text-decoration:none; font-weight:600; font-size:13px; }
  footer { border-top:1px solid var(--border); padding:20px 24px; color:var(--muted); font-size:12px; text-align:center; }
</style>
</head>
<body>
<header>
  <a href="/">AM · Placement Mentor Edge</a>
  <nav>
    <a href="/">Curriculum</a>
    <a href="/dsa">DSA Explorer</a>
    <a href="/health">Edge Health</a>
    <a href="{$safeOrigin}/login">Open Full App &rarr;</a>
    <span class="pill">CACHE: {$safeBadge}</span>
  </nav>
</header>
<main>{$contentHtml}</main>
<footer>Zero-dependency PHP 8 SWR Edge Portal · Shields the Python/Render origin from cold-start traffic spikes.</footer>
</body>
</html>
HTML;
}

if ($path === '/health') {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    $stats = $cache->stats();
    echo json_encode([
        'status' => 'ok',
        'component' => 'php-edge-portal',
        'php_version' => PHP_VERSION,
        'cache_entries' => $stats['entries'],
        'cache_bytes' => $stats['total_bytes'],
        'fresh_ttl_seconds' => $config->freshTtlSeconds,
        'stale_ttl_seconds' => $config->staleTtlSeconds,
    ], JSON_UNESCAPED_SLASHES);
    exit;
}

if ($path === '/api/warm') {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    if ($method !== 'POST') {
        http_response_code(405);
        echo json_encode(['error' => 'Method not allowed. Use POST.']);
        exit;
    }
    if ($config->warmSecret === '') {
        http_response_code(503);
        echo json_encode(['error' => 'APM_WARM_HMAC_SECRET is not configured.']);
        exit;
    }
    $sig = (string) ($_SERVER['HTTP_X_APM_SIGNATURE'] ?? '');
    $body = (string) file_get_contents('php://input');
    $expected = 'sha256=' . hash_hmac('sha256', $body, $config->warmSecret);
    if (!hash_equals($expected, $sig)) {
        http_response_code(403);
        echo json_encode(['error' => 'Invalid HMAC signature.']);
        exit;
    }
    $warmed = $cache->warm(['/curriculum', '/dsa/problems', '/health/live']);
    echo json_encode(['warmed' => $warmed], JSON_UNESCAPED_SLASHES);
    exit;
}

if (preg_match('#^/verify/([a-zA-Z0-9-]{8,64})$#', $path, $matches) === 1) {
    $res = $cache->get('/verify/' . $matches[1]);
    header('X-APM-Cache: ' . $res['cache_state']);
    header('Cache-Control: public, max-age=120, stale-while-revalidate=3600');
    if ($res['status'] >= 200 && $res['status'] < 300 && str_contains($res['content_type'], 'text/html')) {
        header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline' " . $config->originUrl . "; img-src 'self' data:; base-uri 'none'; form-action 'none'");
        header('Content-Type: text/html; charset=utf-8');
        $safeBody = str_replace(
            'href="/static/css/',
            'href="' . esc($config->originUrl) . '/static/css/',
            $res['body']
        );
        echo $safeBody;
        exit;
    }
    http_response_code(503);
    renderLayout(
        'Verification Unavailable',
        '<h1>Snapshot <span>temporarily unavailable.</span></h1><p class="lead">The primary evidence verifier could not be reached and no cached copy exists yet. Please retry in a few seconds.</p>',
        $res['cache_state'],
        $res['age_seconds'],
        $config->originUrl
    );
    exit;
}

if ($path === '/dsa') {
    $res = $cache->get('/dsa/problems');
    $data = json_decode($res['body'], true);
    if (!is_array($data)) {
        http_response_code(503);
        renderLayout(
            'DSA Explorer',
            '<h1>DSA catalog <span>warming up.</span></h1><p class="lead">No cached DSA snapshot is ready yet. Retry shortly once the Render origin responds.</p>',
            $res['cache_state'],
            $res['age_seconds'],
            $config->originUrl
        );
        exit;
    }

    $q = trim((string) ($_GET['q'] ?? ''));
    $pattern = trim((string) ($_GET['pattern'] ?? ''));
    $difficulty = strtolower(trim((string) ($_GET['difficulty'] ?? '')));
    $company = trim((string) ($_GET['company'] ?? ''));

    $problems = array_values(array_filter($data['problems'] ?? [], static function (array $p) use ($q, $pattern, $difficulty, $company): bool {
        if ($pattern !== '' && ($p['pattern'] ?? '') !== $pattern) {
            return false;
        }
        if ($difficulty !== '' && strtolower((string) ($p['difficulty'] ?? '')) !== $difficulty) {
            return false;
        }
        if ($company !== '') {
            $companies = array_map('strtolower', (array) ($p['companies'] ?? []));
            if (!in_array(strtolower($company), $companies, true)) {
                return false;
            }
        }
        if ($q !== '') {
            $hay = strtolower(($p['title'] ?? '') . ' ' . ($p['pattern'] ?? '') . ' ' . implode(' ', (array) ($p['companies'] ?? [])));
            if (!str_contains($hay, strtolower($q))) {
                return false;
            }
        }
        return true;
    }));

    $patternOpts = '<option value="">All patterns</option>';
    foreach ((array) ($data['patterns'] ?? []) as $pat) {
        $sel = $pat === $pattern ? ' selected' : '';
        $patternOpts .= '<option value="' . esc($pat) . '"' . $sel . '>' . esc($pat) . '</option>';
    }
    $companyOpts = '<option value="">All companies</option>';
    foreach ((array) ($data['companies'] ?? []) as $comp) {
        $sel = strcasecmp((string) $comp, $company) === 0 ? ' selected' : '';
        $companyOpts .= '<option value="' . esc($comp) . '"' . $sel . '>' . esc($comp) . '</option>';
    }

    $rows = '';
    foreach ($problems as $prob) {
        $diff = strtolower((string) ($prob['difficulty'] ?? 'medium'));
        $compHtml = '';
        foreach ((array) ($prob['companies'] ?? []) as $c) {
            $compHtml .= '<span class="tag">' . esc($c) . '</span>';
        }
        $rows .= '<tr>'
            . '<td><strong>' . esc($prob['title'] ?? '') . '</strong></td>'
            . '<td>' . esc($prob['pattern'] ?? '') . '</td>'
            . '<td><span class="tag ' . esc($diff) . '">' . esc(ucfirst($diff)) . '</span></td>'
            . '<td>' . $compHtml . '</td>'
            . '<td><a class="cta" style="margin:0" href="' . esc($config->originUrl . '/dsa') . '">Solve &rarr;</a></td>'
            . '</tr>';
    }
    if ($rows === '') {
        $rows = '<tr><td colspan="5">No DSA problems match your filters.</td></tr>';
    }

    $safeQ = esc($q);
    $diffOpts = '';
    foreach (['' => 'All difficulties', 'easy' => 'Easy', 'medium' => 'Medium', 'hard' => 'Hard'] as $val => $lbl) {
        $sel = $val === $difficulty ? ' selected' : '';
        $diffOpts .= '<option value="' . esc($val) . '"' . $sel . '>' . esc($lbl) . '</option>';
    }
    $html = '<h1>DSA track <span>explorer.</span></h1>'
        . '<p class="lead">Filtered directly in PHP from the cached placement problem snapshot (' . count($problems) . ' of ' . count((array) ($data['problems'] ?? [])) . ' shown). Zero database queries per filter click.</p>'
        . '<form class="filters" method="get" action="/dsa">'
        . '<input type="search" name="q" value="' . $safeQ . '" placeholder="Search title, pattern, company...">'
        . '<select name="pattern">' . $patternOpts . '</select>'
        . '<select name="difficulty">' . $diffOpts . '</select>'
        . '<select name="company">' . $companyOpts . '</select>'
        . '<button type="submit">Filter</button>'
        . '</form>'
        . '<table><thead><tr><th>Problem</th><th>Pattern</th><th>Difficulty</th><th>Commonly tested at</th><th>Workspace</th></tr></thead><tbody>'
        . $rows
        . '</tbody></table>';

    renderLayout('DSA Explorer', $html, $res['cache_state'], $res['age_seconds'], $config->originUrl);
    exit;
}

if ($path === '/') {
    $curriculumRes = $cache->get('/curriculum');
    $dsaRes = $cache->get('/dsa/problems');
    $curriculum = json_decode($curriculumRes['body'], true);
    $dsa = json_decode($dsaRes['body'], true);

    $domains = is_array($curriculum) ? (array) ($curriculum['domains'] ?? []) : [];
    $topics = is_array($curriculum) ? (array) ($curriculum['topics'] ?? []) : [];
    $dsaTotal = is_array($dsa) ? (int) ($dsa['total'] ?? count((array) ($dsa['problems'] ?? []))) : 0;

    $countsByDomain = [];
    foreach ($topics as $t) {
        $slug = (string) ($t['domain_slug'] ?? '');
        if ($slug !== '') {
            $countsByDomain[$slug] = ($countsByDomain[$slug] ?? 0) + 1;
        }
    }

    $cards = '';
    foreach ($domains as $d) {
        $slug = (string) ($d['slug'] ?? '');
        $count = $countsByDomain[$slug] ?? 0;
        $cards .= '<article class="card">'
            . '<span class="stat-lbl">' . esc($count) . ' topics</span>'
            . '<h2 style="margin:6px 0 8px;font-size:18px;">' . esc($d['title'] ?? $slug) . '</h2>'
            . '<p style="margin:0;color:var(--muted);font-size:13px;">' . esc($d['description'] ?? '') . '</p>'
            . '<a class="cta" href="' . esc($config->originUrl . '/learn') . '">Open track in workspace &rarr;</a>'
            . '</article>';
    }
    if ($cards === '') {
        $cards = '<div class="card"><p>Origin curriculum snapshot is warming up. Refresh in a few seconds.</p></div>';
    }

    $html = '<h1>Zero-cold-start <span>campus portal.</span></h1>'
        . '<p class="lead">Server-rendered in PHP 8 with file-backed Stale-While-Revalidate caching so students browsing the curriculum, DSA catalog, or QR-verified evidence links never wait on sleeping free-tier dynos.</p>'
        . '<section class="stats">'
        . '<div class="card"><span class="stat-val">' . count($domains) . '</span><span class="stat-lbl">Domains</span></div>'
        . '<div class="card"><span class="stat-val">' . count($topics) . '</span><span class="stat-lbl">Lessons cached</span></div>'
        . '<div class="card"><span class="stat-val">' . $dsaTotal . '</span><span class="stat-lbl">DSA problems</span></div>'
        . '<div class="card"><span class="stat-val">' . esc($curriculumRes['cache_state']) . '</span><span class="stat-lbl">Edge cache state</span></div>'
        . '</section>'
        . '<section class="grid">' . $cards . '</section>';

    renderLayout('Campus Portal', $html, $curriculumRes['cache_state'], $curriculumRes['age_seconds'], $config->originUrl);
    exit;
}

http_response_code(404);
renderLayout(
    'Not Found',
    '<h1>Page <span>not found.</span></h1><p class="lead">Try the <a class="cta" href="/">curriculum overview</a> or <a class="cta" href="/dsa">DSA explorer</a>.</p>',
    'BYPASS',
    0,
    $config->originUrl
);
