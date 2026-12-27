<?php
declare(strict_types=1);

/**
 * File-backed Stale-While-Revalidate (SWR) + Stale-If-Error cache proxy.
 *
 * Only allowlisted public endpoints are ever fetched from the FastAPI origin.
 * Private routes (/auth/, /ai/, /mock-interview/, /resume/, etc.) cannot be proxied.
 * Uses flock() to prevent cache stampedes during Render free-tier cold starts
 * and atomic tempnam() + rename() writes so readers never see partial files.
 */
final class EdgeCache
{
    public function __construct(private readonly PortalConfig $config)
    {
        if (!is_dir($this->config->cacheDir) && !@mkdir($this->config->cacheDir, 0750, true) && !is_dir($this->config->cacheDir)) {
            throw new RuntimeException('Unable to initialize cache directory.');
        }
    }

    /**
     * Fetch a public allowlisted path using SWR caching.
     *
     * @return array{body: string, content_type: string, status: int, cache_state: string, age_seconds: int}
     */
    public function get(string $relativePath): array
    {
        $normalized = $this->validatePublicPath($relativePath);
        $key = hash('sha256', $this->config->originUrl . '|' . $normalized);
        $metaPath = $this->config->cacheDir . DIRECTORY_SEPARATOR . $key . '.meta.json';
        $bodyPath = $this->config->cacheDir . DIRECTORY_SEPARATOR . $key . '.body';
        $lockPath = $this->config->cacheDir . DIRECTORY_SEPARATOR . $key . '.lock';

        $cached = $this->readCache($metaPath, $bodyPath);
        $now = time();

        if ($cached !== null) {
            $age = max(0, $now - $cached['stored_at']);
            if ($age <= $this->config->freshTtlSeconds) {
                return [
                    'body' => $cached['body'],
                    'content_type' => $cached['content_type'],
                    'status' => $cached['status'],
                    'cache_state' => 'HIT',
                    'age_seconds' => $age,
                ];
            }
        }

        // Prevent cache stampede: only one PHP worker refreshes the upstream Render dyno.
        $lockHandle = @fopen($lockPath, 'c+');
        if ($lockHandle !== false && flock($lockHandle, LOCK_EX | LOCK_NB)) {
            try {
                $fresh = $this->fetchUpstream($normalized);
                if ($fresh !== null && $fresh['status'] >= 200 && $fresh['status'] < 300) {
                    $this->writeCacheAtomic($metaPath, $bodyPath, $fresh);
                    return [
                        'body' => $fresh['body'],
                        'content_type' => $fresh['content_type'],
                        'status' => $fresh['status'],
                        'cache_state' => $cached !== null ? 'REVALIDATED' : 'MISS',
                        'age_seconds' => 0,
                    ];
                }
            } finally {
                flock($lockHandle, LOCK_UN);
                fclose($lockHandle);
            }
        } elseif ($lockHandle !== false) {
            fclose($lockHandle);
        }

        // Stale-if-error / stampede fallback: serve last good snapshot if within stale TTL.
        if ($cached !== null) {
            $age = max(0, $now - $cached['stored_at']);
            if ($age <= $this->config->staleTtlSeconds) {
                return [
                    'body' => $cached['body'],
                    'content_type' => $cached['content_type'],
                    'status' => $cached['status'],
                    'cache_state' => 'STALE',
                    'age_seconds' => $age,
                ];
            }
        }

        // Cold miss with no cached copy and lock held or origin unavailable: try blocking fetch once.
        $attempt = $this->fetchUpstream($normalized);
        if ($attempt !== null && $attempt['status'] >= 200 && $attempt['status'] < 300) {
            $this->writeCacheAtomic($metaPath, $bodyPath, $attempt);
            return [
                'body' => $attempt['body'],
                'content_type' => $attempt['content_type'],
                'status' => $attempt['status'],
                'cache_state' => 'MISS',
                'age_seconds' => 0,
            ];
        }

        return [
            'body' => '',
            'content_type' => 'application/json; charset=utf-8',
            'status' => 503,
            'cache_state' => 'UNAVAILABLE',
            'age_seconds' => 0,
        ];
    }

    /**
     * Force-refresh a list of allowlisted endpoints (used by cron or HMAC-signed warm endpoint).
     *
     * @param list<string> $paths
     * @return array<string, array{status: int, ok: bool}>
     */
    public function warm(array $paths): array
    {
        $results = [];
        foreach ($paths as $path) {
            $normalized = $this->validatePublicPath($path);
            $key = hash('sha256', $this->config->originUrl . '|' . $normalized);
            $metaPath = $this->config->cacheDir . DIRECTORY_SEPARATOR . $key . '.meta.json';
            $bodyPath = $this->config->cacheDir . DIRECTORY_SEPARATOR . $key . '.body';
            $fresh = $this->fetchUpstream($normalized);
            $ok = $fresh !== null && $fresh['status'] >= 200 && $fresh['status'] < 300;
            if ($ok) {
                $this->writeCacheAtomic($metaPath, $bodyPath, $fresh);
            }
            $results[$normalized] = [
                'status' => $fresh['status'] ?? 503,
                'ok' => $ok,
            ];
        }
        return $results;
    }

    /**
     * @return array{entries: int, total_bytes: int}
     */
    public function stats(): array
    {
        $files = glob($this->config->cacheDir . DIRECTORY_SEPARATOR . '*.body') ?: [];
        $bytes = 0;
        foreach ($files as $file) {
            $bytes += (int) (@filesize($file) ?: 0);
        }
        return [
            'entries' => count($files),
            'total_bytes' => $bytes,
        ];
    }

    private function validatePublicPath(string $relativePath): string
    {
        $path = '/' . ltrim($relativePath, '/');
        if (str_contains($path, '..') || str_contains($path, '?') || str_contains($path, '#')) {
            throw new InvalidArgumentException('Invalid cache path.');
        }
        if (in_array($path, ['/curriculum', '/dsa/problems', '/health/live'], true)) {
            return $path;
        }
        if (preg_match('#^/verify/[a-zA-Z0-9-]{8,64}$#', $path) === 1) {
            return $path;
        }
        throw new InvalidArgumentException('Only allowlisted public read endpoints may be cached.');
    }

    /**
     * @return array{body: string, content_type: string, status: int, stored_at: int}|null
     */
    private function readCache(string $metaPath, string $bodyPath): ?array
    {
        if (!is_file($metaPath) || !is_file($bodyPath)) {
            return null;
        }
        $rawMeta = @file_get_contents($metaPath);
        $body = @file_get_contents($bodyPath);
        if (!is_string($rawMeta) || !is_string($body)) {
            return null;
        }
        $meta = json_decode($rawMeta, true);
        if (!is_array($meta) || !isset($meta['stored_at'], $meta['status'], $meta['content_type'])) {
            return null;
        }
        return [
            'body' => $body,
            'content_type' => (string) $meta['content_type'],
            'status' => (int) $meta['status'],
            'stored_at' => (int) $meta['stored_at'],
        ];
    }

    /**
     * @param array{body: string, content_type: string, status: int} $entry
     */
    private function writeCacheAtomic(string $metaPath, string $bodyPath, array $entry): void
    {
        $metaJson = json_encode([
            'status' => $entry['status'],
            'content_type' => $entry['content_type'],
            'stored_at' => time(),
        ], JSON_UNESCAPED_SLASHES);

        if ($metaJson === false) {
            return;
        }

        $tmpBody = tempnam($this->config->cacheDir, 'apmb_');
        $tmpMeta = tempnam($this->config->cacheDir, 'apmm_');
        if ($tmpBody === false || $tmpMeta === false) {
            if ($tmpBody !== false) {
                @unlink($tmpBody);
            }
            if ($tmpMeta !== false) {
                @unlink($tmpMeta);
            }
            return;
        }

        $okBody = file_put_contents($tmpBody, $entry['body'], LOCK_EX) !== false;
        $okMeta = file_put_contents($tmpMeta, $metaJson, LOCK_EX) !== false;
        if ($okBody && $okMeta) {
            @rename($tmpBody, $bodyPath);
            @rename($tmpMeta, $metaPath);
        } else {
            @unlink($tmpBody);
            @unlink($tmpMeta);
        }
    }

    /**
     * @return array{body: string, content_type: string, status: int}|null
     */
    private function fetchUpstream(string $normalizedPath): ?array
    {
        if (!function_exists('curl_init')) {
            return null;
        }
        $url = $this->config->originUrl . $normalizedPath;
        $handle = curl_init($url);
        if ($handle === false) {
            return null;
        }

        $buffer = '';
        $overflow = false;
        $maxBytes = $this->config->maxBytes;

        curl_setopt_array($handle, [
            CURLOPT_RETURNTRANSFER => false,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => min(4, $this->config->timeoutSeconds),
            CURLOPT_TIMEOUT => $this->config->timeoutSeconds,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_HTTPHEADER => [
                'Accept: application/json, text/html;q=0.9',
                'User-Agent: APM-PHP-Edge-Portal/1.0',
            ],
            CURLOPT_WRITEFUNCTION => static function ($ch, string $chunk) use (&$buffer, &$overflow, $maxBytes): int {
                if (strlen($buffer) + strlen($chunk) > $maxBytes) {
                    $overflow = true;
                    return 0;
                }
                $buffer .= $chunk;
                return strlen($chunk);
            },
        ]);

        $executed = curl_exec($handle);
        $status = (int) curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        $contentType = (string) (curl_getinfo($handle, CURLINFO_CONTENT_TYPE) ?: 'application/json; charset=utf-8');
        curl_close($handle);

        if ($executed === false || $overflow || $status <= 0) {
            return null;
        }

        return [
            'body' => $buffer,
            'content_type' => $contentType,
            'status' => $status,
        ];
    }
}
